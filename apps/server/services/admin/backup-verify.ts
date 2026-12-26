import { randomBytes } from 'crypto';
import { createWriteStream } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { pipeline } from 'stream/promises';
import { HttpException } from '../../exceptions/http-exception';
import { runCommand, toLibpqUrl } from './pg-command';
import { dumpLines } from './restore-reset';

export interface VerifyResult {
  file: string;
  tables: number;
  durationMs: number;
}

const SCRATCH_PREFIX = 'motherbase_verify_';

/**
 * pg_cron installs in one database per server, the live one, so a scratch
 * database gets its two tables without the extension. The dump's rows and any
 * view reading them then load as they would in a real restore.
 */
const CRON_STAND_IN = `
CREATE SCHEMA cron;
CREATE SEQUENCE cron.jobid_seq;
CREATE SEQUENCE cron.runid_seq;
CREATE TABLE cron.job (jobid bigint, schedule text, command text, nodename text, nodeport int,
  database text, username text, active boolean, jobname text);
CREATE TABLE cron.job_run_details (jobid bigint, runid bigint, job_pid int, database text, username text,
  command text, status text, return_message text, start_time timestamptz, end_time timestamptz);
`;

/** Every object in a plain dump is introduced by one of these comments. */
const ENTRY = /^-- (?:Data for )?Name: (.*?); Type: ([^;]+); Schema: ([^;]+);/;

function needsCronExtension(name: string, type: string, schema: string): boolean {
  if (type === 'EXTENSION' || type === 'COMMENT') return /(^|\s)pg_cron$/.test(name);
  return schema === 'cron' && type !== 'TABLE DATA' && type !== 'SEQUENCE SET';
}

/** The dump without the statements only the pg_cron extension could satisfy. */
export async function* withoutCronExtension(lines: AsyncIterable<string>): AsyncGenerator<string> {
  let skipping = false;
  for await (const line of lines) {
    const entry = ENTRY.exec(line);
    if (entry) skipping = needsCronExtension(entry[1], entry[2], entry[3]);
    if (!skipping) yield line;
  }
}

function withDatabase(databaseUrl: string, name: string): string {
  const url = new URL(toLibpqUrl(databaseUrl));
  url.pathname = `/${name}`;
  return url.toString();
}

async function sql(databaseUrl: string, statement: string): Promise<string> {
  const args = ['--dbname', databaseUrl, '--set', 'ON_ERROR_STOP=1', '--tuples-only', '--no-align', '--command', statement];
  return (await runCommand('psql', args)).stdout.trim();
}

/** A check killed halfway leaves a whole copy of the database behind. One in use is refused by Postgres, and kept. */
async function dropAbandoned(live: string): Promise<void> {
  const names = await sql(live, `SELECT datname FROM pg_database WHERE starts_with(datname, '${SCRATCH_PREFIX}')`);
  for (const name of names.split('\n').filter(Boolean)) {
    await sql(live, `DROP DATABASE IF EXISTS "${name}"`).catch(() => undefined);
  }
}

/**
 * Restore a dump into a throwaway database on the same server.
 *
 * It is the only check that means anything: a dump can be complete, uploaded
 * and unusable, and nothing short of loading it says so. It needs as much disk
 * as the database itself for as long as it runs.
 */
export async function verifyDump(file: string, databaseUrl: string): Promise<VerifyResult> {
  const started = Date.now();
  const scratch = `${SCRATCH_PREFIX}${randomBytes(6).toString('hex')}`;
  const live = toLibpqUrl(databaseUrl);
  const target = withDatabase(databaseUrl, scratch);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-verify-'));
  try {
    await dropAbandoned(live);
    const standIn = path.join(dir, 'cron.sql');
    await fs.writeFile(standIn, CRON_STAND_IN, 'utf8');
    // Beside the dump, not in /tmp: in production that is memory.
    const load = `${file}.verify`;
    async function* output(): AsyncGenerator<Buffer> {
      for await (const line of withoutCronExtension(dumpLines(file))) yield Buffer.from(`${line}\n`, 'latin1');
    }
    try {
      await pipeline(output, createWriteStream(load));
      await sql(live, `CREATE DATABASE "${scratch}" TEMPLATE template0`);
      await runCommand('psql', ['--dbname', target, '--quiet', '--set', 'ON_ERROR_STOP=1', '--file', standIn, '--file', load]);
    } finally {
      await fs.rm(load, { force: true });
    }
    const tables = Number(await sql(target, `SELECT count(*) FROM pg_tables WHERE schemaname IN ('public', 'auth', 'storage', 'platform')`));
    if (!tables) throw new HttpException(`${path.basename(file)} loaded without error but holds no table`, 500, undefined, { expose: true });
    return { file: path.basename(file), tables, durationMs: Date.now() - started };
  } finally {
    await sql(live, `DROP DATABASE IF EXISTS "${scratch}" WITH (FORCE)`).catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true });
  }
}
