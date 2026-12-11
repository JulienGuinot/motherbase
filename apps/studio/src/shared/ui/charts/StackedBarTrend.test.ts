import { describe, expect, it } from 'vitest';
import { nonZeroMin } from '@/shared/ui/charts/StackedBarTrend.impl';

describe('nonZeroMin', () => {
  it('keeps a real count visible and draws nothing for an empty slot', () => {
    expect(nonZeroMin(1)).toBe(3);
    expect(nonZeroMin(0)).toBe(0);
    expect(nonZeroMin(null)).toBe(0);
    expect(nonZeroMin(undefined)).toBe(0);
  });
});
