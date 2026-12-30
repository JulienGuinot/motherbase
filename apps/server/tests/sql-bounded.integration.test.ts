import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import prisma from '../lib/prisma';
import { withRestrictedClient } from '../services/admin/restricted-sql';
import { exportCsv, withOwnerClient } from '../services/admin/sql-export';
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

describe('the CSV export', () => {
  it('holds every row, past one batch', async () => {
    const lines = (await csv('SELECT g AS n FROM generate_series(1, 2500) g')).trimEnd().split('\n');
    expect(lines).toHaveLength(2501);
    expect([lines[0], lines.at(-1)]).toEqual(['n', '2500']);
  });

  it('quotes what needs it, tells NULL from empty, and keeps the header of an empty result', async () => {
    expect(await csv(`SELECT 'a,"b"' AS x, NULL AS y, '' AS z, '{"k":1}'::jsonb AS j`)).toBe('x,y,z,j\n"a,""b""",,"","{""k"": 1}"\n');
    expect(await csv('SELECT 1 AS only WHERE false')).toBe('only\n');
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
