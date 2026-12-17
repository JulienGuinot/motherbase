import { describe, expect, it } from 'vitest';
import { seriesConfig } from '@/shared/ui/charts/series-config';

describe('seriesConfig', () => {
  it('gives the known series a two-stop gradient in both themes', () => {
    const entry = seriesConfig('rps', 'var(--series)').rps;
    expect(entry.colors).toEqual({
      light: ['var(--series)', 'var(--series-end)'],
      dark: ['var(--series)', 'var(--series-end)'],
    });
  });

  it('keeps failures red, ending in rose rather than the brand amber', () => {
    expect(seriesConfig('errs', 'var(--red)').errs.colors?.light).toEqual(['var(--red)', 'var(--red-end)']);
  });

  it('draws any other colour flat', () => {
    expect(seriesConfig('n', '#123456').n.colors?.light).toEqual(['#123456']);
  });
});
