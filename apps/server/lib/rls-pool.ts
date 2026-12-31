// lib/rls-pool.ts
import { Pool, type PoolClient } from 'pg';
import { RLS_ROLES, type RlsContext, type RlsRole } from './rls-claims';
import { APPLICATION_NAME } from './instance';
import { installInt8Parser } from './pg-int8';
import { installTemporalParsers } from './pg-temporal';
import { logActivity } from './activity-log';
import { errorMessage } from './errors';
import { LoginRole } from './login-role';

// Process-wide (node-postgres keeps parsers on the module), installed here
// because this pool is the one that serves REST reads. See lib/pg-int8 and
// lib/pg-temporal.
installInt8Parser();
installTemporalParsers();

const ALLOWED_ROLES = RLS_ROLES;

/**
 * Ceiling for any statement, by the role it runs as. The pool is small: without
 * a ceiling a handful of regex, FTS or unindexed-sort requests hold every
 * connection and the data plane stops. The anon key is public, so its share is
 * the shortest; these two are Supabase's own. `service_role` is the project's
 * own backend, whose batch jobs run longer.
 */
export const STATEMENT_TIMEOUT_MS: Record<RlsRole, number> = {
  anon: 3_000,
  authenticated: 8_000,
  service_role: 30_000,
};
/** How long a request waits for a free connection before failing instead of hanging. */
const CONNECTION_TIMEOUT_MS = 10_000;

/**
 * The names, among the `public` tables bound to `param`, that have row level
 * security enabled. One expression so the gate reads the same wherever it is
 * asked: folded into the transaction's opening statement (`rlsGate` below), or
 * on its own by a caller that joins a transaction already open.
 */
const rlsEnabledSql = (param: string): string =>
  `ARRAY(SELECT c.relname::text
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relname = ANY(${param}::text[])
            AND c.relkind IN ('r', 'p')
            AND c.relrowsecurity)`;

/** `rlsEnabledSql` as its own round trip, for a transaction somebody else opened. */
export async function rlsEnabledTables(client: PoolClient, tables: string[]): Promise<ReadonlySet<string>> {
  const result = await client.query(`SELECT ${rlsEnabledSql('$1')} AS "rlsEnabled"`, [tables]);
  return new Set<string>(result.rows?.[0]?.rlsEnabled ?? []);
}

/**
 * The role behind every data-plane connection, so that a statement which escapes
 * its transaction's role with `RESET ROLE` does not become the superuser. What it
 * holds itself is the bookkeeping `withOwnerRole` does, and nothing else: the
 * three RLS roles are only reachable by switching to them (NOINHERIT).
 */
export const dataPlaneRole = new LoginRole({
  name: 'motherbase_api',
  // BYPASSRLS for those same bookkeeping tables, whose RLS has no policy.
  attributes: 'NOINHERIT BYPASSRLS',
  grants: [
    'GRANT anon, authenticated, service_role TO motherbase_api',
    'GRANT USAGE ON SCHEMA public, platform, realtime TO motherbase_api',
    'GRANT SELECT, INSERT, DELETE ON platform.rest_write_requests TO motherbase_api',
    'GRANT SELECT ON platform.rest_write_changes TO motherbase_api',
    'GRANT INSERT ON platform.realtime_outbox TO motherbase_api',
    'GRANT SELECT, INSERT ON realtime.messages TO motherbase_api',
  ],
  passwordLabel: 'data-plane-role-v1',
});

/**
 * Dedicated data-plane connection pool. Separate from Prisma (which stays on the
 * superuser control plane). Every query runs inside a transaction that switches to
 * a non-owner role so Postgres RLS is enforced.
 *
 * Note: this class takes no constructor parameters so it can be safely registered
 * with awilix's `asClass(RlsPool).singleton()`. Awilix (PROXY injection mode, the
 * container default here) always invokes the constructor with the dependency
 * cradle as its sole argument; a declared parameter with a default value (e.g.
 * `connectionString = process.env.DATABASE_URL`) would silently receive the cradle
 * object instead of the default.
 */
export class RlsPool {
  private pool: Pool | null = null;

