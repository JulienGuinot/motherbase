import { randomUUID } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import fs from 'fs/promises';
import path from 'path';
import { pipeline } from 'stream/promises';
import { HttpException } from '../../exceptions/http-exception';
import { logActivity } from '../../lib/activity-log';
import { describeError } from '../../lib/errors';
import { neutralizeUnsupportedSettings, PORTABLE_DUMP_SETTINGS } from './dump-compat';
import { TransactionScanner } from './sql-transactions';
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
/**
 * All are in every dump of a whole Motherbase project. The schemas tell it from
 * a dump of `public` alone, which would otherwise replace the others with nothing.
 */
const PROJECT_MARKERS = [
  'CREATE TABLE public._prisma_migrations',
  '20260602123744_init',
  'CREATE SCHEMA auth;',
  'CREATE SCHEMA storage;',
  'CREATE SCHEMA platform;',
];
const SCRATCH_PREFIX = 'mb_validate_';
/** What pg_cron would have created, for the views and policies that read it. */
const CRON_STUB = `CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid bigint, schedule text, command text, nodename text, nodeport integer,
  database text, username text, active boolean, jobname text);
CREATE TABLE cron.job_run_details (jobid bigint, runid bigint, job_pid integer, database text, username text,
  command text, status text, return_message text, start_time timestamptz, end_time timestamptz);`;

/** How pg_dump opens and closes the transaction it puts around large objects. */
const BLOB_BEGIN = "\nBEGIN;\n\nSELECT pg_catalog.lo_open('";
const BLOB_COMMIT = '\nSELECT pg_catalog.lo_close(0);\n\nCOMMIT;\n';

/**
 * Blank out that BEGIN and COMMIT, streaming: the restore is one transaction
 * already, and the COMMIT would end it half-way. Same length, so nothing moves.
 */
export async function* withoutBlobTransactions(source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  const held = Math.max(BLOB_BEGIN.length, BLOB_COMMIT.length) - 1;
  const blank = (buffer: Buffer, marker: string, keyword: string) => {
    const at = marker.indexOf(keyword);
    for (let i = buffer.indexOf(marker); i !== -1; i = buffer.indexOf(marker, i + 1)) {
      buffer.fill(' ', i + at, i + at + keyword.length);
    }
  };
  let carry: Buffer = Buffer.alloc(0);
  for await (const chunk of source) {
    const buffer = Buffer.concat([carry, chunk]);
    blank(buffer, BLOB_BEGIN, 'BEGIN;');
    blank(buffer, BLOB_COMMIT, 'COMMIT;');
    const ready = Math.max(0, buffer.length - held);
    if (ready) yield buffer.subarray(0, ready);
    carry = buffer.subarray(ready);
  }
  yield carry;
}

interface StagedDump {
  wholeProject: boolean;
  usesCron: boolean;
  /** It opens or ends a transaction itself, which would commit half of it. */
  ownTransaction: boolean;
}

/**
 * Copy a dump to `staged`, made loadable by this project's psql, without ever
 * holding more than its two ends in memory. The source file is left untouched.
 *
 * Reports what the restore has to know about it: whether it is a whole project,
 * and whether it creates pg_cron.
 */
async function stageDump(source: string, staged: string): Promise<StagedDump> {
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
    const transactions = new TransactionScanner();
    async function* watched(): AsyncGenerator<Buffer> {
      let carry: Buffer = Buffer.alloc(0);
      for await (const chunk of withoutBlobTransactions(chunks())) {
        const window = Buffer.concat([carry, chunk]);
        for (const marker of missing) if (window.includes(marker)) missing.delete(marker);
        transactions.feed(chunk);
        carry = window.subarray(Math.max(0, window.length - overlap));
        yield chunk;
      }
    }
    await pipeline(watched(), createWriteStream(staged, { flags: 'wx', mode: 0o600 }));
    return {
      wholeProject: !PROJECT_MARKERS.some(marker => missing.has(marker)),
      usesCron: !missing.has(CREATE_CRON),
      ownTransaction: transactions.end(),
    };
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

/** pg_dump leaves them out of a schema-only dump, and their ids would clash with the ones restored. */
const DROP_LARGE_OBJECTS = '\nSELECT pg_catalog.lo_unlink(oid) FROM pg_catalog.pg_largeobject_metadata;\n';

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
    await fs.rm(dir, { recursive: true, force: true }).catch(error =>
      logActivity('error', 'job', `[backup] could not remove staging directory ${dir}: ${describeError(error)}`)
    );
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
  const name = `${SCRATCH_PREFIX}${randomUUID().replaceAll('-', '')}`;
  const scratchUrl = new URL(target);
  scratchUrl.pathname = `/${name}`;
  scratchUrl.searchParams.delete('dbname');
  const scratch = scratchUrl.toString();
  const query = (sql: string) => run('psql', [...PSQL_BASE, '--dbname', target, '-c', sql]);

  return withStagingDir(source, async dir => {
    const staged = path.join(dir, 'database.sql');
    const { wholeProject, usesCron, ownTransaction } = await stageDump(source, staged);
    if (!wholeProject) {
      if (ownTransaction) {
        throw new HttpException(
          'This script has its own BEGIN, COMMIT or ROLLBACK. Remove them: it is applied in one transaction already, so that a failure changes nothing.',
          400
        );
      }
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
      if (usesCron) await run('psql', [...PSQL_BASE, '--dbname', scratch, '--quiet', '-c', CRON_STUB]);
      await loadAtomically(run, scratch, [rehearsal]);
    } finally {
      // Never over the error that explains a failed rehearsal: the next start sweeps it.
      await query(`DROP DATABASE ${name} WITH (FORCE)`).catch(error =>
        logActivity('error', 'job', `[backup] could not drop ${name}: ${describeError(error)}`)
      );
    }

    await options.beforeLive?.();
    const live = path.join(dir, 'live.sql');
    const drops = path.join(dir, 'drops.sql');
    await run('pg_dump', ['--dbname', target, '--schema-only', '--clean', '--if-exists', '--no-owner', '--file', live]);
    await fs.writeFile(drops, dropStatements(await fs.readFile(live, 'utf8')) + DROP_LARGE_OBJECTS, { mode: 0o600 });
    return loadAtomically(run, target, [drops, staged]);
  });
}

/**
 * Drop the disposable databases of restores the process did not survive: each is
 * a full copy of the project. One in use belongs to a restore running elsewhere.
 */
export async function dropAbandonedScratch(url: string, run: typeof runCommand): Promise<void> {
  const psql = (sql: string) =>
    run('psql', [...PSQL_BASE, '--dbname', toLibpqUrl(url), '--tuples-only', '--no-align', '-c', sql]);
  const { stdout } = await psql(
    `SELECT datname FROM pg_database d WHERE datname ~ '^${SCRATCH_PREFIX}[0-9a-f]{32}$'
       AND NOT EXISTS (SELECT FROM pg_stat_activity a WHERE a.datid = d.oid)`
  );
  for (const name of stdout.split('\n').filter(Boolean)) await psql(`DROP DATABASE IF EXISTS ${name}`);
}
