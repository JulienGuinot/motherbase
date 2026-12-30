import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from './sql.service';

const BATCH_ROWS = 200;
/** What one result may weigh as JSON. The API container has 512 MB by default, and holds it several times over. */
const MAX_RESULT_CHARS = 16 * 1024 * 1024;

export interface BoundedRows {
  rows: Record<string, unknown>[];
  /** The query had more rows than these. */
  truncated: boolean;
  /** How many it had in all, when they were counted. */
  totalRows?: number;
}

/**
 * Whether Postgres accepts this read behind a cursor: a query that writes
 * nothing. `code` is the statement without its comments and literals.
 */
export function canUseCursor(code: string): boolean {
  if (!/^\(*\s*(SELECT|WITH|VALUES|TABLE)\b/i.test(code)) return false;
  return !/\b(INSERT|UPDATE|DELETE|MERGE|INTO)\b/i.test(code.replace(/\bFOR\s+(NO\s+KEY\s+)?UPDATE\b/gi, ' '));
}

/**
 * Read at most `maxRows` rows of a query, never holding the rest in memory.
 * Must run inside a transaction, which is where a cursor lives.
 */
export async function readBounded(
  executor: SqlExecutor,
  statement: string,
  maxRows: number,
  mayHaveEffects: boolean
): Promise<BoundedRows> {
  const cursor = `mb_read_${randomUUID().replaceAll('-', '')}`;
  await executor.$executeRawUnsafe(`DECLARE ${cursor} NO SCROLL CURSOR FOR ${statement}`);
  const rows: Record<string, unknown>[] = [];
  let chars = 0;
  let more = true;
  while (more && rows.length <= maxRows && chars <= MAX_RESULT_CHARS) {
    const wanted = Math.min(BATCH_ROWS, maxRows + 1 - rows.length);
    const batch = await executor.$queryRawUnsafe<Record<string, unknown>[]>(`FETCH ${wanted} FROM ${cursor}`);
    rows.push(...batch);
    chars += JSON.stringify(batch, (_key, value) => (typeof value === 'bigint' ? String(value) : value)).length;
    more = batch.length === wanted;
  }
  const truncated = more && (rows.length > maxRows || chars > MAX_RESULT_CHARS);
  // A function called once per row must still run for every row, as it would
  // without the cursor.
  const totalRows = truncated && mayHaveEffects
    ? rows.length + (await executor.$executeRawUnsafe(`MOVE FORWARD ALL FROM ${cursor}`))
    : undefined;
  await executor.$executeRawUnsafe(`CLOSE ${cursor}`);
  return { rows: rows.slice(0, maxRows), truncated, totalRows };
}
