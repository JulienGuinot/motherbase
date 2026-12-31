import { randomUUID } from 'node:crypto';
import type { PoolClient, QueryResult } from 'pg';
import { withOwnerRole } from '../../lib/with-owner-role';

export interface CapturedChange {
  action: 'created' | 'updated' | 'deleted';
  row: Record<string, unknown>;
}

/**
 * The columns of the relation `$1` with domains replaced by the type under them,
 * or NULL when it has none. Reading a row back as a domain checks it again, as
 * this role, which may not read what the check reads. The write already passed it.
 */
const BASE_COLUMNS = `
  SELECT CASE WHEN bool_or(t.typtype = 'd') THEN
    string_agg(format('%I %s', a.attname, format_type(base.type, base.typmod)), ', ' ORDER BY a.attnum) END
  FROM pg_attribute a
  JOIN pg_type t ON t.oid = a.atttypid
  CROSS JOIN LATERAL (
    WITH RECURSIVE under(type, typmod, depth) AS (
      SELECT a.atttypid, a.atttypmod, 0
      UNION ALL
      SELECT d.typbasetype, d.typtypmod, depth + 1 FROM under JOIN pg_type d ON d.oid = under.type WHERE d.typtype = 'd'
    )
    SELECT type, typmod FROM under ORDER BY depth DESC LIMIT 1
  ) base
  WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped`;

/**
 * Capture database-trigger row images for internal events, independently of
 * RETURNING. The mutation itself ALWAYS runs as the caller, with native RLS.
 * Both the capture buffer and outbox share that transaction and its rollback.
 */
export async function captureWrite(
  client: PoolClient,
  relation: string,
  write: () => Promise<QueryResult>,
): Promise<{ response: QueryResult; changes: CapturedChange[] }> {
  const id = randomUUID();
  const restored = await withOwnerRole(client, async () => {
    const trigger = await client.query<{ columns: string | null }>(
      `SELECT (${BASE_COLUMNS}) AS columns FROM pg_trigger
       WHERE tgrelid = $1::regclass AND tgname = 'motherbase_capture_write'
         AND tgfoid = 'platform.capture_rest_write()'::regprocedure
         AND tgenabled IN ('O', 'A')`,
      [relation],
    );
    if (!trigger.rowCount) throw new Error(`Missing REST write capture trigger on ${relation}`);
    await client.query(
      `INSERT INTO platform.rest_write_requests (id, backend, transaction, relation)
       VALUES ($1, pg_backend_pid(), txid_current(), $2::regclass::oid::bigint)`,
      [id, relation],
    );
    const { columns } = trigger.rows[0];
    return columns
      ? `jsonb_to_record(captured.row) AS restored(${columns})`
      : `jsonb_populate_record(NULL::${relation}, captured.row) restored`;
  });

  const response = await write();
  const changes = await withOwnerRole(client, async () => {
    // Restore PostgreSQL column types before node-postgres decodes them. Reading
    // JSON directly would round bigint identifiers and change dates/numerics.
    // Array mode keeps a user column named "action" from shadowing our metadata.
    const captured = await client.query({
      text: `SELECT captured.action, restored.*
             FROM platform.rest_write_changes captured
             CROSS JOIN LATERAL ${restored}
             WHERE captured."requestId" = $1 ORDER BY captured.ordinal`,
      values: [id],
      rowMode: 'array',
    });
    await client.query('DELETE FROM platform.rest_write_requests WHERE id = $1', [id]);
    return captured.rows.map(values => ({
      action: values[0] as CapturedChange['action'],
      row: Object.fromEntries(captured.fields.slice(1).map((field, index) => [field.name, values[index + 1]])),
    }));
  });
  return { response, changes };
}
