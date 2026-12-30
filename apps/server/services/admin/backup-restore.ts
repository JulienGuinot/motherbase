import { randomUUID } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import fs from 'fs/promises';
import path from 'path';
import { pipeline } from 'stream/promises';
import { HttpException } from '../../exceptions/http-exception';
import { neutralizeUnsupportedSettings, PORTABLE_DUMP_SETTINGS } from './dump-compat';
import { toLibpqUrl, type CommandResult, type runCommand } from './pg-command';

/** How much of each end of a dump is parsed. pg_dump keeps its settings and psql directives there. */
const EDGE_BYTES = 64 * 1024;
const LF = 0x0a;
/** Working directories a restore leaves behind only when the process dies mid-way. */
export const STAGING_PREFIX = '.restore-';
const PSQL_BASE = ['-X', '--no-password', '--set', 'ON_ERROR_STOP=1'];
/** Longest line start the cron filter needs to recognise a statement. */
const LINE_HEAD_BYTES = 1024;
const CREATE_CRON = 'CREATE EXTENSION IF NOT EXISTS pg_cron';
/** Both are in every dump of a whole Motherbase project, and in no dump of one table or of another app. */
const PROJECT_MARKERS = ['CREATE TABLE public._prisma_migrations', '20260602123744_init'];

/**
 * Copy a dump to `staged`, made loadable by this project's psql, without ever
 * holding more than its two ends in memory. The source file is left untouched.
 *
 * Reports what the restore has to know about it: whether it is a whole project,
 * and whether it creates pg_cron.
 */
async function stageDump(source: string, staged: string): Promise<{ wholeProject: boolean; usesCron: boolean }> {
  const file = await fs.open(source, 'r');
  try {
    const { size } = await file.stat();
    if (!size) throw new HttpException('Empty database dump', 400);
    const read = async (offset: number, length: number) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, offset);
      if (bytesRead !== length) throw new HttpException('Incomplete database dump', 400);
      // One code unit per byte keeps offsets exact regardless of client_encoding.
      return buffer.toString('latin1');
    };
    const start = Math.min(EDGE_BYTES, size);
    const end = Math.max(start, size - EDGE_BYTES);
    const head = await read(0, start);
    const tail = await read(end, size - end);
    if (
      head.includes('-- PostgreSQL database dump\n') &&
      !(end === start ? head + tail : tail).includes('-- PostgreSQL database dump complete')
    ) {
      throw new HttpException('Incomplete pg_dump backup: the file ends before the dump does', 400);
    }

    // Replace pg_dump's own restrict key (older dumps have none) with one the
    // file's author cannot know, so no psql meta-command in it can run.
    const originalKey = /^\\restrict ([a-zA-Z0-9]+)\r?$/m.exec(head)?.[1];
    const unrestrict = originalKey ? new RegExp(`^\\\\unrestrict ${originalKey}\\r?$`, 'm') : null;
    const stripEnd = (text: string) => (unrestrict ? text.replace(unrestrict, '') : text);
    const preamble = neutralizeUnsupportedSettings(
      head.replace(/^\\restrict [a-zA-Z0-9]+\r?$/m, ''),
      name => PORTABLE_DUMP_SETTINGS.has(name)
    ).sql;

    const missing = new Set([CREATE_CRON, ...PROJECT_MARKERS]);
    const overlap = Math.max(...[...missing].map(marker => marker.length));
    async function* chunks(): AsyncGenerator<Buffer> {
      yield Buffer.from(`\\restrict ${randomUUID().replaceAll('-', '')}\n${stripEnd(preamble)}`, 'latin1');
      if (end > start) yield* file.createReadStream({ start, end: end - 1, autoClose: false });
      yield Buffer.from(stripEnd(tail), 'latin1');
    }
    async function* watched(): AsyncGenerator<Buffer> {
      let carry: Buffer = Buffer.alloc(0);
      for await (const chunk of chunks()) {
        const window = Buffer.concat([carry, chunk]);
        for (const marker of missing) if (window.includes(marker)) missing.delete(marker);
        carry = window.subarray(Math.max(0, window.length - overlap));
        yield chunk;
      }
    }
    await pipeline(watched(), createWriteStream(staged, { flags: 'wx', mode: 0o600 }));
    return { wholeProject: !PROJECT_MARKERS.some(marker => missing.has(marker)), usesCron: !missing.has(CREATE_CRON) };
  } finally {
    await file.close();
  }
}

