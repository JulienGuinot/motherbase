import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { Client, type QueryConfig } from 'pg';
import prisma from '../../lib/prisma';
import { env } from '../../config/env';
import { absorbConnectionErrors, errorCode } from '../../lib/errors';
import { APPLICATION_NAME } from '../../lib/instance';
import type { SqlDatabase, SqlExecutor } from './sql.service';

/**
 * The role the SQL editor connects as for an operator without `secrets.manage`.
 *
 * It has what `service_role` has: every row of the app's tables, and nothing in
 * `auth`, `platform` or `vault`. No DDL either, on purpose: a function or a
 * trigger it could leave behind would later run as whoever fires it, the
 * superuser this API connects as included.
 *
 * It logs in on a connection of its own. `SET ROLE` on the API's connection
 * would be no boundary, since `RESET ROLE` undoes it from inside the query.
 */
export const RESTRICTED_SQL_ROLE = 'motherbase_sql';

const STATEMENT_TIMEOUT_MS = 30_000;
const INVALID_PASSWORD = '28P01';

/** Derived, so every process of the project agrees on it and nothing has to store it. */
const rolePassword = (): string => createHmac('sha256', env.JWT_SECRET).update('restricted-sql-role-v1').digest('hex');

/** The SCRAM verifier Postgres stores: sent instead of the password, which would show in its logs and statistics. */
function scramVerifier(password: string): string {
  const iterations = 4096;
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const hmac = (text: string) => createHmac('sha256', salted).update(text).digest();
  const storedKey = createHash('sha256').update(hmac('Client Key')).digest('base64');
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey}:${hmac('Server Key').toString('base64')}`;
}

async function createRole(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      CREATE ROLE ${RESTRICTED_SQL_ROLE};
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END $$`);
  await prisma.$executeRawUnsafe(
    `ALTER ROLE ${RESTRICTED_SQL_ROLE} WITH LOGIN INHERIT BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
       PASSWORD '${scramVerifier(rolePassword())}'`,
  );
  await prisma.$executeRawUnsafe(`GRANT service_role TO ${RESTRICTED_SQL_ROLE}`);
}

let roleReady: Promise<void> | null = null;

function ensureRole(): Promise<void> {
  roleReady ??= createRole().catch(error => {
    roleReady = null;
    throw error;
  });
  return roleReady;
}

async function connect(): Promise<Client> {
  const url = new URL(env.DATABASE_URL);
  url.username = RESTRICTED_SQL_ROLE;
  url.password = rolePassword();
  const client = absorbConnectionErrors(
    new Client({
      connectionString: url.toString(),
      application_name: APPLICATION_NAME,
      statement_timeout: STATEMENT_TIMEOUT_MS,
    }),
  );
  await client.connect();
  return client;
}

/** The part of the Prisma client that SqlService uses, over one `pg` connection. */
function databaseOn(client: Client): SqlDatabase {
  // `extended` makes Postgres refuse a second statement in the same string.
  const run = (text: string, values: unknown[] = []) =>
    client.query({ text, values, queryMode: 'extended' } as QueryConfig);
  const executor: SqlExecutor = {
    $queryRawUnsafe: async <T>(sql: string, ...values: unknown[]) => (await run(sql, values)).rows as T,
    $executeRawUnsafe: async (sql, ...values) => (await run(sql, values)).rowCount ?? 0,
  };
  return {
    ...executor,
    $transaction: async work => {
      await run('BEGIN');
      try {
        const result = await work(executor);
        await run('COMMIT');
        return result;
      } catch (error) {
        await run('ROLLBACK').catch(() => undefined);
        throw error;
      }
    },
  };
}

/**
 * Runs `work` on a connection of the restricted role, closed afterwards so that
 * nothing one operator sets on the session reaches the next.
 */
export async function withRestrictedSql<T>(work: (database: SqlDatabase) => Promise<T>): Promise<T> {
  await ensureRole();
  const client = await connect().catch(async error => {
    // The role was dropped or given another password since this process set it up.
    if (errorCode(error) !== INVALID_PASSWORD) throw error;
    roleReady = null;
    await ensureRole();
    return connect();
  });
  try {
    return await work(databaseOn(client));
  } finally {
    await client.end();
  }
}
