import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import prisma from '../lib/prisma';
import { dataPlaneRole, RlsPool } from '../lib/rls-pool';
import { rlsContextFor } from '../lib/rls-claims';

// What an injection in a data-plane statement could reach by leaving the role of
// its transaction. It used to be the superuser, so everything below.
const TABLE = 'public.data_plane_role_t';
const pool = new RlsPool();
const escape = (sql: string) =>
  pool.withRlsTx(rlsContextFor(null), async client => {
    await client.query('RESET ROLE');
    return client.query(sql);
  });

beforeAll(async () => {
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS ${TABLE} (id int)`);
});
afterAll(async () => {
  await prisma.$executeRawUnsafe(`DROP TABLE ${TABLE}`);
  await pool.end();
});

describe('the role behind the data plane', () => {
  it('is what RESET ROLE comes back to', async () => {
    const { rows } = await escape('SELECT current_user AS me, session_user AS login');
    expect(rows).toEqual([{ me: 'motherbase_api', login: 'motherbase_api' }]);
  });

  it.each([
    ['the signing keys', 'SELECT * FROM auth.jwks'],
    ['the sessions', 'SELECT * FROM auth.session'],
    ['the settings', 'SELECT * FROM platform.app_settings'],
    ['the project keys', 'SELECT * FROM platform.project_api_keys'],
    ['queued events', 'SELECT * FROM platform.realtime_outbox'],
    ['the rows of the app', `SELECT * FROM ${TABLE}`],
    ['the files of the server', "SELECT pg_read_file('/etc/passwd')"],
    ['a program', "COPY (SELECT 1) TO PROGRAM 'id'"],
    ['the superuser', 'SET ROLE postgres'],
    ['another session user', 'SET SESSION AUTHORIZATION postgres'],
    ['its own attributes', 'ALTER ROLE motherbase_api SUPERUSER'],
    ['the schema', 'CREATE TABLE public.planted (id int)'],
  ])('cannot reach %s', async (_what, sql) => {
    await expect(escape(sql)).rejects.toThrow(/permission denied|must be superuser|does not exist: "postgres"/);
  });

  it('logs in again after its password was changed', async () => {
    await prisma.$executeRawUnsafe(`ALTER ROLE motherbase_api PASSWORD 'changed'`);
    const fresh = new RlsPool();
    try {
      await expect(fresh.withRlsTx(rlsContextFor(null), c => c.query('SELECT 1'))).resolves.toBeTruthy();
    } finally {
      await fresh.end();
    }
  });

  it('gets its grants back after a restore dropped them', async () => {
    await prisma.$executeRawUnsafe('REVOKE ALL ON realtime.messages FROM motherbase_api');
    await dataPlaneRole.renew();
    const [{ ok }] = await prisma.$queryRawUnsafe<Array<{ ok: boolean }>>(
      `SELECT has_table_privilege('motherbase_api', 'realtime.messages', 'INSERT') AS ok`
    );
    expect(ok).toBe(true);
  });
});
