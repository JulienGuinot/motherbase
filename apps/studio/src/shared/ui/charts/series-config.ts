import type { ChartConfig } from '@/shared/ui/charts/evil/recharts-chart';

/**
 * The second stop of a series' gradient, keyed by the series colour. EvilCharts
 * paints strokes and fills from a gradient across the colours it is given; a
 * colour with no entry here is drawn flat.
 */
const GRADIENT_END: Record<string, string> = {
  'var(--series)': 'var(--series-end)',
  'var(--red)': 'var(--red-end)',
};

/**
 * The EvilCharts config for a single series. The colours are CSS vars, which
 * already resolve per theme, so light and dark get the same values. The label
 * is empty: every chart sits under a card title that names the series, so the
 * tooltip shows the time and the value without repeating the field name.
 */
export function seriesConfig(key: string, color: string): ChartConfig {
  const end = GRADIENT_END[color];
  const colors = end ? [color, end] : [color];
  return { [key]: { label: '', colors: { light: colors, dark: colors } } };
}
