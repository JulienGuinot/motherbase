/** A source's log lines per time slot, oldest first, as `bucketCounts` returns them. */
export interface SourceBuckets {
  name: string;
  buckets: number[];
}

/**
 * Rows for a stacked bar chart of log lines by source: one row per slot, one
 * column per source. Columns are keyed `s0`, `s1`… rather than by source name,
 * because the chart turns each key into a CSS variable and an SVG id, and a
 * source name can hold any character. `series` maps the keys back to names.
 */
export function sourceActivityRows(sources: SourceBuckets[], times: string[]) {
  const series = sources.map((source, i) => ({ key: `s${i}`, label: source.name }));
  const rows = times.map((at, slot) => {
    const row: Record<string, string | number> = { at };
    sources.forEach((source, i) => {
      row[`s${i}`] = source.buckets[slot] ?? 0;
    });
    return row;
  });
  return { series, rows };
}
