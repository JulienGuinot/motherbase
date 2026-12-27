import type { PoolClient } from 'pg';
import { quoteIdent } from '../admin/schema-ddl';

interface Gate {
  bypass: boolean;
  readable: boolean;
  enabled: boolean;
  permissive: string[];
  restrictive: string[];
}

/**
 * Which of these deleted rows the current role could read before they went.
 *
 * A row that is gone cannot be selected under RLS any more, so the table's own
 * SELECT policies are evaluated on its last image instead, as the subscriber:
 * same role, same claims, same functions. A policy that reads other tables sees
 * them as they are now.
 *
 * `rows` is the jsonb text of an array of whole rows, never decoded by Node: a
 * bigint or a bytea would not survive the trip.
 */
export async function visibleDeletedRows(client: PoolClient, table: string, rows: string): Promise<Set<string>> {
  const relation = `public.${quoteIdent(table)}`;
  const { rows: [gate] } = await client.query<Gate>(
    `WITH applicable AS (
       SELECT * FROM pg_policy
       WHERE polrelid = $1::regclass AND polcmd IN ('r', '*')
         AND EXISTS (SELECT 1 FROM unnest(polroles) role WHERE role = 0 OR pg_has_role(role, 'USAGE'))
     )
     SELECT r.rolbypassrls OR r.rolsuper AS bypass,
            has_column_privilege(c.oid, 'id', 'SELECT') AS readable,
            c.relrowsecurity AS enabled,
            ARRAY(SELECT pg_get_expr(p.polqual, p.polrelid) FROM applicable p WHERE p.polpermissive) AS permissive,
            ARRAY(SELECT pg_get_expr(p.polqual, p.polrelid) FROM applicable p WHERE NOT p.polpermissive) AS restrictive
     FROM pg_class c
     JOIN pg_roles r ON r.rolname = current_user
     WHERE c.oid = $1::regclass`,
    [relation],
  );
  if (!gate?.readable) return new Set();

  let where = 'true';
  if (gate.enabled && !gate.bypass) {
    if (!gate.permissive.length) return new Set();
    const permissive = gate.permissive.map(expression => `(${expression})`).join(' OR ');
    where = [permissive, ...gate.restrictive].map(expression => `(${expression})`).join(' AND ');
  }
  // The alias is the table's own name: a policy may qualify its columns with it.
  const visible = await client.query<{ id: unknown }>(
    `SELECT ${quoteIdent(table)}."id" FROM jsonb_populate_recordset(NULL::${relation}, $1::jsonb) AS ${quoteIdent(table)} WHERE ${where}`,
    [rows],
  );
  return new Set(visible.rows.map(row => String(row.id)));
}
