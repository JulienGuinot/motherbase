import { EvilBarChart } from '@/shared/ui/charts/evil/recharts-bar-chart';
import type { ChartConfig } from '@/shared/ui/charts/evil/recharts-chart';
import { categoricalPalette } from '@/shared/ui/charts/palette';

/** recharts' `minPointSize`: 3px for a real count, nothing for an empty slot. */
export function nonZeroMin(value: number | null | undefined) {
  return value ? 3 : 0;
}

export interface StackedSeries {
  /** Column in the rows. Becomes a CSS variable name, so keep it to [a-z0-9]. */
  key: string;
  label: string;
  /**
   * A colour that means something on its own (a log level's state colour), as
   * a CSS var so it follows the theme. Without it, the categorical palette.
   */
  color?: string;
}

/**
 * Several series stacked per time slot, drawn by EvilCharts. No legend of its
 * own: the caller names the series beside it (the overview's source cards).
 * Series take the categorical palette in order, light and dark columns alike,
 * so a colour always names one series; clicking a bar isolates its series.
 */
export default function StackedBarTrend({
  rows,
  series,
  xKey,
  height = 180,
  labelFormat,
  axes = true,
}: {
  rows: Record<string, string | number>[];
  series: StackedSeries[];
  xKey: string;
  height?: number;
  labelFormat?: (x: string) => string;
  /** Off for a strip chart under a header: bars and tooltip only. */
  axes?: boolean;
}) {
  const light = categoricalPalette('light');
  const dark = categoricalPalette('dark');
  const config: ChartConfig = Object.fromEntries(
    series.map((s, i) => [
      s.key,
      { label: s.label, colors: s.color ? { light: [s.color], dark: [s.color] } : { light: [light[i]], dark: [dark[i]] } },
    ]),
  );
  const first = rows[0]?.[xKey];
  const last = rows.at(-1)?.[xKey];
  return (
    <div style={{ height }}>
      <EvilBarChart
        data={rows}
        config={config}
        stackType="stacked"
        barRadius={2}
        backgroundVariant={axes ? 'dots' : undefined}
        className="aspect-auto h-full"
        chartProps={{ margin: { top: 8, right: 0, left: 0, bottom: 0 }, barCategoryGap: '24%' }}
      >
        {axes ? (
          <>
            <EvilBarChart.XAxis
              dataKey={xKey}
              ticks={first == null || last == null ? [] : [String(first), String(last)]}
              interval={0}
              tick={({ x, y, payload, index }: { x?: number | string; y?: number | string; payload?: { value?: unknown }; index?: number }) => (
                <text x={x} y={y} dy={10} textAnchor={index === 0 ? 'start' : 'end'} className="fill-muted-foreground" fontSize={12}>
                  {labelFormat ? labelFormat(String(payload?.value)) : String(payload?.value)}
                </text>
              )}
            />
            <EvilBarChart.Grid />
            <EvilBarChart.YAxis width={32} allowDecimals={false} tickCount={4} />
          </>
        ) : (
          <>
            <EvilBarChart.XAxis dataKey={xKey} hide />
            <EvilBarChart.YAxis hide />
          </>
        )}
        <EvilBarChart.Tooltip variant="frosted-glass" labelFormatter={labelFormat} />
        {series.map(s => (
          // A count of 1 under a peak of 40 would round to nothing, so a
          // non-zero segment keeps 3px. Only non-zero: a flat 3 draws every
          // empty source as a stripe in every slot.
          <EvilBarChart.Bar key={s.key} dataKey={s.key} isClickable barProps={{ minPointSize: nonZeroMin }} />
        ))}
      </EvilBarChart>
    </div>
  );
}
