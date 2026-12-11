import { describe, expect, it } from 'vitest';
import { bucketCounts, bucketStarts } from '@/shared/lib/buckets';

const NOW = Date.parse('2026-01-01T01:00:00.000Z');
const HOUR = 60 * 60_000;

describe('bucketCounts / bucketStarts', () => {
  it('puts each item in the slot whose start bucketStarts reports', () => {
    const counts = bucketCounts(
      [{ at: '2026-01-01T00:00:00.000Z' }, { at: '2026-01-01T00:31:00.000Z' }, { at: '2025-12-31T23:00:00.000Z' }],
      4,
      HOUR,
      NOW,
    );
    expect(counts).toEqual([1, 0, 1, 0]);
    expect(bucketStarts(4, HOUR, NOW)).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:15:00.000Z',
      '2026-01-01T00:30:00.000Z',
      '2026-01-01T00:45:00.000Z',
    ]);
  });
});
