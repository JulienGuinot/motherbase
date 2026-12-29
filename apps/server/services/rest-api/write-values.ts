/**
 * A request value as the driver should bind it.
 *
 * node-postgres sends a JS array as a Postgres array literal (`{1,2}`). That is
 * right for an `int[]` or `text[]` column, and wrong for everything else that
 * takes a JSON array: a `jsonb` column rejects `{1,2}`, and so does a pgvector
 * `vector`, whose input is `[1,2]`. PostgREST receives the JSON text and lets
 * the column's type parse it, so supabase-js code that writes an embedding or
 * a jsonb list as an array works there. Same here: an array bound to anything
 * but a Postgres array goes as its JSON text, which every such type parses.
 */
export function bindableValue(value: unknown, targetIsPgArray: boolean): unknown {
  return Array.isArray(value) && !targetIsPgArray ? JSON.stringify(value) : value;
}
