import type { LevelHistogramRow } from '@/features/logs/lib/log-stream';
import { formatClock } from '@/shared/lib/format';
import StackedBarTrend, { type StackedSeries } from '@/shared/ui/charts/StackedBarTrend';

/**
 * The level colours the rest of the logs UI uses (the `.dot-info` dot in the
 * table is blue), so a bar and a row of the same level match. The brand orange
 * is kept off info: it sat one step from the amber of a warning.
 */
const LEVELS: StackedSeries[] = [
  { key: 'info', label: 'Info', color: 'var(--blue)' },
  { key: 'warn', label: 'Warn', color: 'var(--amber)' },
  { key: 'error', label: 'Error', color: 'var(--red)' },
];

/**
 * Stacked volume-over-time bars for the log header.
 *
 * Bars, not a line: these are counts, and a line draws a slope between two
 * buckets that never happened. Stacking them by level answers "was that spike
 * traffic, or errors" without a second chart, and the tooltip gives the split.
 */
export function LogHistogram({
  rows,
  height = 64,
  range,
}: {
  rows: LevelHistogramRow[];
  height?: number;
  /** Left-hand caption, e.g. "15m", so the axis is not a mystery. */
  range?: string;
}) {
  return (
    <div>
      <StackedBarTrend
        rows={rows as unknown as Record<string, string | number>[]}
        series={LEVELS}
        xKey="at"
        height={height}
        labelFormat={formatClock}
        axes={false}
      />
      {range && (
        <div className="mt-1.5 flex justify-between text-[10px]" style={{ color: 'var(--text-mute)' }}>
          <span>{range} ago</span>
          <span>now</span>
        </div>
      )}
    </div>
  );
}
