<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/graphein-logo-horizontal-dark.svg">
    <img alt="Graphein" src="docs/images/graphein-logo-horizontal.svg" width="360">
  </picture>
</p>

<p align="center"><strong>Agent-first</strong> data visualization from JSON-serializable chart specs.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/graphein"><img alt="Latest version of graphein on npm" src="https://img.shields.io/npm/v/graphein"></a>
</p>

# Graphein

Graphein is a zero-runtime-dependency TypeScript visualization engine. The one rule is: emit one JSON-serializable `ChartSpec` with a `type`, a flat `data` array, and, for cartesian charts, an `encoding` that maps fields to channels.

That shape is meant for generated code and ordinary application code alike. Specs contain data, marks, encodings, transforms, selections, layout, and formatting, but not callbacks. You can validate a spec before rendering with `validateSpec(spec)`, apply safe JSON Patch repairs with `repairSpec(spec)`, render it with `render(container, spec)`, and inspect the result with `chart.report()`.

## For coding agents

Most visualization libraries assume a human in an editor: write code, look at the canvas, adjust, and repeat. A coding agent has no editor and no eyes on the result — it emits text and needs to know whether that text produced a correct chart without looking at a screen. Graphein is designed around that constraint.

A spec is plain JSON, so a model emits one object instead of imperative drawing code or a config tree laced with callbacks. Every step after generation then returns structured data instead of pixels: validation reports errors with JSON Patch fixes, `repairSpec` applies the safe ones, `chart.report()` grades the rendered model for clipped labels, legend overflow, and low-contrast colors, and `summarize(spec)` writes deterministic alt text. The whole generate → validate → repair → render → verify loop closes in JSON, with no human and no vision model. See [The spec loop](#the-spec-loop) for the mechanics, and `graphein-mcp` to expose that loop to MCP clients as tools.

| Capability an agent relies on | Graphein | Imperative (e.g. D3) | Config libraries (e.g. Chart.js, Plotly) | JSON grammar (e.g. Vega-Lite) |
| --- | --- | --- | --- | --- |
| Spec is plain, serializable JSON | Yes | No, imperative code | Partial, config plus callbacks | Yes |
| Pre-render validation with fixable errors | Yes, JSON Patch | No | No | Partial, unstructured errors |
| One-call automatic repair | Yes | No | No | No |
| Reads specs written for other libraries | Yes, five of them | No | No | No |
| Post-render critique without a vision model | Yes, `report()` | No | No | No |
| Deterministic natural-language summary | Yes, `summarize()` | No | No | No |
| First-class MCP server | Yes | No | No | No |

The `graphein` package also carries its agent guide, spec reference, and JSON Schema (`graphein/schema.json`), so an agent working in your repository can read them from `node_modules` without a network.

Because selections and dashboards are data too, an agent can emit, store, diff, and replay an entire interactive page as JSON — not just a static picture, but a chart it can generate, check, and explain.

The core package includes the chart model, scales, ticks, colors, transforms, layout, Canvas2D mark rendering, DOM/SVG overlays, tables, matrix pivots, slicers, and dashboards. It ships without runtime dependencies. Native rendering lives in `@graphein/node`; React support lives in `@graphein/react`; MCP integration lives in `graphein-mcp`.

## Gallery

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/showcase-dark.png">
  <img src="docs/images/showcase.png" alt="Twenty-four Graphein charts: a stacked area, two years of candlesticks with volume, a sunburst, 6,000 shaded points, grouped bars, a network, a forecast, maps, a treemap, violins, a heatmap, a sankey, a radar, a combo, a gantt chart, a donut, a table, a waterfall, a dumbbell plot, a KPI, labeled lines, a gauge and bars drawn by hand">
</picture>

Each of these is one JSON spec, drawn by `@graphein/node` without a browser. `"theme": "dark"` and `"sketch": true` change the look and nothing else.

**[Live gallery → spatney.github.io/graphein](https://spatney.github.io/graphein/)** shows every chart type and technique on one sheet, filtered by the question you want to answer. Open an example to change its spec next to the chart, try it with long names, missing values or 10,000 rows, and take it away as a spec, a link, an image or code. Paste a spec your agent wrote, and the editor shows what is wrong with it and fixes most of it with a click. Paste a table, and it becomes a chart or a whole page. The site also has the guides, a reference generated from the schema, and a console for the MCP tools. Run `npm run gallery` to open it locally.

## Install

```bash
npm install graphein
```

```ts
import { render, validateSpec } from 'graphein';
```

For React, install the wrapper alongside React:

```bash
npm install @graphein/react react
```

```tsx
import { Chart } from '@graphein/react';
```

For headless PNG output in Node:

```bash
npm install @graphein/node graphein
```

```ts
import { renderChart } from '@graphein/node';

const { png, report } = renderChart(spec, { width: 900, height: 480, dpr: 2 });
```

For MCP clients:

```jsonc
{
  "mcpServers": {
    "graphein": { "command": "npx", "args": ["-y", "graphein-mcp"] }
  }
}
```

### Install from a GitHub release

Some npm proxies serve a new version only a week or two after it was published. The [latest GitHub release](https://github.com/spatney/graphein/releases/latest) therefore has the packages attached as `.tgz` files, the same as on npm. Add `allow-remote=root` to your project's `.npmrc`, since npm 12 refuses URLs without it, and install the file by its URL:

```bash
npm install https://github.com/spatney/graphein/releases/download/vX.Y.Z/graphein-X.Y.Z.tgz
```

The packages depend on each other, and npm asks the proxy for any that the command leaves out. So always include `graphein`, and for `graphein-mcp` also `@graphein/node`. This starts the MCP server, with the URL of a file for each name in brackets:

```bash
npx -y --allow-remote=root --package=<graphein> --package=<graphein-node> --package=<graphein-mcp> graphein-mcp
```

With pnpm, Yarn and Bun, `@graphein/react` and `@graphein/node` also need an override (`resolutions` in Yarn) that points `graphein` to the same URL. pnpm only accepts that with `blockExoticSubdeps: false`.

## Upgrading

The root `graphein` API is curated for authoring, validation, analysis,
rendering, formatting, scales, colors, themes, and selections. Renderer plumbing
now lives under the unstable `graphein/internal` subpath; see
[docs/UPGRADING.md](docs/UPGRADING.md) for the moved-name list.

`graphein-mcp` exposes these tools and serves the agent guide, JSON Schema, and spec reference as MCP resources.

<!-- generated:mcp-tools:start -->
| Tool | Title | Description |
| --- | --- | --- |
| `render_chart` | Render a Graphein chart | The one-call loop: validate a ChartSpec, auto-repair safe mistakes, render it, and return the PNG (or SVG) plus a vision-free critique (render report, lint warnings, repairs applied). `path` reads the rows from a data file; `output_path` saves the image. If the spec cannot be made valid, returns structured errors with JSON-Patch fixes instead of an image. Every type renders, including kpi, table, matrix, slicers and dashboard (as static snapshots). Vega-Lite, Chart.js, Plotly, ECharts and Highcharts specs are translated first. |
| `critique_chart` | Critique a Graphein chart without an image | Validate a ChartSpec, auto-repair safe mistakes, render it headlessly, and return only the RenderReport, deterministic summary, lint warnings, and repairs applied — no base64 PNG. Use this when you need diagnostics but not an image. |
| `validate_chart` | Validate a Graphein chart spec | Validate a ChartSpec without rendering. Returns structural errors (each with a JSON-Patch fix when unambiguous, plus did-you-mean suggestions) and best-practice lint warnings. Fast feedback before rendering. |
| `recommend_chart` | Recommend Graphein chart specs | Profile tidy rows, CSV/TSV text or a data file, and return its columns (types, gaps, ranges) with ranked ChartSpecs, rationale, alternatives, and explicit needs-decision/no-candidate findings. Use this before guessing a chart type or encoding; no supplied data is changed. |
| `recommend_dashboard` | Compose a Graphein dashboard from data | Turn tidy rows, CSV/TSV text or a data file into a complete DashboardSpec: filters, headline figures, trends, breakdowns and a table that filter each other. Reads text numbers and dates and unfolds a column per period on its own. Returns the spec with the choices to confirm; render or edit it like any other. |
| `transform_data` | Preview a Graphein data transform | Run a chart `transform` pipeline (parse, aggregate, filter, calculate, timeUnit, bin, fold, sort, limit, top, window, pivot, lookup, impute, density) and preview the resulting rows and columns. Use it to check a grouping or calculation, then put the same `transform` array in the ChartSpec. |
| `repair_chart` | Repair a Graphein chart spec | Apply Graphein repairs and return the corrected spec, JSON Patch ops, per-patch rationales, and whether it is now valid. The default safe level applies validator-provided fixes; level "data" may infer missing encodings and field-name typo fixes from the spec's own data. Also translates Vega-Lite, Chart.js, Plotly, ECharts and Highcharts specs, naming the settings that could not be carried over. |
| `list_chart_types` | List Graphein chart types | Return every supported chart type with its purpose, required and optional channels, how it treats repeated rows, and a minimal runnable starter. Set `details` for field roles, requirements and cardinality guidance. |
| `get_chart_schema` | Get the schema of one Graphein chart type | Return the exact fields of one chart type (or "dashboard") as JSON Schema, with its requirements and a starter spec. Parts every chart shares, such as transform and theme, are named there and returned when asked for by name. Much smaller than the full graphein://schema resource. |
| `summarize_chart` | Summarize a Graphein chart | Return a deterministic, plain-English description of what the chart's data shows (e.g. "Users grew 46% over six months, peaking in June"). Doubles as alt-text; needs no LLM. |
<!-- generated:mcp-tools:end -->

## Quick start

```ts
import { render, validateSpec } from 'graphein';
import type { ChartSpec } from 'graphein';

const spec: ChartSpec = {
  type: 'line',
  title: 'Monthly active users',
  data: [
    { month: '2024-01', users: 4200 },
    { month: '2024-02', users: 4650 },
    { month: '2024-03', users: 5010 },
    { month: '2024-04', users: 4880 },
    { month: '2024-05', users: 5430 },
    { month: '2024-06', users: 6120 },
  ],
  encoding: {
    x: { field: 'month', type: 'temporal' },
    y: { field: 'users', type: 'quantitative', format: ',d' },
  },
};

const result = validateSpec(spec);
if (result.valid === false) throw new Error(result.errors[0]?.message ?? 'Invalid chart spec');

const chart = render('#app', spec);

chart.update({ ...spec, title: 'Monthly active users, H1' });
chart.resize();
chart.destroy();
```

### React

```tsx
import { Chart } from '@graphein/react';

export function UsageChart({ spec }) {
  return (
    <div style={{ height: 360 }}>
      <Chart spec={spec} />
    </div>
  );
}
```

`<Chart spec={...} />` fills its container, updates when the content of `spec` changes (a new but equal object is free), and tears down on unmount. `useChart(spec)` is available when you want to attach Graphein to your own element. React is a peer dependency.

For server components and static pages, `StaticChart` from `@graphein/react/static` renders the chart as inline SVG with no client JavaScript:

```tsx
import { StaticChart } from '@graphein/react/static';

export default function Report() {
  return <StaticChart spec={spec} width={720} height={360} />;
}
```

## The spec loop

A generated spec should go through the same path as a handwritten one. `draft()` runs
that whole path in one call and returns everything the next iteration needs — in the
browser, or headless with no DOM:

```ts
import { draft } from 'graphein';

const { spec, valid, errors, warnings, repairs, report, summary } = draft(input, {
  container: '#app',      // or `target` for a headless 2D context; omit both to skip rendering
  repairLevel: 'data',    // 'safe' (default) applies only validator-proposed fixes
});
```

Rendering is skipped while errors remain, so an invalid spec never reaches the renderer.

The individual steps, when you want them:

1. Build tidy row-oriented data.
2. Pick a `type` and map fields through `encoding`, or use the fields required by the non-cartesian spec. `listChartTypes()` describes every type with its required channels and a runnable example, `starterSpec(type)` returns a minimal valid spec to fill in, and `recommendChart(rows)` ranks the types that fit your data. For a whole page, start from `recommendDashboard(rows)`.
3. Call `validateSpec(spec)`. If errors include safe fixes, call `repairSpec(spec)` and validate again.
4. Render with `render(container, spec)` or `<Chart spec={spec} />`.
5. Use `chart.report()` to check mark counts, clipped or colliding labels, legend overflow, contrast diagnostics, and the generated summary.

```ts
import { repairSpec, render, validateSpec } from 'graphein';

const firstPass = validateSpec(spec);
const fixed = firstPass.valid ? spec : repairSpec(spec).spec;
const secondPass = validateSpec(fixed);

if (secondPass.valid === false) {
  throw new Error(secondPass.errors.map((error) => error.message).join('\n'));
}

const chart = render('#app', fixed);
const report = chart.report();
```

`validateSpec` reports structural errors with paths and, when the correction is unambiguous, RFC 6902 JSON Patch fixes. `repairSpec` applies the safe fixes; `repairSpec(spec, { level: 'data' })` additionally uses the spec's own data to correct a mistyped `field`, scaffold a missing `encoding`, or infer a missing `type` — only when the match is unambiguous, and every change is returned with a rationale. `chart.report()` is computed from the resolved render model, so agents and tests can detect common render issues without image inspection.

Text diagnostics come from a ledger of what each renderer actually drew, so `text-clipped`, `label-collision`, and `text-occluded` apply to every chart type — pie callouts and sankey node names are checked exactly like axis tick labels.

`summarize(spec)` returns a deterministic natural-language description and is also surfaced through `chart.report().summary` and the chart `aria-description`.

## Data and specs as they come

An agent can pass on the table it was given. Numbers and dates written as text, and measures spread over columns, are read by steps that go into the spec, so the rows stay as they were:

```ts
const rows = [
  { region: 'North', 2023: '$1,200', 2024: '$1,450', 2025: '$1,610' },
  { region: 'South', 2023: '$980', 2024: '$1,020', 2025: '$990' },
];

recommendChart(rows)[0].spec;
// { type: 'line',
//   transform: [{ parse: { 2023: 'number', … } }, { fold: ['2023', '2024', '2025'], as: ['year', 'value'] }],
//   encoding: { x: { field: 'year' }, y: { field: 'value', format: '$,.0f' }, series: { field: 'region' } }, … }
```

In a spec you already have, `validateSpec` points such columns out and `repairSpec(spec, { level: 'data' })` adds the step.

`recommendDashboard` goes further and turns the table into a page: filters for its categories and dates, headline figures, the main measure over time and by category, and the rows themselves, all filtering each other.

```ts
const { spec, findings } = recommendDashboard(rows);
renderDashboard('#app', spec);  // or renderChart(spec) in Node
findings;                        // what to confirm: "adds up Revenue and averages Margin"
```

A table that arrives as text goes through `parseTable` first: `parseTable(csv).rows` reads CSV, TSV, Markdown tables, and JSON.

Specs written for another library work too. `repairSpec`, `draft`, and the MCP tools translate Vega-Lite, Chart.js, Plotly, ECharts, and Highcharts specs first, and say what they could not carry over:

```ts
const { spec, appliedDetails } = repairSpec(vegaLiteSpec);
appliedDetails[0].rationale; // 'Translated from Vega-Lite. Not carried over: encoding.tooltip.'
```

## Chart types

| Type | Use | Key fields |
| --- | --- | --- |
| `line` | Trends over time or another ordered x field | `encoding.x`, `encoding.y`, optional `series`, `yMin`/`yMax` |
| `area` | Filled trends, ranges, and stacked part-to-whole over time | `encoding.x`, `encoding.y`, optional `y2`, `series`, `stack` |
| `bar` | Category comparisons and ranges | `encoding.x`, `encoding.y`, optional `y2`, `series`, `stack`, `sort`, `yMin`/`yMax` |
| `combo` | Multiple cartesian layers on shared x, including bar plus line | `encoding.x`, `layers[]` |
| `scatter` | Relationship between two measures | `encoding.x`, `encoding.y`, optional `size`, `color`, `label` |
| `histogram` | Distribution of one quantitative field | `encoding.x`, optional `bin`, `density` |
| `pie` | Shares of a total, with optional donut mode | `encoding.theta`, `encoding.color`, optional `donut` |
| `heatmap` | Density or magnitude across two categories | `encoding.x`, `encoding.y`, `encoding.color` |
| `box` | Distribution by group | `encoding.x`, `encoding.y`, optional `series` |
| `violin` | Shape of a distribution by group | `encoding.x`, `encoding.y`, optional `series`, `inner`, `points` |
| `funnel` | Ordered conversion stages | `encoding.stage`, `encoding.value` |
| `sankey` | Weighted flows between nodes | `encoding.source`, `encoding.target`, `encoding.value` |
| `network` | Connections between things, cycles included | `encoding.source`, `encoding.target`, optional `value`, `group`, `layout`, `directed` |
| `choropleth` | Values or categories joined to GeoJSON features | `geo`, `encoding.key`, `encoding.color`, optional `featureId`, `bins`, `midpoint` |
| `treemap` | Hierarchical part-to-whole | `encoding.category`, `encoding.value`, optional `group`, `color` |
| `gauge` | Single value against a bounded scale | `value`, `max`, optional `target`, `bands` |
| `bullet` | Compact value versus target | `value`, optional `target`, `ranges` |
| `calendarHeatmap` | Daily values over a year-style grid | `encoding.date`, `encoding.color` |
| `waterfall` | Running total from signed deltas | `encoding.stage`, `encoding.value`, optional `showTotal` |
| `slope` | Before/after or ordered change by series | `encoding.x`, `encoding.y`, `encoding.series` |
| `dumbbell` | Gap between groups per category | `encoding.category`, `encoding.value`, `encoding.group` |
| `radar` | Several measures compared across series (spider chart) | `encoding.category`, `encoding.value`, optional `series`, `max`, `grid` |
| `gantt` | Tasks and milestones laid out along time | `encoding.task`, `encoding.start`, `encoding.end`, optional `group`, `progress` |
| `sunburst` | Multi-level part-to-whole as concentric rings | `levels`, `encoding.value` |
| `candlestick` | Open/high/low/close price action per period | `encoding.x`, `encoding.open`, `encoding.high`, `encoding.low`, `encoding.close`, optional `volume`, `movingAverages`, `style` |
| `bubbleMap` | Sized points at longitude/latitude over an optional basemap | `encoding.longitude`, `encoding.latitude`, optional `size`, `color`, `geo`, `projection` |
| `radialBar` | Progress rings, or a polar-area rose with `layout: 'polar'` | `encoding.category`, `encoding.value`, optional `max`, `layout` |
| `kpi` | Single-number tile — degrades to a plain card, or grows into a scorecard with delta, sparkline, and comparison rows | `value`, optional `label`, `delta`, `sparkline`, `comparisons` |
| `table` | Tabular detail with sorting, totals, and conditional formatting | `columns` |
| `matrix` | Pivot or cross-tab with aggregates | `rows`, `columns`, `values` |

Examples live in [`docs/examples`](./docs/examples). The field-by-field contract is in [`docs/spec-reference.md`](./docs/spec-reference.md), and the generated JSON Schema is in [`docs/chart-spec.schema.json`](./docs/chart-spec.schema.json).

### Analysis built into the chart

These options work on `line`, `area`, `bar`, and `scatter` charts where they make sense. Graphein computes them from the rows, so a spec never carries hand-derived numbers.

| To show | Set |
| --- | --- |
| A total, average, or count per group | `aggregate` on the measure: `y: { field: 'sales', aggregate: 'sum' }`. Works in nearly every chart type. |
| Values on the marks | `labels: true`, or `{ content, points, placement, totals }`. `{ points: 'last', content: 'series' }` names lines directly and drops the legend. |
| Shares of a total | `stack: 'normalize'` |
| A ranking | `sort: 'descending'` on a bar chart |
| A range between two columns | `encoding.y2` |
| Uncertainty | `encoding.yMin` and `encoding.yMax`: a shaded band on lines, error bars on bars |
| A trend | `trendline: true`, or `{ method, confidence, forecast }` with a linear, polynomial, exponential, logarithmic, power, LOESS, or moving-average fit |
| The highest and lowest points | `insights: true` |
| Targets, thresholds, and events | `annotations` |
| Small multiples | `facet: { field }`, with `yScale: 'independent'` to compare shapes across units |

```json
{
  "type": "line",
  "data": [{ "month": "2025-01", "sales": 120 }, { "month": "2025-02", "sales": 134 }, { "month": "2025-03", "sales": 129 }, { "month": "2025-04", "sales": 151 }],
  "encoding": { "x": { "field": "month", "type": "temporal" }, "y": { "field": "sales" } },
  "trendline": { "method": "linear", "confidence": true, "forecast": 2 },
  "labels": { "points": "extremes" }
}
```

## Exploring a live chart

- **Zoom and pan:** `zoom: true` lets the reader scroll or pinch into a line, area, scatter, or candlestick chart, drag to pan, and double-click to reset. Zooming in restores detail that downsampling merged. Charts that share a `zoom.param` move together.
- **Brush:** `params: [{ name: 'period', select: { type: 'interval' } }]` turns a drag into a range that other views can filter by or zoom to.
- **Keyboard:** a chart is one tab stop. Arrow keys walk its points and announce them, Enter selects, and `+`, `-`, and `0` zoom.
- **Streaming:** `chart.append(rows, { maxRows: 5000 })` adds points without re-sending the data.
- **Export:** `chart.toSVG()`, `await chart.toPNG({ scale: 2 })`, and `chart.toCSV()` capture what is on screen, and dashboards have `toSVG()` and `toPNG()` too. `renderToSVG(spec)` does the same with no DOM and no canvas, in any JavaScript runtime.

## Other languages

Set `locale: 'de-DE'` on a chart or a dashboard and leave the formats alone: `€,.2f` reads `1.234,50 €`, `%b %Y` reads `Jan. 2024`, and text sorts by that alphabet. The object form translates the few words charts add themselves:

```json
{ "locale": { "tag": "de-DE", "words": { "Total": "Gesamt", "No data": "Keine Daten" } } }
```

The language data comes from the browser or Node, so there is nothing to load. `@graphein/node` also finds an installed font for Chinese, Japanese, Korean, Arabic, Hindi, and emoji, and reports `missing-glyphs` when there is none.

## Shipping only the charts you use

`render` can draw every chart type, because a generated spec may ask for any of them. That is about 300 KB gzipped. An app that knows its types can name them, and a bundler leaves out the rest:

```ts
import { bar, createRender, line } from 'graphein/slim';

const render = createRender([bar, line]);   // about 135 KB gzipped
```

`createRenderDashboard([...])` does the same for pages, and `createChart(render)` from `@graphein/react/slim` makes the React component. A spec of another type draws a note and reports `chart-type-unavailable`.

## Dashboards and slicers

A `dashboard` spec composes views on a grid and shares a selection store across them. Views may use their own data or inherit dashboard data. With `interactions: 'auto'`, slicers, brushes, and clicks on marks, table rows, and matrix cells filter the other views, and the clicked view emphasizes its own pick.

The five slicer visual types are `dropdown`, `list`, `search`, `range`, and `dateRange`. Each reads a `field` and publishes a named `param`; consumers use `filter: [{ param }]` or `highlight: { param }`.

```ts
import { renderDashboard, validateSpec } from 'graphein';
import type { DashboardSpec } from 'graphein';

const dashboard: DashboardSpec = {
  type: 'dashboard',
  data: rows,
  views: [
    {
      id: 'region',
      title: 'Region',
      spec: { type: 'dropdown', field: 'region', multiple: true },
      w: 3,
      h: 2,
    },
    {
      id: 'sales',
      title: 'Sales',
      spec: {
        type: 'bar',
        encoding: { x: { field: 'region' }, y: { field: 'sales' } },
        filter: [{ param: 'region' }],
      },
      w: 9,
      h: 4,
    },
  ],
  interactions: 'auto',
};

validateSpec(dashboard);
const instance = renderDashboard('#app', dashboard);
instance.setSelection({ region: ['West'] });
```

Dashboard layout supports sectioned layouts, per-view titles and subtitles, card padding, backgrounds, responsive spans, and presets such as `auto`, `kpi-first`, and `sidebar`.

## Rendering and accessibility details

Graphein uses Canvas2D for data marks and gridlines, with an HTML/SVG overlay for text, legends, titles, tooltips, KPI cards, and accessibility attributes. Interaction state paints on a separate canvas so hover does not require a full redraw. When rendering settles, the root gets `data-graphein-ready="true"` and `window.__GRAPHEIN_READY` increments for automation.

Motion is built in and data-aware. Lines draw on with a glowing leading edge, bars rise and scatter points pop in as a staggered wave, and arcs sweep; reference lines, bands, and trendlines draw in after the data, with their labels last. When data changes (`update()`, a cross-filter, a highlight, or a legend toggle), marks travel from what is on screen to the new values instead of redrawing: bars grow and slide, stacks open and close around entering series, lines reshape vertex by vertex, points glide, box plots reshape, pie slices re-balance, and every other canvas chart's marks move and recolor while their labels count to the new numbers. Axes move with them — gridlines and tick labels glide to the new scale, new ticks slide in from where their value sat on the old one, and annotations and trendlines ride along. Dashboards update their views in place, so a data change never replays the entrance. Hover focuses the marks under the pointer while the rest recede, and the crosshair, markers, and tooltip glide between positions. Every final frame matches a static draw, and `prefers-reduced-motion` (or `animation: false`) turns motion off.

`@graphein/node` renders canvas-backed charts to PNG with `@napi-rs/canvas` and returns the same `RenderReport` shape as the browser API. It renders every chart type — line, area, bar, scatter, box, pie, heatmap, sankey, choropleth, combo, histogram, funnel, treemap, gauge, bullet, calendarHeatmap, waterfall, slope, dumbbell, radar, gantt, sunburst, candlestick, bubbleMap, radialBar, plus the formerly DOM-only `kpi`, `table`, `matrix`, slicers, and dashboards, which paint to a static canvas headlessly.

Sketch mode is part of the spec. Set `sketch: true` for default hand-drawn strokes, hachure fills, and font handling, or pass `SketchConfig` to tune roughness, bowing, fill style, stroke width, and seed.

## Performance

Rows are read into typed columns once, and drawing works on those columns, so a redraw costs milliseconds rather than a pass over your objects. Lines and areas draw the points that change a pixel. Dense scatter plots and heatmaps are drawn by the pixel, not by the mark.

Median times in Chromium on a laptop, for a 900 × 480 chart:

| Chart | First render | Redraw |
| --- | --- | --- |
| Line, 100,000 rows | 10 ms | 6 ms |
| Line, 1,000,000 rows | 84 ms | 43 ms |
| Stacked area, 100,000 rows in 5 series | 23 ms | 16 ms |
| Scatter, 100,000 rows | 28 ms | 24 ms |
| Histogram, 1,000,000 rows | 29 ms | 17 ms |
| Bar, 10,000 categories | 9 ms | 8 ms |

Measure your own machine with `npm run build && npm run bench`.

## Documentation

- [Agent Guide](./docs/agent-guide.md): workflow, chart selection, repair loop, dashboards, and recipes for generated specs.
- [Spec Reference](./docs/spec-reference.md): fields for every chart, table, matrix, slicer, dashboard, transform, annotation, and theme option.
- [JSON Schema](./docs/chart-spec.schema.json): generated schema for `ChartSpec` and `DashboardSpec`.
- [Examples](./docs/examples): runnable JSON specs.

## Packages

| Package | npm | Purpose |
| --- | --- | --- |
| [`graphein`](./packages/core) | [![Latest version of graphein](https://img.shields.io/npm/v/graphein?label=)](https://www.npmjs.com/package/graphein) | Framework-agnostic core engine, validators, renderers, transforms, tables, matrices, slicers, and dashboards. |
| [`@graphein/react`](./packages/react) | [![Latest version of @graphein/react](https://img.shields.io/npm/v/@graphein/react?label=)](https://www.npmjs.com/package/@graphein/react) | React wrapper with `<Chart spec={...} />` and `useChart(spec)`. |
| [`@graphein/node`](./packages/node) | [![Latest version of @graphein/node](https://img.shields.io/npm/v/@graphein/node?label=)](https://www.npmjs.com/package/@graphein/node) | Headless PNG rendering for canvas-backed charts. |
| [`graphein-mcp`](./packages/mcp) | [![Latest version of graphein-mcp](https://img.shields.io/npm/v/graphein-mcp?label=)](https://www.npmjs.com/package/graphein-mcp) | MCP server with `render_chart`, `critique_chart`, `validate_chart`, `repair_chart`, `recommend_chart`, `list_chart_types`, and `summarize_chart`. |
| [`apps/gallery`](./apps/gallery) | | The gallery site and screenshot harness. |
| [`tests/visual`](./tests/visual) | | Playwright visual regression tests. |

## Development

This repository uses npm workspaces.

```bash
npm install
npm run build
npm test
npm run typecheck
npm run lint
npm run gallery
npm run test:visual   # Playwright pixel diffs; see tests/visual/README.md
npm run bench         # browser timings; add -- --against <dist> to compare two builds
```

The core package is intended to remain dependency-free at runtime. After changing TypeScript spec types, run `npm run gen:schema` and commit the generated `docs/chart-spec.schema.json`. After changing docs that are bundled into the MCP package, run `npm run sync:resources --workspace graphein-mcp`. Regenerate the pictures above with `npm run picture --workspace @graphein/gallery`.

Visual fidelity is gated by a stress matrix (`packages/core/src/runtime/stress.test.ts`) that renders every chart type across hostile data, four container sizes, and both themes, then judges each render by its own `RenderReport`. Rendering must never throw, never collapse the plot, never raise an `error`, and always draw marks. Known gaps live in `stress.budget.ts`, currently empty, as a ratchet: a new `(chartType, diagnostic)` pair or a count above budget fails CI, and an unreached budget fails too so it gets lowered. After a genuine fix, run `npm run stress:budget --workspace graphein` and commit the smaller numbers.

## License

MIT
