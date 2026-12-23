import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import prisma from '../lib/prisma';
import { RESTRICTED_SQL_ROLE, withRestrictedSql } from '../services/admin/restricted-sql';
import { SqlService } from '../services/admin/sql.service';

const TABLE = 'restricted_sql_probe';
const service = new SqlService({ prisma } as any);
const run = (sql: string, readonly = false) =>
  withRestrictedSql(database => service.execute(sql, { enabled: true, readonly }, database));

describe('restricted SQL', () => {
  beforeAll(async () => {
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS public.${TABLE}`);
    await prisma.$executeRawUnsafe(`CREATE TABLE public.${TABLE} (id int PRIMARY KEY, label text)`);
    await prisma.$executeRawUnsafe(`ALTER TABLE public.${TABLE} ENABLE ROW LEVEL SECURITY`);
    await prisma.$executeRawUnsafe(`GRANT ALL ON public.${TABLE} TO service_role`);
  });
  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS public.${TABLE}`);
  });

  it('reads and writes the rows of the app, past RLS', async () => {
    await run(`INSERT INTO ${TABLE} VALUES (1, 'a'), (2, 'b'); DELETE FROM ${TABLE} WHERE id = 2`);
    expect((await run(`SELECT id, label FROM ${TABLE}`, true)).rows).toEqual([{ id: 1, label: 'a' }]);
  });

  it('undoes the whole batch when a statement fails', async () => {
    await expect(run(`INSERT INTO ${TABLE} VALUES (3, 'c'); SELECT 1 / 0`)).rejects.toMatchObject({ statusCode: 400 });
    expect((await run(`SELECT id FROM ${TABLE} WHERE id = 3`)).rows).toEqual([]);
  });

  it.each([
    ['the signing keys', 'SELECT * FROM auth.jwks'],
    ['the sessions', 'SELECT * FROM auth.session'],
    ['the project keys', 'SELECT * FROM platform.project_api_keys'],
    ['password hashes', 'SELECT rolpassword FROM pg_authid'],
    ['the S3 keys', 'SELECT * FROM storage.s3_access_keys'],
    ['the files of the server', "SELECT pg_read_file('/etc/passwd')"],
    ['a program', `COPY ${TABLE} FROM PROGRAM 'id'`],
    ['another role', 'SET ROLE postgres'],
    ['another session user', 'SET SESSION AUTHORIZATION postgres'],
    ['its own attributes', `ALTER ROLE ${RESTRICTED_SQL_ROLE} SUPERUSER`],
    ['the schema', 'CREATE FUNCTION public.planted() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$'],
  ])('is refused %s', async (_what, sql) => {
    await expect(run(sql)).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/permission denied|must be superuser|(42501)/) });
  });

  it('gains nothing from RESET ROLE', async () => {
    await expect(run('RESET ROLE; SELECT * FROM auth.jwks')).rejects.toMatchObject({ statusCode: 400 });
  });

  it('sets its password again when the role was altered', async () => {
    await prisma.$executeRawUnsafe(`ALTER ROLE ${RESTRICTED_SQL_ROLE} PASSWORD 'changed'`);
    expect((await run('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
  });
});
