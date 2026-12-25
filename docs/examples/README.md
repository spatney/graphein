# Graphein example specs

Each file is a complete, runnable [`ChartSpec`](../spec-reference.md) (or
[`DashboardSpec`](../spec-reference.md#dashboards)) with small inline data. They ship with the
package. Drop one into `render()` — or `renderDashboard()` for the dashboard example:

```ts
import { render, renderDashboard } from 'graphein';
import line from 'graphein/examples/line.json';
import dashboard from 'graphein/examples/dashboard.json';
render('#app', line);
renderDashboard('#app', dashboard);
```

| File | Type | Expected diagnostics |
| --- | --- | --- |
| [line.json](./line.json) | line | — |
| [line-forecast.json](./line-forecast.json) | line + trend with a confidence band and forecast, extremes labelled | — |
| [line-german.json](./line-german.json) | line (filled) in German through `locale`, with `insights` | — |
| [small-multiples.json](./small-multiples.json) | line in panels with independent scales (`facet`) | — |
| [area-stacked.json](./area-stacked.json) | area (stacked) | — |
| [bar-grouped.json](./bar-grouped.json) | bar (grouped) | — |
| [bar-ranked.json](./bar-ranked.json) | bar (horizontal, sorted, labelled) that sums its rows with `aggregate` | — |
| [combo-dual-axis.json](./combo-dual-axis.json) | combo (dual axis) | `combo-dual-axis` info: the example intentionally demonstrates a secondary axis. |
| [transform-aggregate.json](./transform-aggregate.json) | bar + in-spec `transform` (filter + aggregate) | — |
| [scatter.json](./scatter.json) | scatter (bubble) | — |
| [pie-donut.json](./pie-donut.json) | pie (donut) | — |
| [donut-callouts.json](./donut-callouts.json) | pie (donut) + outside callout labels | `pie-too-many-slices` warning: the example intentionally shows many small callouts. |
| [funnel.json](./funnel.json) | funnel (conversion) | — |
| [heatmap.json](./heatmap.json) | heatmap | — |
| [kpi.json](./kpi.json) | kpi (scorecard: sparkline + markers + comparisons) | — |
| [kpi-card.json](./kpi-card.json) | kpi (single number — degrades to a card, `aggregate:'last'`) | — |
| [table.json](./table.json) | table | — |
| [rich-table.json](./rich-table.json) | table + conditional formatting + totals | — |
| [matrix.json](./matrix.json) | matrix | — |
| [pivot-matrix.json](./pivot-matrix.json) | matrix (pivot) + show-as % + heatmap | — |
| [box.json](./box.json) | box (distribution) | — |
| [violin.json](./violin.json) | violin (density + quartile box) | — |
| [sankey.json](./sankey.json) | sankey (flow) | — |
| [network.json](./network.json) | network (directed links, node groups) | — |
| [choropleth.json](./choropleth.json) | choropleth (map) | — |
| [radar.json](./radar.json) | radar (spider profile, several series) | — |
| [gantt.json](./gantt.json) | gantt (tasks, progress, milestones) | — |
| [sunburst.json](./sunburst.json) | sunburst (multi-level rings) | — |
| [candlestick.json](./candlestick.json) | candlestick (OHLC + support/resistance) | — |
| [bubble-map.json](./bubble-map.json) | bubbleMap (sized points over a basemap) | — |
| [radial-bar.json](./radial-bar.json) | radialBar (progress rings) | — |
| [bar-sketch.json](./bar-sketch.json) | bar + hand-drawn `sketch` mode | — |
| [slicer-dropdown.json](./slicer-dropdown.json) | dropdown slicer | — |
| [dashboard.json](./dashboard.json) | dashboard (auto cross-filter + highlight) | — |
| [dashboard-overview-detail.json](./dashboard-overview-detail.json) | dashboard (brush an overview to zoom a detail and filter the rest) | — |
| [dashboard-sections.json](./dashboard-sections.json) | dashboard (sections + cards + responsive) | — |

All examples are validated against [`../chart-spec.schema.json`](../chart-spec.schema.json),
which is generated from the TypeScript spec types via `npm run gen:schema`.
They are also covered by `diagnostics.test.ts`, which validates each JSON file and
renders it through the core headless path plus the DOM runtime. Expected diagnostics
in the table are intentional teaching/lint findings; a dash means no intentional
diagnostic is part of the example.
