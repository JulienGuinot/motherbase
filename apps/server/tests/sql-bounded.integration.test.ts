import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { APPLICATION_NAME } from '../lib/instance';
import prisma from '../lib/prisma';
import { withRestrictedClient } from '../services/admin/restricted-sql';
import { nextBatchRows } from '../services/admin/sql-cursor';
import { exportCsv, sendCsv, withOwnerClient } from '../services/admin/sql-export';
import { SqlService, type SqlDatabase } from '../services/admin/sql.service';

const service = new SqlService({ prisma, RlsService: { setRls: async () => {} } } as never);
const mode = { enabled: true, readonly: false };
const run = (sql: string, maxRows?: number) =>
  service.execute(sql, mode, prisma as unknown as SqlDatabase, { maxRows });
const csv = async (sql: string, connect = withOwnerClient) =>
  connect(async client => {
    let text = '';
    for await (const chunk of exportCsv(client, sql)) text += chunk;
    return text;
  });

beforeAll(async () => {
  await prisma.$executeRawUnsafe('CREATE TABLE IF NOT EXISTS public.bounded_t (id int)');
});
afterAll(async () => {
  await prisma.$executeRawUnsafe('DROP TABLE public.bounded_t');
});

describe('a bounded read', () => {
  it('cuts at maxRows, says so, and leaves an exact fit alone', async () => {
    const cut = await run('SELECT g AS n FROM generate_series(1, 1000) g', 300);
    expect(cut).toMatchObject({ truncated: true, totalRows: 1000, columns: ['n'] });
    expect(cut.rows).toHaveLength(300);
    const exact = await run('SELECT g AS n FROM generate_series(1, 300) g', 300);
    expect(exact.rows).toHaveLength(300);
    expect(exact.truncated).toBeUndefined();
  });

  it('refuses a result too large to hold when the caller set no limit', async () => {
    await expect(run(`SELECT repeat('x', 100000) FROM generate_series(1, 1000)`)).rejects.toMatchObject({ statusCode: 413 });
  });

  it('cuts a short final batch at the first row over the JSON budget', async () => {
    const sql = `SELECT repeat('x', CASE WHEN g = 3 THEN 20000000 ELSE g END) AS v FROM generate_series(1, 3) g`;
    const preview = await run(sql, 100);
    expect(preview.truncated).toBe(true);
    expect(preview.totalRows).toBe(3);
    expect(preview.rows).toEqual([{ v: 'x' }, { v: 'xx' }]);
    await expect(run(sql)).rejects.toMatchObject({ statusCode: 413 });
  });

  it('still calls a function for every row, past the cut', async () => {
    await run('CREATE SEQUENCE public.bounded_seq');
    try {
      await run(`SELECT nextval('public.bounded_seq') FROM generate_series(1, 500)`, 10);
      expect((await run(`SELECT last_value::int AS v FROM public.bounded_seq`)).rows).toEqual([{ v: 500 }]);
    } finally {
      await run('DROP SEQUENCE public.bounded_seq');
    }
  });

  it('runs what a cursor cannot', async () => {
    expect((await run('WITH a AS (INSERT INTO public.bounded_t VALUES (7) RETURNING id) SELECT * FROM a', 5)).rows).toEqual([{ id: 7 }]);
    expect((await run('SELECT id FROM public.bounded_t FOR UPDATE', 5)).rows).toEqual([{ id: 7 }]);
    expect((await run('EXPLAIN SELECT 1', 5)).rows).toHaveLength(1);
    expect((await run('SHOW server_version_num', 5)).rows).toHaveLength(1);
  });
});

it('sizes the next batch from the rows already seen', () => {
  expect(nextBatchRows(null, 1_000)).toBe(1);
  expect(nextBatchRows({ rows: 1, chars: 10 }, 1_000)).toBe(10);
  expect(nextBatchRows({ rows: 1_000, chars: 10_000 }, 1_000)).toBe(1_000);
  expect(nextBatchRows({ rows: 10, chars: 10 * 1024 * 1024 }, 1_000)).toBe(2);
  expect(nextBatchRows({ rows: 1, chars: 50 * 1024 * 1024 }, 1_000)).toBe(1);
});

describe('the CSV export', () => {
  it('stops the query when the browser leaves', async () => {
    // Some 20 ms a row: the third batch, of 100 rows, is still running when the browser leaves.
    const slow = 'SELECT g, (SELECT count(*) FROM generate_series(1, 200000 + g)) FROM generate_series(1, 100000) g';
    const app = express().get('/', (_req, res, next) => {
      withOwnerClient(client => sendCsv(res, client, slow)).catch(error => (res.headersSent ? undefined : next(error)));
    });
    const server = app.listen(0);
    const running = () =>
      prisma.$queryRaw<unknown[]>`SELECT 1 FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND (state <> 'idle') AND application_name = ${APPLICATION_NAME} AND query LIKE '%mb_export%'`;
    try {
      const leave = new AbortController();
      const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { signal: leave.signal });
      expect(answer.status).toBe(200);
      await answer.body!.getReader().read();
      expect(await running()).toHaveLength(1);
      leave.abort();
      await vi.waitFor(async () => expect(await running()).toEqual([]), { timeout: 3_000 });
    } finally {
      server.close();
    }
  });

  it('holds every row, past one batch', async () => {
    const lines = (await csv('SELECT g AS n FROM generate_series(1, 2500) g')).trimEnd().split('\n');
    expect(lines).toHaveLength(2501);
    expect([lines[0], lines.at(-1)]).toEqual(['n', '2500']);
  });

  it('quotes what needs it, tells NULL from empty, and keeps the header of an empty result', async () => {
    expect(await csv(`SELECT 'a,"b"' AS x, NULL AS y, '' AS z, '{"k":1}'::jsonb AS j`)).toBe('x,y,z,j\n"a,""b""",,"","{""k"": 1}"\n');
    expect(await csv('SELECT 1 AS only WHERE false')).toBe('only\n');
  });

  it('keeps a spreadsheet from running a value, and leaves numbers alone', async () => {
    const text = await csv(`SELECT * FROM (VALUES ('=1+1'), ('@x'), ('+cmd|x'), ('-2+A1'), ('-5'), ('-1.5e-7'), ('+33 6 12'), ('-01:30:00')) v(x)`);
    expect(text.trimEnd().split('\n').slice(1)).toEqual(["'=1+1", "'@x", "'+cmd|x", "'-2+A1", '-5', '-1.5e-7', '+33 6 12', '-01:30:00']);
  });

  it.each([
    ['a write', 'DELETE FROM public.bounded_t'],
    ['a hidden write', 'WITH a AS (DELETE FROM public.bounded_t RETURNING id) SELECT * FROM a'],
    ['two statements', 'SELECT 1; SELECT 2'],
    ['nonsense', 'SELECT nope'],
  ])('refuses %s', async (_what, sql) => {
    await expect(csv(sql)).rejects.toMatchObject({ statusCode: expect.any(Number) });
  });

  it('gives an operator without secrets.manage no more than the editor does', async () => {
    await expect(csv('SELECT * FROM auth.session', withRestrictedClient)).rejects.toThrow(/permission denied/);
  });
});
