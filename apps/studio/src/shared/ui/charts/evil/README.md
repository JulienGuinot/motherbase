# evil

Vendored from [EvilCharts](https://github.com/legions-developer/evilcharts)
(MIT, see `LICENSE`), the recharts variant. EvilCharts is distributed as
copy-paste source, so these files are ours to change.

Local changes from upstream:

- Imports point at `@/shared/ui/charts/evil/*` and `@/shared/lib/cn`.
- `recharts-chart.tsx`: the dark theme selector is `[data-theme='dark']`, the
  attribute the studio sets, instead of `.dark`.
- `recharts-tooltip.tsx`: `ChartTooltipContent` takes a `valueFormatter`, and the
  bar and area `<Tooltip />` parts take `valueFormatter` and `labelFormatter`,
  so values read as `120 ms` or `4.2%` rather than raw numbers.
- `recharts-area-chart.tsx`: the series gradient is always laid out in user
  space across the plot. Upstream measures it against the line's own bounding
  box, which has zero height for a flat series, so its line was not painted.
- `recharts-bar-chart.tsx`: the 3px gap under each bar is only taken from bars
  taller than 8px, so a stacked segment worth 1 does not vanish into it.
- `recharts-bar-chart.tsx`: `RectRadius` is a type-only import
  (`verbatimModuleSyntax`), and the unused `EvilBrushRange` import is gone from
  the bar and area charts (lint).

Pages never import from here. They use `AreaTrend`, `BarTrend`, `Sparkline` and
`DonutChart`, which are built on these files.