  private open(connectionString: string | undefined): Pool {
    // application_name tags every backend with this process's id, which is how
    // `countApiInstances()` notices a second replica attached to the same
    // database: the situation in which the in-memory rate limiter, log buffer
    // and telemetry each hold only their own share. See lib/instance.ts.
    const pool = new Pool({
      connectionString,
      max: 10,
      connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
      application_name: APPLICATION_NAME,
    });
    // The Logs Explorer's "Postgres connections" source (Supabase's pooler
    // logs): when the data plane opens and loses connections, and why.
    pool.on('connect', () => logActivity('info', 'pooler', `[pooler] opened a connection (${this.usage()})`));
    pool.on('remove', () => logActivity('info', 'pooler', `[pooler] closed a connection (${this.usage()})`));
    pool.on('error', error => logActivity('error', 'pooler', `[pooler] idle connection failed: ${errorMessage(error)}`));
    return pool;
  }

  private usage(): string {
    const { totalCount = 0, idleCount = 0, waitingCount = 0 } = this.pool ?? {};
    return `total=${totalCount} idle=${idleCount} waiting=${waitingCount}`;
  }

  private async connect(): Promise<PoolClient> {
    if (!this.pool) {
      const url = await this.loginUrl();
      this.pool ??= this.open(url); // another request may have opened it meanwhile
    }
    const pool = this.pool;
    return dataPlaneRole.connecting(() => pool.connect());
  }

  private async loginUrl(): Promise<string | undefined> {
    if (await dataPlaneRole.manageable()) {
      await dataPlaneRole.ensure();
      return dataPlaneRole.url();
    }
    // No superuser to step down from: the boundary is the one its owner chose.
    logActivity('warn', 'pooler', '[pooler] DATABASE_URL is no superuser: the data plane connects with it directly');
    return process.env.DATABASE_URL;
  }

  assertRole(role: RlsRole): void {
    if (!ALLOWED_ROLES.has(role)) throw new Error(`Illegal RLS role: ${role}`);
  }

  /**
   * `rollback` ends the transaction with ROLLBACK even when `fn` succeeds. The
   * RLS simulator runs caller-supplied SQL and must not be able to leave a trace
   * behind: the read-only guards in front of it are static analysis, and this is
   * the guarantee that does not depend on them being complete.
   *
   * `readOnly` opens a READ ONLY transaction, which also refuses nextval()/setval() and
   * other writes that a rollback would not undo (sequences are not transactional).
   *
   * `statementTimeoutMs` is applied with SET LOCAL after the role switch, so it
   * covers the caller's statement and dies with the transaction.
   *
   * `rlsGate` names `public` tables whose RLS state the caller must know before
   * it runs anything. The answer rides on the statement that sets the request
   * context and reaches `fn` as its second argument: the names that have RLS
   * enabled, read live in this transaction. Asked separately it was one more
   * round trip on every REST request.
   */
  async withRlsTx<T>(
    ctx: RlsContext,
    fn: (client: PoolClient, rlsEnabled: ReadonlySet<string>) => Promise<T>,
    options: { rollback?: boolean; readOnly?: boolean; statementTimeoutMs?: number; rlsGate?: string[] } = {}
  ): Promise<T> {
    this.assertRole(ctx.role);
    const client = await this.connect();
    // A client whose ROLLBACK failed may still hold the transaction (and the
    // SET LOCAL ROLE), so it is destroyed instead of going back to the pool.
    let discard = false;
    try {
      await client.query(options.readOnly ? 'BEGIN READ ONLY' : 'BEGIN');
      // The whole request context in one round trip, every value bound:
      // `set_config('role', …, true)` is `SET LOCAL ROLE` (what PostgREST sends),
      // and the role is still allowlisted above. Three separate statements here
      // were three of the seven round trips of every REST read.
      const timeoutMs = options.statementTimeoutMs ?? STATEMENT_TIMEOUT_MS[ctx.role];
      const gate = options.rlsGate ?? [];
      const context = await client.query(
        `SELECT set_config('role', $1, true), set_config('request.jwt.claims', $2, true), set_config('statement_timeout', $3, true)` +
          (gate.length ? `, ${rlsEnabledSql('$4')} AS "rlsEnabled"` : ''),
        [ctx.role, ctx.claims, String(Math.max(1, Math.floor(timeoutMs))), ...(gate.length ? [gate] : [])],
      );
      const result = await fn(client, new Set<string>(gate.length ? context.rows?.[0]?.rlsEnabled ?? [] : []));
      await client.query(options.rollback ? 'ROLLBACK' : 'COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw err;
    } finally {
      client.release(discard);
    }
  }

  async end(): Promise<void> {
    await this.pool?.end();
  }
}
