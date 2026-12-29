import type { Tone } from '@/shared/ui/Badge';
import type { SlowQueryMetric } from '@/features/logs/types';

// The pure half of the "Slow SQL queries" section: the server sends two top-15
// lists from pg_stat_statements (by mean and by total time) that mostly share
// rows, so the section merges them, grades each statement and lets the reader
// re-sort one list instead of comparing two.

export type SlowQuerySort = 'total' | 'mean' | 'calls';

export type Severity = { tone: Tone; label: string };

/**
 * Mean execution time a statement is graded on. An OLTP query that answers in
 * under 20ms is not a finding; past 200ms it is felt by whoever is waiting.
 */
export const SLOW_MEAN_MS = 20;
export const VERY_SLOW_MEAN_MS = 200;

export function severityOf(meanMs: number): Severity {
  if (meanMs >= VERY_SLOW_MEAN_MS) return { tone: 'danger', label: 'Very slow' };
  if (meanMs >= SLOW_MEAN_MS) return { tone: 'warn', label: 'Slow' };
  return { tone: 'success', label: 'Fast' };
}

export type RankedSlowQuery = SlowQueryMetric & {
  severity: Severity;
  rowsPerCall: number;
  /** Total time relative to the heaviest statement in the list, 0..1. */
  shareOfMax: number;
};

/**
 * One list out of the two the server sends. A statement in both appears once:
 * pg_stat_statements normalises parameters, so equal text is the same statement.
 */
export function rankSlowQueries(
  byMean: SlowQueryMetric[],
  byTotal: SlowQueryMetric[],
  sort: SlowQuerySort,
): RankedSlowQuery[] {
  const unique = new Map<string, SlowQueryMetric>();
  for (const row of [...byTotal, ...byMean]) if (!unique.has(row.query)) unique.set(row.query, row);

  const rows = [...unique.values()];
  const maxTotal = Math.max(0, ...rows.map(row => row.totalExecTimeMs));
  const key: Record<SlowQuerySort, (row: SlowQueryMetric) => number> = {
    total: row => row.totalExecTimeMs,
    mean: row => row.meanExecTimeMs,
    calls: row => row.calls,
  };

  return rows
    .map(row => ({
      ...row,
      severity: severityOf(row.meanExecTimeMs),
      rowsPerCall: row.calls > 0 ? row.rows / row.calls : 0,
      shareOfMax: maxTotal > 0 ? row.totalExecTimeMs / maxTotal : 0,
    }))
    .sort((a, b) => key[sort](b) - key[sort](a));
}

/** Execution time at a readable grain: 3.4ms, 48ms, 12.3s, 1m 29s, 2h 05m. */
export function formatExecTime(ms: number): string {
  if (ms < 10) return `${ms.toFixed(1)}ms`;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const totalSec = Math.round(sec);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export type SqlTokenKind = 'keyword' | 'string' | 'number' | 'param' | 'text';
export type SqlToken = { kind: SqlTokenKind; text: string };

const KEYWORDS = new Set(
  (
    'select from where and or not in is null like ilike between order by group having limit offset ' +
    'insert into values update set delete returning join left right inner outer full cross on as ' +
    'distinct union all exists case when then else end with asc desc count sum avg min max ' +
    'create alter drop table index begin commit rollback for lateral any true false'
  ).split(' '),
);

// Strings first, so a keyword inside a literal stays part of the literal.
const SQL_TOKEN = /('(?:''|[^'])*'?)|(\$\d+)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)/g;

/**
 * A light tokeniser for a normalised statement: enough to make the verbs and
 * the `$1` placeholders stand out in a list, not a SQL parser. The text of the
 * tokens joined back together is always the input, unchanged.
 */
export function tokenizeSql(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let last = 0;
  const push = (kind: SqlTokenKind, text: string) => {
    const prev = tokens[tokens.length - 1];
    if (kind === 'text' && prev?.kind === 'text') prev.text += text;
    else tokens.push({ kind, text });
  };
  for (const match of sql.matchAll(SQL_TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) push('text', sql.slice(last, index));
    const [text, str, param, num, word] = match;
    if (str) push('string', text);
    else if (param) push('param', text);
    else if (num) push('number', text);
    else if (word && KEYWORDS.has(word.toLowerCase())) push('keyword', text);
    else push('text', text);
    last = index + text.length;
  }
  if (last < sql.length) push('text', sql.slice(last));
  return tokens;
}
