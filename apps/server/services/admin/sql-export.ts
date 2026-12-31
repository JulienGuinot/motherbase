import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';
import { Client, type QueryConfig } from 'pg';
import { env } from '../../config/env';
import { HttpException } from '../../exceptions/http-exception';
import { logActivity } from '../../lib/activity-log';
import { absorbConnectionErrors, describeError } from '../../lib/errors';
import { APPLICATION_NAME } from '../../lib/instance';
import { formatSqlError } from '../../lib/pg-error';
import { nextBatchRows } from './sql-cursor';
import { assertExportable } from './sql.service';

const MAX_BATCH_ROWS = 1_000;
/** A download that takes longer holds a transaction open for too long: vacuum waits for it. */
const EXPORT_DEADLINE_MS = 30 * 60_000;
/** Longer than the editor's statements: the whole table goes through, at the pace of the download. */
const STATEMENT_TIMEOUT = '10min';

/**
 * A spreadsheet runs a cell that starts like a formula, and a table holds what
 * its users typed. A leading quote makes it text. Numbers, phone numbers and
 * times keep their sign. Studio's own downloads do the same (shared/lib/export.ts).
 */
const FORMULA = /^(?:[=@\t\r]|[+-](?![\d\s.,:()+-]*(?:e[+-]?\d+)?$))/i;
const field = (value: string | null): string => {
  if (value === null) return '';
  const text = FORMULA.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) || text === '' ? `"${text.replaceAll('"', '""')}"` : text;
};
const line = (values: (string | null)[]): string => `${values.map(field).join(',')}\n`;

/**
 * Every row of one query as CSV, a batch at a time, in a READ ONLY transaction.
 * Values are Postgres's own text, as `psql --csv` prints them (NULL is an empty
 * field and an empty string is `""`), except those a spreadsheet would run.
 *
 * The first chunk is only yielded once the query has started, so a query that
 * fails to plan is an error answer and not a truncated file.
 */
export async function* exportCsv(client: Client, sql: string): AsyncGenerator<string> {
  const statement = assertExportable(sql);
  const fetch = (text: string) =>
    client.query<(string | null)[]>({ text, rowMode: 'array', types: { getTypeParser: () => (value: string) => value } });
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
    await client.query({ text: `DECLARE mb_export NO SCROLL CURSOR FOR ${statement}`, queryMode: 'extended' } as QueryConfig);
    let header = true;
    let last: { rows: number; chars: number } | null = null;
    for (;;) {
      const wanted = nextBatchRows(last, MAX_BATCH_ROWS);
      const { fields, rows } = await fetch(`FETCH ${wanted} FROM mb_export`);
      const text = rows.map(line).join('');
      last = { rows: rows.length, chars: text.length };
      yield header ? line(fields.map(({ name }) => name)) + text : text;
      header = false;
      if (rows.length < wanted) return;
    }
  } catch (error) {
    throw error instanceof HttpException ? error : new HttpException(formatSqlError(error) || 'SQL error', 400);
  }
}

/** A connection as the owner of the database, for an operator who may read all of it. */
export async function withOwnerClient<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = absorbConnectionErrors(
    new Client({ connectionString: env.DATABASE_URL, application_name: APPLICATION_NAME })
  );
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Closing a connection does not stop the query it was running. */
async function cancelQuery(pid: number): Promise<void> {
  await withOwnerClient(owner => owner.query('SELECT pg_cancel_backend($1)', [pid])).catch((error: unknown) =>
    logActivity('warn', 'pooler', `[sql] could not cancel an abandoned export: ${describeError(error)}`)
  );
}

/** Answer with the CSV. A failure once it is on its way cuts the connection, so the download fails too. */
export async function sendCsv(res: Response, client: Client, sql: string): Promise<void> {
  const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  let running = true;
  res.once('close', () => {
    if (running) void cancelQuery(rows[0].pid);
  });
  try {
    const chunks = exportCsv(client, sql);
    const first = await chunks.next();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="query.csv"');
    await pipeline(
      Readable.from(
        (async function* () {
          if (!first.done) yield first.value;
          yield* chunks;
          running = false;
        })()
      ),
      res,
      { signal: AbortSignal.timeout(EXPORT_DEADLINE_MS) }
    );
  } finally {
    running = false;
  }
}
