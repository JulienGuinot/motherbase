import { describe, expect, it } from 'vitest';
import { seriesColor } from './series-color';
import { REPORT_METRICS } from './report-metrics';

describe('seriesColor', () => {
  it('draws only failure measures in red', () => {
    expect(seriesColor('errs')).toBe('var(--red)');
    expect(seriesColor('errorRate')).toBe('var(--red)');
    for (const field of ['rps', 'reqs', 'p95', 'memMb'] as const) {
      expect(seriesColor(field)).toBe('var(--series)');
    }
  });

  it('gives a report chart the colour its metric has on the Observability pages', () => {
    for (const metric of Object.values(REPORT_METRICS)) {
      expect(metric.color).toBe(seriesColor(metric.field));
    }
  });
});
