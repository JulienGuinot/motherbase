import { describe, expect, it } from 'vitest';
import { formatExecTime, rankSlowQueries, severityOf, tokenizeSql } from './slow-queries';

const row = (query: string, calls: number, mean: number, rows = calls) => ({
  query,
  calls,
  meanExecTimeMs: mean,
  totalExecTimeMs: calls * mean,
  rows,
});

describe('rankSlowQueries', () => {
  const a = row('SELECT a', 1000, 5);     // total 5000
  const b = row('SELECT b', 2, 900);      // total 1800
  const c = row('SELECT c', 10, 50, 500); // total 500

  it('lists a statement present in both server lists once', () => {
    const ranked = rankSlowQueries([b, a], [a, b, c], 'total');
    expect(ranked.map(r => r.query)).toEqual(['SELECT a', 'SELECT b', 'SELECT c']);
  });

  it('re-sorts the merged list by the chosen measure', () => {
    expect(rankSlowQueries([b, c], [a], 'mean').map(r => r.query)).toEqual(['SELECT b', 'SELECT c', 'SELECT a']);
    expect(rankSlowQueries([b, c], [a], 'calls').map(r => r.query)).toEqual(['SELECT a', 'SELECT c', 'SELECT b']);
  });

  it('measures each total against the heaviest one and derives rows per call', () => {
    const ranked = rankSlowQueries([], [a, c], 'total');
    expect(ranked[0].shareOfMax).toBe(1);
    expect(ranked[1].shareOfMax).toBeCloseTo(0.1);
    expect(ranked[1].rowsPerCall).toBe(50);
  });

  it('does not divide by zero on a statement never called', () => {
    const [only] = rankSlowQueries([], [row('SELECT z', 0, 0, 0)], 'total');
    expect(only.rowsPerCall).toBe(0);
    expect(only.shareOfMax).toBe(0);
  });
});

describe('severityOf', () => {
  it('grades on the mean time thresholds', () => {
    expect(severityOf(19.9).tone).toBe('success');
    expect(severityOf(20).tone).toBe('warn');
    expect(severityOf(200).tone).toBe('danger');
  });
});

describe('formatExecTime', () => {
  it('picks a readable unit', () => {
    expect(formatExecTime(3.42)).toBe('3.4ms');
    expect(formatExecTime(48.2)).toBe('48ms');
    expect(formatExecTime(12_300)).toBe('12.3s');
    expect(formatExecTime(88_688)).toBe('1m 29s');
    expect(formatExecTime(7_500_000)).toBe('2h 05m');
  });
});

describe('tokenizeSql', () => {
  it('round-trips the input and marks keywords, params and literals', () => {
    const sql = "SELECT * FROM orders WHERE id = $1 AND note = 'from me' LIMIT 20";
    const tokens = tokenizeSql(sql);
    expect(tokens.map(t => t.text).join('')).toBe(sql);
    const kinds = (kind: string) => tokens.filter(t => t.kind === kind).map(t => t.text);
    expect(kinds('keyword')).toEqual(['SELECT', 'FROM', 'WHERE', 'AND', 'LIMIT']);
    expect(kinds('param')).toEqual(['$1']);
    expect(kinds('string')).toEqual(["'from me'"]);
    expect(kinds('number')).toEqual(['20']);
  });

  it('keeps an unterminated literal cut by the server truncation intact', () => {
    const sql = "SELECT 'abc";
    expect(tokenizeSql(sql).map(t => t.text).join('')).toBe(sql);
  });
});
