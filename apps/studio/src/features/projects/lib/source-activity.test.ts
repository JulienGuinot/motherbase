import { describe, expect, it } from 'vitest';
import { sourceActivityRows } from '@/features/projects/lib/source-activity';

describe('sourceActivityRows', () => {
  it('pivots per-source buckets into one row per slot, keyed safely', () => {
    const { series, rows } = sourceActivityRows(
      [
        { name: 'api', buckets: [1, 2] },
        { name: 'edge runtime.v2', buckets: [0, 5] },
      ],
      ['t0', 't1'],
    );
    expect(series).toEqual([
      { key: 's0', label: 'api' },
      { key: 's1', label: 'edge runtime.v2' },
    ]);
    expect(rows).toEqual([
      { at: 't0', s0: 1, s1: 0 },
      { at: 't1', s0: 2, s1: 5 },
    ]);
  });

  it('counts a slot a source has no bucket for as zero', () => {
    expect(sourceActivityRows([{ name: 'a', buckets: [3] }], ['t0', 't1']).rows[1]).toEqual({ at: 't1', s0: 0 });
  });
});
