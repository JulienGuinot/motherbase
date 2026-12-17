import { LabelList } from 'recharts';
import { EvilBarChart } from '@/shared/ui/charts/evil/recharts-bar-chart';
import { FLAT_DOMAIN } from '@/shared/ui/charts/flat-domain';
import { seriesConfig } from '@/shared/ui/charts/series-config';

// Bars, drawn by EvilCharts. Three shapes, picked from the props:
// - `horizontal`: a ranking, with the value written at the tip of each bar;
// - `labelFormat`: a time series, with only the window's two ends on the axis;
// - none of these: categories along the bottom, with a value axis.
export default function BarTrend<T extends object>({
  data,
  xKey,
  yKey,
  color = 'var(--series)',
  height = 180,
  format,
  labelFormat,
  horizontal,
  categoryWidth = 150,
}: {
  data: T[];
  xKey: keyof T & string;
  yKey: keyof T & string;
  color?: string;
  height?: number;
  format?: (v: number) => string;
  /** Formats the x value, for a time series whose raw x is an ISO timestamp. */
  labelFormat?: (x: string) => string;
  /**
   * Bars left to right with the categories down the side. Category names longer
   * than a few characters are unreadable at -30° along the bottom of a vertical
   * chart; `platform.webhook_deliveries` was rendering as `…ebhook_deliveries`.
   */
  horizontal?: boolean;
  /** Room for the category labels, when horizontal. */
  categoryWidth?: number;
}) {
  // Same as AreaTrend: an all-zero series would otherwise get recharts' 0..4 axis.
  const valueDomain = data.every(point => !Number(point[yKey])) ? FLAT_DOMAIN : undefined;
  const rows = data as Record<string, unknown>[];
  const config = seriesConfig(yKey, color);
  const tooltip = <EvilBarChart.Tooltip variant="frosted-glass" valueFormatter={format} labelFormatter={labelFormat} />;

  if (horizontal) {
    // A ranking: the value is written at the tip of each bar, so no value axis
    // and no grid are needed to read it.
    return (
      <div style={{ height }}>
        <EvilBarChart
          data={rows}
          config={config}
          layout="horizontal"
          barCategoryGap={8}
          barRadius={4}
          backgroundVariant="dots"
          className="aspect-auto h-full"
          chartProps={{ margin: { top: 4, right: 64, left: 0, bottom: 4 } }}
        >
          <EvilBarChart.XAxis domain={valueDomain} hide />
          <EvilBarChart.YAxis dataKey={xKey} width={categoryWidth} interval={0} />
          {tooltip}
          <EvilBarChart.Bar
            dataKey={yKey}
            variant="hatched"
            enableHoverHighlight
            barProps={{
              maxBarSize: 18,
              children: (
                <LabelList
                  dataKey={yKey}
                  position="right"
                  offset={8}
                  className="fill-muted-foreground tabular-nums"
                  fontSize={11}
                  formatter={(v: unknown) => (format ? format(Number(v)) : String(v ?? ''))}
                />
              ),
            }}
          />
        </EvilBarChart>
      </div>
    );
  }

  if (labelFormat) {
    // A time series: solid bars running orange into amber on a dotted field
    // (sixty buckets are too thin to carry hatching without moiré), no value axis
    // (the card header carries the number, the tooltip the exact one), and
    // only the window's two ends on the time axis.
    const first = rows[0]?.[xKey];
    const last = rows.at(-1)?.[xKey];
    return (
      <div style={{ height }}>
        <EvilBarChart
          data={rows}
          config={config}
          className="aspect-auto h-full"
          barRadius={3}
          backgroundVariant="dots"
          chartProps={{ margin: { top: 8, right: 0, left: 0, bottom: 0 }, barCategoryGap: '12%' }}
        >
          <EvilBarChart.XAxis
            dataKey={xKey}
            ticks={first == null || last == null ? [] : [first as string, last as string]}
            interval={0}
            // The two ends hug the plot's edges, so anchor them inward: a
            // centred label on the first bar is cut off by the card.
            tick={({ x, y, payload, index }: { x?: number | string; y?: number | string; payload?: { value?: unknown }; index?: number }) => (
              <text x={x} y={y} dy={10} textAnchor={index === 0 ? 'start' : 'end'} className="fill-muted-foreground" fontSize={12}>
                {labelFormat(String(payload?.value))}
              </text>
            )}
          />
          <EvilBarChart.YAxis domain={valueDomain} hide />
          {tooltip}
          <EvilBarChart.Bar dataKey={yKey} enableHoverHighlight />
        </EvilBarChart>
      </div>
    );
  }

  return (
    <div style={{ height }}>
      <EvilBarChart
        data={rows}
        config={config}
        className="aspect-auto h-full"
        barRadius={4}
        backgroundVariant="dots"
        chartProps={{ margin: { top: 8, right: 4, left: 0, bottom: 0 } }}
      >
        <EvilBarChart.Grid />
        <EvilBarChart.XAxis dataKey={xKey} interval={0} angle={-30} textAnchor="end" height={54} />
        <EvilBarChart.YAxis
          domain={valueDomain}
          width={44}
          tickCount={4}
          tickFormatter={format ? (v: unknown) => format(Number(v)) : undefined}
        />
        {tooltip}
        <EvilBarChart.Bar dataKey={yKey} variant="hatched" enableHoverHighlight barProps={{ maxBarSize: 28 }} />
      </EvilBarChart>
    </div>
  );
}