/** pg_dump writes each of these on a single line starting at column 0. */
const CRON_STATEMENT =
  /^(?:(?:CREATE|DROP|COMMENT ON) EXTENSION (?:IF (?:NOT )?EXISTS )?pg_cron\b|(?:GRANT|REVOKE|ALTER|DROP|COMMENT|CREATE)\b[^;]*(?:\bcron\.|\bSCHEMA (?:IF EXISTS )?cron\b)|SELECT pg_catalog\.setval\('cron\.)/;
const COPY_BEGIN = /^COPY (\S+).* FROM stdin;/;

/**
 * Drop everything a dump says about pg_cron, streaming.
 *
 * pg_cron can only be created in the one database `cron.database_name` names,
 * so a dump that includes it cannot load anywhere else. Lines are recognised by
 * their first bytes: a COPY row larger than memory passes through in chunks.
 */
export async function* withoutCron(source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  let head: Buffer = Buffer.alloc(0);
  let deciding = true;
  let keep = true;
  let copy: 'none' | 'keep' | 'drop' = 'none';

  const decide = (line: string) => {
    if (copy !== 'none') {
      keep = copy === 'keep';
      if (/^\\\.\r?\n?$/.test(line)) copy = 'none';
      return;
    }
    const table = COPY_BEGIN.exec(line)?.[1];
    if (table) copy = table.startsWith('cron.') ? 'drop' : 'keep';
    keep = table ? copy === 'keep' : !CRON_STATEMENT.test(line);
  };

  for await (const chunk of source) {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(LF, offset);
      const end = newline === -1 ? chunk.length : newline + 1;
      let part = chunk.subarray(offset, end);
      offset = end;
      if (deciding) {
        head = Buffer.concat([head, part]);
        if (newline === -1 && head.length < LINE_HEAD_BYTES) continue;
        decide(head.toString('latin1', 0, LINE_HEAD_BYTES));
        part = head;
        head = Buffer.alloc(0);
        deciding = false;
      }
      if (keep) yield part;
      if (newline !== -1) deciding = true;
    }
  }
  if (head.length) {
    decide(head.toString('latin1'));
    if (keep) yield head;
  }
}

/**
 * The DROP statements that empty a database, from a `--clean --schema-only`
 * dump of it. pg_dump writes them, in dependency order, before the first object
 * it creates, and announces every created object with a `-- Name:` comment.
 */
export function dropStatements(cleanDump: string): string {
  const created = cleanDump.search(/^--\n-- Name: /m);
  return (created === -1 ? cleanDump : cleanDump.slice(0, created))
    .replace(/^\\(?:un)?restrict .*$/gm, '')
    .replace(/^SET transaction_timeout\b.*$/gm, '');
}

/**
 * A script applied in one transaction, or not at all. A COMMIT inside it would
 * end --single-transaction early: releasing a savepoint taken before the script
 * fails when that happened.
 */
function loadAtomically(run: typeof runCommand, db: string, files: string[]): Promise<CommandResult> {
  return run('psql', [
    ...PSQL_BASE, '--dbname', db, '--quiet', '--single-transaction',
    '-c', 'SAVEPOINT mb_restore', ...files.flatMap(file => ['--file', file]), '-c', 'RELEASE SAVEPOINT mb_restore',
  ]);
}

/** Runs `task` with a private directory next to `source`. Never os.tmpdir(): in production that is RAM. */
async function withStagingDir<T>(source: string, task: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(path.dirname(source), STAGING_PREFIX));
  try {
    return await task(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Load a dump into another, empty database, all of it or nothing. */
export async function loadDump(source: string, url: string, run: typeof runCommand): Promise<CommandResult> {
  return withStagingDir(source, async dir => {
    const staged = path.join(dir, 'database.sql');
    await stageDump(source, staged);
    return loadAtomically(run, toLibpqUrl(url), [staged]);
  });
}

export interface RestoreOptions {
  /** Runs once the dump has passed its checks and before the live database is touched. */
  beforeLive?: () => Promise<void>;
}

/**
 * Restore `source` over the database at `url`, or change nothing at all.
 *
 * A whole-project dump is first loaded into a disposable database, where a
 * corrupt or self-committing script fails harmlessly. It then REPLACES the live
 * contents: a plain pg_dump starts with `CREATE SCHEMA auth`, so over a
 * populated database it could only ever fail. Drops and load share one
 * transaction, so an error or a lost connection rolls back to what was there.
 *
 * Any other script (one table, a seed) is applied on top of the live database,
 * in one transaction. It may need tables it does not carry, so there is nothing
 * to rehearse it against, and emptying the project for it would lose the rest.
 */
export async function restoreDump(
  source: string,
  url: string,
  run: typeof runCommand,
  options: RestoreOptions = {}
): Promise<CommandResult> {
  const target = toLibpqUrl(url);
  const name = `mb_validate_${randomUUID().replaceAll('-', '')}`;
  const scratchUrl = new URL(target);
  scratchUrl.pathname = `/${name}`;
  scratchUrl.searchParams.delete('dbname');
  const scratch = scratchUrl.toString();
  const query = (sql: string) => run('psql', [...PSQL_BASE, '--dbname', target, '-c', sql]);

  return withStagingDir(source, async dir => {
    const staged = path.join(dir, 'database.sql');
    const { wholeProject, usesCron } = await stageDump(source, staged);
    if (!wholeProject) {
      await options.beforeLive?.();
      return loadAtomically(run, target, [staged]);
    }

    let rehearsal = staged;
    if (usesCron) {
      rehearsal = path.join(dir, 'rehearsal.sql');
      await pipeline(createReadStream(staged), withoutCron, createWriteStream(rehearsal, { mode: 0o600 }));
    }

    await query(`CREATE DATABASE ${name} TEMPLATE template0`);
    try {
      await loadAtomically(run, scratch, [rehearsal]);
    } finally {
      await query(`DROP DATABASE ${name} WITH (FORCE)`);
    }

    await options.beforeLive?.();
    const live = path.join(dir, 'live.sql');
    const drops = path.join(dir, 'drops.sql');
    await run('pg_dump', ['--dbname', target, '--schema-only', '--clean', '--if-exists', '--no-owner', '--file', live]);
    await fs.writeFile(drops, dropStatements(await fs.readFile(live, 'utf8')), { mode: 0o600 });
    return loadAtomically(run, target, [drops, staged]);
  });
}
