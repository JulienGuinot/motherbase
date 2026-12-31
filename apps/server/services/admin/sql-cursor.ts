import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from './sql.service';

const MAX_BATCH_ROWS = 200;
const BATCH_CHARS = 2 * 1024 * 1024;
/** What one result may weigh as JSON. The API container has 512 MB by default, and holds it several times over. */
const MAX_RESULT_CHARS = 16 * 1024 * 1024;

/**
 * How many rows to fetch next, given what the last ones weighed. A row can hold
 * anything from a boolean to a file, and a batch is in memory whole: start with
 * one, and grow only as far as the rows prove small.
 */
export function nextBatchRows(last: { rows: number; chars: number } | null, max: number): number {
  if (!last?.rows) return 1;
  const fitting = Math.floor(BATCH_CHARS / Math.max(1, last.chars / last.rows));
  return Math.max(1, Math.min(max, last.rows * 10, fitting));
}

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
  let chars = 2; // JSON array brackets
  let fetched = 0;
  let truncated = false;
  let last: { rows: number; chars: number } | null = null;
  while (true) {
    const wanted = Math.min(nextBatchRows(last, MAX_BATCH_ROWS), maxRows + 1 - rows.length);
    const batch = await executor.$queryRawUnsafe<Record<string, unknown>[]>(`FETCH ${wanted} FROM ${cursor}`);
    fetched += batch.length;
    const before = chars;
    for (const row of batch) {
      const size = JSON.stringify(row, (_key, value) => (typeof value === 'bigint' ? String(value) : value)).length;
      chars += size + (rows.length ? 1 : 0);
      if (rows.length === maxRows || chars > MAX_RESULT_CHARS) {
        truncated = true;
        break;
      }
      rows.push(row);
    }
    if (truncated || batch.length < wanted) break;
    last = { rows: batch.length, chars: chars - before };
  }
  // A function called once per row must still run for every row, as it would
  // without the cursor.
  const totalRows = truncated && mayHaveEffects
    ? fetched + (await executor.$executeRawUnsafe(`MOVE FORWARD ALL FROM ${cursor}`))
    : undefined;
  await executor.$executeRawUnsafe(`CLOSE ${cursor}`);
  return { rows, truncated, totalRows };
}
