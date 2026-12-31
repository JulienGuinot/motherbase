import { Client, type QueryConfig } from 'pg';
import { absorbConnectionErrors } from '../../lib/errors';
import { APPLICATION_NAME } from '../../lib/instance';
import { LoginRole } from '../../lib/login-role';
import type { SqlDatabase, SqlExecutor } from './sql.service';

/**
 * The role the SQL editor connects as for an operator without `secrets.manage`.
 *
 * It has what `service_role` has: every row of the app's tables, and nothing in
 * `auth`, `platform` or `vault`. No DDL either, on purpose: a function or a
 * trigger it could leave behind would later run as whoever fires it, the
 * superuser this API connects as included.
 */
export const RESTRICTED_SQL_ROLE = 'motherbase_sql';

const STATEMENT_TIMEOUT_MS = 30_000;

const role = new LoginRole({
  name: RESTRICTED_SQL_ROLE,
  attributes: 'INHERIT BYPASSRLS',
  grants: [`GRANT service_role TO ${RESTRICTED_SQL_ROLE}`],
  passwordLabel: 'restricted-sql-role-v1',
});

async function connect(): Promise<Client> {
  const client = absorbConnectionErrors(
    new Client({
      connectionString: role.url(),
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
export function withRestrictedSql<T>(work: (database: SqlDatabase) => Promise<T>): Promise<T> {
  return withRestrictedClient(client => work(databaseOn(client)));
}

/** The same connection, for a caller that needs more of `pg` than SqlService does. */
export async function withRestrictedClient<T>(work: (client: Client) => Promise<T>): Promise<T> {
  await role.ensure();
  const client = await role.connecting(connect);
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}
