import { EvilAreaChart } from '@/shared/ui/charts/evil/recharts-area-chart';
import { FLAT_DOMAIN } from '@/shared/ui/charts/flat-domain';
import { seriesConfig } from '@/shared/ui/charts/series-config';

// One series over time, drawn by EvilCharts: a line that runs through the
// series gradient (orange into amber, red into rose) over a diagonal-hatched
// fill, a dashed grid and cursor, a frosted tooltip and a left-to-right reveal.
// `color` is a CSS var, so it follows light and dark.
export default function AreaTrend<T extends object>({
  data,
  xKey,
  yKey,
  color = 'var(--series)',
  height = 180,
  format,
  labelFormat,
  domain,
}: {
  data: T[];
  xKey: keyof T & string;
  yKey: keyof T & string;
  color?: string;
  height?: number;
  format?: (v: number) => string;
  labelFormat?: (v: string) => string;
  /** A fixed value axis, e.g. [0, 100] for a share: a flat 18% otherwise fills the plot. */
  domain?: [number, number];
}) {
  // recharts scales an all-zero series to 0..4, which a percent formatter
  // turns into an axis that tops out at 400%. A flat line needs a unit axis.
  const flat = data.every(point => !Number(point[yKey]));
  return (
    <div style={{ height }}>
      <EvilAreaChart
        data={data as Record<string, unknown>[]}
        config={seriesConfig(yKey, color)}
        curveType="monotone"
        className="aspect-auto h-full"
        chartProps={{ margin: { top: 8, right: 4, left: 0, bottom: 0 } }}
      >
        <EvilAreaChart.Grid />
        <EvilAreaChart.XAxis dataKey={xKey} tickFormatter={labelFormat} minTickGap={48} />
        <EvilAreaChart.YAxis
          width={52}
          tickCount={5}
          tickFormatter={format ? (v: unknown) => format(Number(v)) : undefined}
          domain={domain ?? (flat ? FLAT_DOMAIN : undefined)}
        />
        <EvilAreaChart.Tooltip variant="frosted-glass" valueFormatter={format} labelFormatter={labelFormat} />
        <EvilAreaChart.Area dataKey={yKey} variant="lines" strokeVariant="solid" strokeWidth={2}>
          <EvilAreaChart.ActiveDot variant="colored-border" />
        </EvilAreaChart.Area>
      </EvilAreaChart>
    </div>
  );
}
