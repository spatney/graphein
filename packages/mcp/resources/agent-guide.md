# Graphein Agent Guide

A practical playbook for **coding agents** that generate Graphein charts and dashboards.
Graphein is built for you: one chart = one JSON‑serializable [`ChartSpec`](./spec-reference.md),
no callbacks, sensible defaults, and good visuals at any size.

## The one rule

> Emit a single JSON object with a `type`, a `data` array of flat records, and
> (for cartesian charts) an `encoding` that names the columns.

```ts
import { render } from 'graphein';
render('#chart', {
  type: 'bar',
  data: [
    { quarter: 'Q1', revenue: 210 },
    { quarter: 'Q2', revenue: 245 },
    { quarter: 'Q3', revenue: 268 },
    { quarter: 'Q4', revenue: 290 },
  ],
  encoding: { x: { field: 'quarter' }, y: { field: 'revenue', format: '$,d' } },
  title: 'Quarterly revenue',
});
```

## Shape your data as a tidy table

Graphein expects **long/tidy** data: one row per observation, one column per variable.
The *same* table drives every chart — you just point different channels at columns.

✅ Tidy (preferred):

```json
[
  { "quarter": "Q1", "region": "West", "revenue": 210 },
  { "quarter": "Q1", "region": "East", "revenue": 180 }
]
```

🚫 Wide (don't pre‑pivot for charts — let `series` split it, or use a `matrix`):

```json
[{ "quarter": "Q1", "West": 210, "East": 180 }]
```

To compare groups, add a `series` channel (line/area/bar) instead of widening:
`"series": { "field": "region" }`.

## Reshape data in the spec with `transform`

The #1 way agents get a chart wrong is **mis‑shaping the data array** — charting
raw rows that needed aggregating, filtering, or pivoting first. Don't massage rows
in code. Add a `transform` pipeline to the spec and let Graphein reshape `data`
*before* it charts. It's plain JSON, it's validated, and a chart's encodings can
reference the columns a transform produces.

```json
{
  "type": "line",
  "data": [
    { "ts": "2024-01-03", "region": "West", "amount": 12 },
    { "ts": "2024-01-19", "region": "West", "amount": 18 },
    { "ts": "2024-02-08", "region": "East", "amount": 9 }
  ],
  "transform": [
    { "filter": { "field": "amount", "gt": 0 } },
    { "timeUnit": "month", "field": "ts", "as": "month" },
    { "aggregate": [ { "op": "sum", "field": "amount", "as": "amount" } ], "groupby": ["month", "region"] }
  ],
  "encoding": { "x": { "field": "month", "type": "temporal" }, "y": { "field": "amount" }, "series": { "field": "region" } }
}
```

Steps run top‑to‑bottom; each step has exactly one operator key:

| Need | Step |
| --- | --- |
| One mark per group (sum, mean, count…) | No step needed: `y: { "field": "sales", "aggregate": "sum" }` |
| One row per group, to sort, rank or calculate with | `{ "aggregate": [{ "op": "sum", "field": "x", "as": "x" }], "groupby": ["cat"] }` |
| Keep a subset of rows | `{ "filter": { "field": "year", "gte": 2020 } }` (compose with `and`/`or`/`not`) |
| Group a timestamp by period | `{ "timeUnit": "month", "field": "ts", "as": "month" }` |
| Bucket a number (distribution) | `{ "bin": "price", "as": ["lo", "hi"], "maxbins": 20 }` |
| Wide → long (so `series` can split it) | `{ "fold": ["West", "East"], "as": ["region", "amount"] }` |
| Derive a column (ratio, label, bucket) | `{ "calculate": "round(revenue / users, 2)", "as": "arpu" }` |
| Numbers or dates written as text (`"$1,200"`, `"12%"`, `"31/01/2024"`) | `{ "parse": { "price": "number", "day": "dayFirst" } }`, as the first step |

Rules of thumb: **never plot several rows on one spot** (put an `aggregate` on the measure,
or split them with `series`); reach for `fold` instead of pre‑pivoting;
filter in the spec so the same raw `data` can feed several views. A dashboard takes a
`transform` of its own for columns that several views share. Full field‑by‑field
reference: [spec-reference → Transforms](./spec-reference.md#transforms).

You rarely have to write a `parse` step yourself: when a column that should hold numbers or
dates holds readable text, or Unix seconds, `validateSpec` warns with a `fix`, and
`repairSpec(spec, { level: 'data' })` or `draft(spec, { repairLevel: 'data' })` applies it
together with a format that keeps the `$` or `%`.

### Current semantics agents should rely on

- Validation is total for JSON inputs: `validateSpec` / `validateDashboard` return errors
  instead of throwing, shape-check nested encodings/scales/ValueRefs, flag unknown nested
  properties with suggestions, and validate `calculate` length/depth/functions/arity,
  filter leaves, bin params, and KPI/gauge/bullet aggregates before rendering. Repair
  skips unsafe or unresolvable JSON Patch ops and rejects prototype paths.
- One data classifier is shared by render, validate, lint, repair, profile, recommend and
  insights. Numeric strings are numbers first (`"2019"` is quantitative), quantitative or
  temporal inference needs at least 80% usable sampled values, calendar dates are strict,
  and dot-path fields work in accessors and aggregate transforms.
- Bare temporal strings use local time; `YYYY`, `YYYY-MM`, and date-only range bounds use
  local calendar periods. A max bound like `"2024-01-31"` includes that whole day, and
  dateRange slicers step by local calendar days across DST.
- Selections compare temporal values by instant and publish raw row values. Heatmap and
  calendarHeatmap picks keep `Date` objects; histogram picks publish interval/range
  selections; multi-series cartesian dashboard picks publish `[x, series]` tuples.
- Chart instances are lifecycle-safe: after `destroy()` mutations are no-ops and
  `report()` returns the last report; `update()` re-runs transforms even after in-place
  data mutation; DPR changes redraw; selection redraws are coalesced and flushed by
  `report()` / `getSelection()`. `SelectionStore.batch(fn)` coalesces notifications.

## Picking a chart type

| Goal | Use | Key channels |
| --- | --- | --- |
| Trend over time | `line` (`area` to emphasize volume) | `x` temporal, `y`, optional `series` |
| Part‑to‑whole over time | `area` + `stack: true` (`'normalize'` for shares of 100%) | `x`, `y`, `series` |
| Compare categories | `bar` (+ `sort: 'descending'` to rank them) | `x` category, `y`, optional `series` |
| Composition of a total | `bar` + `stack` (`'normalize'` for shares of 100%), or `pie`/donut | bar: `series`; pie: `theta`, `color` |
| Ranges (low to high, start to end) | `bar` or `area` | `x`, `y`, `y2` |
| Values with uncertainty | `line`, `bar`, `scatter` | `x`, `y`, `yMin`, `yMax` |
| Correlation / distribution | `scatter` (+ `size` for a 3rd dim) | `x`, `y`, optional `size`, `series` |
| Distribution of one measure | `histogram` (auto-bins) | `x` quantitative (+ `bin`, `density?`) |
| Two measures / different units | `combo` (bar + line, dual-axis) | shared `x`; `layers[]` each with `mark` + `y` (+ `axis:'right'`) |
| Density across two categories | `heatmap` | `x`, `y`, `color` |
| Distribution / spread by group | `box` | `x` category, `y` observations, optional `series` |
| Shape of a distribution by group | `violin` | `x` category, `y` raw observations (20+ per group), optional `series` |
| Flow between nodes / stages | `sankey` | `source`, `target`, `value` |
| Connections, cycles included | `network` | `source`, `target` (+ `value?`, `group?`) |
| Conversion through stages | `funnel` | `stage`, `value` |
| Values across a geography | `choropleth` | `geo`, `key`, `color` |
| Hierarchical part‑to‑whole | `treemap` | `category`, `value` (+ `group?`, `color?`) |
| Single value vs. a scale | `gauge` | `value`, `max` (+ `target?`, `bands?`) |
| KPI vs. target (compact tile) | `bullet` | `value` (+ `target?`, `ranges?`) |
| Daily values over weeks/months | `calendarHeatmap` | `date`, `color` |
| Running total / bridge | `waterfall` | `stage`, `value` (signed deltas) |
| Before / after by series | `slope` | `x`, `y`, `series` |
| Gap between two groups | `dumbbell` | `category`, `value`, `group` |
| Profile across several measures | `radar` | `category` (spokes), `value`, optional `series` (+ `max?`) |
| Schedule / timeline of tasks | `gantt` | `task`, `start`, `end` (+ `group?`, `progress?`) |
| Nested part‑to‑whole in rings | `sunburst` | `value` (+ top‑level `levels`) |
| Price action (open/high/low/close) | `candlestick` | `x`, `open`, `high`, `low`, `close` (+ `volume?`) |
| Sized points by coordinates | `bubbleMap` | `longitude`, `latitude` (+ `size?`, `color?`, `geo?`) |
| Progress rings / polar area | `radialBar` | `category`, `value` (+ `max?`, `layout?`) |
| Single number / headline metric | `kpi` | `value` (+ `label`, `delta`, `sparkline`, `comparisons`) |
| Raw/detail records | `table` | `columns` (+ optional totals, groups, bars/icons/rules, sparklines, `frozenColumns`) |
| Aggregated cross‑tab | `matrix` | `rows`, `columns`, `values` (+ `showAs` percentages, `expandDepth`, `rowSort`) |
| Slice/filter a field | `dropdown` · `list` · `search` · `range` · `dateRange` | `field` (+ `param?`) |
| Cross‑filtered page | `dashboard` | `views`, `interactions` |

Rules of thumb: prefer `bar` over `pie` beyond ~6 slices; use `stack` for
part‑to‑whole and grouped bars for direct comparison; reserve `pie` for a small
number of shares. For long category names or ranked lists, set `orientation:'horizontal'`
on a `bar` to lay categories down the left and grow bars rightward (works with
`stack`/`group`, `insights`, and annotations). For a donut with several small slices,
set `labels` to a `PieLabels` object — `placement:'auto'` keeps tight labels readable
by moving them outside onto leader lines.

## Recipes

**Multi‑series line**

```jsonc
{
  "type": "line",
  "data": [/* { date, value, region } rows */],
  "encoding": {
    "x": { "field": "date", "type": "temporal" },
    "y": { "field": "value" },
    "series": { "field": "region" }
  },
  "curve": "monotone"
}
```

**Reference line + threshold zone** — call out a target or safe range with `annotations`
(works on `line`, `area`, `bar`, `scatter`, `box`):

```jsonc
{
  "type": "line",
  "data": [/* { month, latency } rows */],
  "encoding": {
    "x": { "field": "month", "type": "temporal" },
    "y": { "field": "latency" }
  },
  "annotations": [
    { "value": 200, "label": "SLA", "color": "#ef4444" },   // horizontal rule on y
    { "type": "zone", "from": 0, "to": 100, "label": "Healthy" }, // shaded band
    { "axis": "x", "value": "2024-06", "label": "Launch" }  // vertical rule on x
  ]
}
```

A bare `value` infers a `line`; `from`/`to` infers a `band` (`zone` is an alias). Default
`axis` is `y`. Full field list: [spec-reference → Annotations](./spec-reference.md#annotations-reference-lines-bands-zones-points).

**Let the chart label itself** — add `insights: true` to a `line`, `area`, or `bar` and
Graphein finds the peak and low and marks them with labeled dots — no need to compute or
hardcode where they are:

```jsonc
{
  "type": "line",
  "data": [/* { month, users } rows */],
  "encoding": { "x": { "field": "month", "type": "temporal" }, "y": { "field": "users" } },
  "insights": true                       // marks max ▲ + min ▼; use { "outliers": true } too
}
```

For prose, call `summarize(spec)` (also on `render(...).report().summary`) to get a
deterministic one-liner — _"Users rose 46% from 4,200 to 6,150 between 2024-01 and
2024-06, peaking at 6,400 in 2024-03."_ — that doubles as alt-text and the chart's
`aria-description`. See [spec-reference → Self-explaining charts](./spec-reference.md#self-explaining-charts-summaries--auto-insights).


**Print the values** — `labels: true` on a `bar`, `line`, `area` or `scatter`. Labels that
don't fit are left out and reported, so it is safe on any data. Name lines directly instead
of using a legend, or name points from a column:

```jsonc
{ "type": "bar", "sort": "descending", "labels": true, /* … */ }
{ "type": "bar", "stack": true, "labels": { "totals": true }, /* … */ }
{ "type": "line", "labels": { "points": "last", "content": "series" }, /* … */ }
{ "type": "scatter", "encoding": { "x": …, "y": …, "label": { "field": "country" } }, /* … */ }
```

**Show a range or an uncertainty** — `y2` is the other end of a range; `yMin`/`yMax` are
bounds around `y`, drawn as a band on lines and as error bars on bars and points:

```jsonc
{ "type": "bar", "encoding": { "x": { "field": "city" }, "y": { "field": "low" }, "y2": { "field": "high" } }, /* … */ }
{ "type": "line", "encoding": { "x": …, "y": { "field": "forecast" }, "yMin": { "field": "p10" }, "yMax": { "field": "p90" } }, /* … */ }
```

**Add a trendline or a forecast** — set `trendline: true` on a `scatter`, `line`, or
`area` and Graphein fits the regression for you — no hand-computed coefficients. With a
`color`/`series` channel it fits one curve per group, colored to match:

```jsonc
{
  "type": "line",
  "data": [/* { month, revenue } rows */],
  "encoding": { "x": { "field": "month", "type": "temporal" }, "y": { "field": "revenue" } },
  "trendline": { "forecast": 6, "confidence": true, "label": true }  // 6 months ahead, 95% band, R²
}
```

Other `method`s: `polynomial`, `exponential`, `logarithmic`, `power`, `loess` and
`movingAverage` (with `window`). Don't compute these yourself and add rows for them. Needs a
continuous/temporal x (it's a no-op warning on a categorical `bar`). See
[spec-reference → Trendlines](./spec-reference.md#trendlines-regression-overlays).

**Let readers explore a long series** — `zoom: true` on a `line`, `area`, `scatter` or `candlestick`. For
an overview with a detail view, brush in one and follow the selection in the other (both
bound to the same store or dashboard):

```jsonc
{ "type": "area", "params": [{ "name": "window", "select": { "type": "interval" } }], /* overview */ }
{ "type": "line", "zoom": { "param": "window", "fitY": true }, /* detail */ }
```


**Facet into small multiples** — set `facet: { field }` on a `line`, `area`, `bar`,
`scatter`, `box` or `violin` to split it into a trellis grid of panels, one per distinct value, all sharing
identical scales so they compare directly. A single field reference yields the whole grid:

```jsonc
{
  "type": "line",
  "data": [/* { region, month, sales } rows */],
  "encoding": { "x": { "field": "month" }, "y": { "field": "sales" } },
  "facet": { "field": "region", "columns": 2 }   // one panel per region, 2 across
}
```

Don't pre-split the data or build one chart per group — let Graphein share the y-domain,
x categories, colors, and (for multi-series) one legend across panels. To compare measures
with different units, `fold` them into rows, facet by the measure's name and set
`facet.yScale: "independent"`. See
[spec-reference → Faceting](./spec-reference.md#faceting-small-multiples).
At compact sizes, captions and marks are retained; default axes/auto legends may
be omitted with suppression warnings. Explicit columns and axes are not silently
changed—choose more space or adjust them intentionally.


**Combo / dual-axis (bar + line)** — two measures with different units over a shared x.
Each layer plots its own `y`; add `axis:"right"` for a secondary scale:

```jsonc
{
  "type": "combo",
  "data": [/* { month, revenue, conversion } rows */],
  "encoding": { "x": { "field": "month" } },     // shared category/time axis
  "layers": [
    { "mark": "bar",  "encoding": { "y": { "field": "revenue" } } },               // left axis
    { "mark": "line", "axis": "right", "points": true,
      "encoding": { "y": { "field": "conversion", "format": ".1%" } } }            // right axis
  ]
}
```

Bars force a categorical x; multiple `bar` layers group side-by-side. Reserve the `right`
axis for genuinely different units — a secondary axis can imply a correlation that isn't
there (the linter warns with `combo-dual-axis`).

**Histogram (distribution)** — pass raw observations; the chart bins them for you:

```jsonc
{
  "type": "histogram",
  "data": [/* { latency } rows — one per observation */],
  "encoding": { "x": { "field": "latency", "title": "Latency (ms)" } },
  "bin": { "maxbins": 20 },   // or { "step": 25 } for fixed-width bins
  "density": false             // true ⇒ probability density (area sums to 1)
}
```

Don't pre-bin or pre-count — feed one row per observation and let `bin` do the work.
`x` must be quantitative (the linter warns otherwise).

**Treemap (hierarchical part‑to‑whole)** — squarified nested tiles sized by a measure:

```jsonc
{
  "type": "treemap",
  "data": [/* { group, category, revenue } rows */],
  "encoding": {
    "group": { "field": "group" },        // optional — one level of parent tiles
    "category": { "field": "category" },   // leaf label/identity
    "value": { "field": "revenue", "format": "$,.0f" }  // tile area (summed per leaf)
  }
}
```

**Gauge (value vs. a scale)** — a literal or aggregated value, with bands + target:

```jsonc
{
  "type": "gauge",
  "data": [/* rows with an `uptime` column */],
  "value": { "field": "uptime", "aggregate": "mean" },
  "min": 0, "max": 100, "target": 99, "format": ",.1f",
  "bands": [{ "to": 90, "color": "#ef4444" }, { "to": 98, "color": "#f59e0b" }, { "to": 100, "color": "#10b981" }]
}
```

**Bullet (KPI vs. target)** — a compact dashboard tile; value/target are literals or fields:

```jsonc
{
  "type": "bullet",
  "label": "Revenue",
  "value": 820000,                       // or { "field": "...", "aggregate": "sum" }
  "target": 900000,
  "ranges": [600000, 800000, 1000000],   // qualitative poor/ok/good bands
  "format": "$,.0f"
}
```

**Calendar heatmap (daily values)** — one cell per day; pass tidy `{ date, value }` rows:

```jsonc
{
  "type": "calendarHeatmap",
  "data": [/* { date, commits } — one row per day */],
  "scheme": "teal",
  "encoding": {
    "date": { "field": "date", "type": "temporal" },
    "color": { "field": "commits", "type": "quantitative", "title": "Commits" }
  }
}
```

**Waterfall (running total / bridge)** — floating bars walk a running total; each `value` is a **signed** delta:

```jsonc
{
  "type": "waterfall",
  "data": [/* { stage, delta } rows in order; deltas signed */],
  "showTotal": true,                       // append a bar summing every step
  "totalLabel": "Closing",
  "encoding": {
    "stage": { "field": "stage", "title": "Stage" },
    "value": { "field": "delta", "title": "USD (000s)", "format": "$,.0f" }
  }
}
```

**Slope (before / after)** — one line per `series` across two `x` positions, direct end labels:

```jsonc
{
  "type": "slope",
  "data": [/* { year, brand, share } — one row per series per x */],
  "encoding": {
    "x": { "field": "year" },
    "y": { "field": "share", "title": "Share %" },
    "series": { "field": "brand" }
  },
  "colorByChange": true,                   // green when rising, red when falling
  "format": ",.0f"
}
```

**Dumbbell (gap between two groups)** — a horizontal dot pair per `category`, joined by a connector:

```jsonc
{
  "type": "dumbbell",
  "data": [/* { country, year, life } — one row per group per category */],
  "encoding": {
    "category": { "field": "country" },
    "value": { "field": "life", "title": "Years" },
    "group": { "field": "year" }
  },
  "sort": "gap",                           // order rows by dot spread
  "labels": true,
  "format": ",.0f"
}
```

**KPI — scorecard (delta + sparkline + comparison rows)**

The `kpi` is the only single-number visual. With just a `value` (+ `label`) it degrades to
a clean centered **card**; add any of `delta`, `sparkline`, or `comparisons` and it becomes
a full scorecard (label + value + ▲/▼ delta, an inline trend with min/max/last markers, and
a divider over comparison rows).

```jsonc
{
  "type": "kpi",
  "label": "Total Costs AC",
  "value": { "field": "cost", "aggregate": "sum" },
  "format": ",.0f",
  "sparkline": { "field": "cost", "markers": true }, // min→red, max→green, last→ring
  "comparisons": [                                   // each row: sign drives ▲/▼ + color
    { "label": "BU",  "delta": -0.02, "amount": -268 }, // ▼ -2% : -268  (red)
    { "label": "PY",  "delta":  0.02, "amount":  295 }, // ▲ 2%  : 295   (green)
    { "label": "MoM", "delta":  0.01, "amount":   96 }  // ▲ 1%  : 96    (green)
  ],
  "data": [/* rows with a `cost` column */]
}
```

A minimal card is just `{ "type": "kpi", "value": { "field": "revenue", "aggregate": "last" }, "label": "Revenue", "unit": "B" }`.


**Table with conditional formatting**

```jsonc
{
  "type": "table",
  "data": [/* order rows */],
  "columns": [
    { "field": "order", "title": "Order" },
    { "field": "date", "title": "Date", "format": "%b %e, %Y" },
    { "field": "sales", "title": "Sales", "format": ",.0f", "prefix": "$", "align": "right",
      "group": "Revenue", "conditionalFormat": { "type": "bar", "showValue": true } },
    { "field": "margin", "title": "Margin", "format": ".1%", "align": "right",
      "group": "Revenue", "conditionalFormat": { "type": "icon", "set": "trafficLights" } },
    { "field": "weekly", "title": "Trend", "sparkline": { "type": "area" } }
  ],
  "totals": { "label": "Total" },
  "frozenColumns": 1,
  "sort": { "field": "sales", "order": "desc" }
}
```

`weekly` holds an array of numbers per row (`[12, 14, 13, 17]`). Percent-formatted
columns such as `margin` stay blank in the totals row unless you set `total: "mean"`.

**Pivot/matrix with subtotals**

```jsonc
{
  "type": "matrix",
  "data": [/* { region, segment, category, sales } rows */],
  "rows": ["region", "segment"],
  "columns": ["category"],
  "values": [{ "field": "sales", "op": "sum", "format": "$,.0f", "conditionalFormat": { "type": "bar" } },
             { "field": "sales", "op": "sum", "label": "% total", "showAs": "percentOfTotal" }],
  "subtotals": true,
  "grandTotals": true,
  "expandDepth": 1,
  "rowSort": { "by": "value", "order": "desc" }
}
```

Each region gets its own row carrying its subtotal; `expandDepth: 1` opens regions
to segments, and readers can expand or collapse any group.

**Box plot from raw observations**

```jsonc
{
  "type": "box",
  "data": [/* many { group, value } rows — one per observation */],
  "encoding": {
    "x": { "field": "group" },
    "y": { "field": "value", "title": "Latency (ms)" }
  },
  "whisker": "tukey"          // 1.5×IQR whiskers + outliers (default)
}
```

**Sankey from link rows**

```jsonc
{
  "type": "sankey",
  "data": [
    { "source": "Coal", "target": "Electricity", "value": 120 },
    { "source": "Electricity", "target": "Residential", "value": 170 }
    /* …one row per link; nodes are derived automatically */
  ],
  "encoding": {
    "source": { "field": "source" },
    "target": { "field": "target" },
    "value": { "field": "value", "title": "TWh" }
  }
}
```

**Choropleth (data + GeoJSON)**

```jsonc
{
  "type": "choropleth",
  "geo": { "type": "FeatureCollection", "features": [/* Polygon/MultiPolygon */] },
  "data": [/* { state, value } rows */],
  "encoding": {
    "key": { "field": "state" },         // joins to a feature
    "color": { "field": "value", "title": "Index" }
  },
  "featureId": "name",                    // read feature.properties.name
  "scheme": "teal"
}
```

Copy‑paste starting points for **every** type live in [`docs/examples/`](./examples).

## Interactivity (selection, highlight, filter)

Visuals can react to one another. The unit of interactivity is a **selection** — a
named, JSON‑serializable value a visual *publishes* (clicking a mark, brushing, or
changing a slicer) that others *consume* as either a **highlight** (emphasize the
matches, dim the rest) or a **filter** (subset the rows). Selections are plain data, so
specs still round‑trip through `JSON.stringify`. Three optional fields on any spec:

```jsonc
{
  // publish: clicking a bar writes a "point" selection to the param `pick`
  "params": [{ "name": "pick", "select": { "type": "point", "fields": ["region"] } }],
  // consume (emphasize): dim rows that don't match another visual's param
  "highlight": { "param": "pick" },
  // consume (subset): keep only rows matching every clause (param or literal)
  "filter": [{ "param": "region" }, { "field": "sales", "range": [100, 500] }]
}
```

- `params[].select.type` is `point` (a click on a mark; clicks add up unless
  `toggle: false`, and `on: 'hover'` follows the pointer instead) or `interval` (a drag
  across a chart with an x‑axis; name the y field in `fields` to drag along y).
- `highlight` references a param by name; pass an array to union several sources.
- `filter` clauses are a `{ param }` (cross‑filter) or a literal predicate:
  `{ field, equals }`, `{ field, oneOf }`, `{ field, range:[min,max] }`,
  `{ field, contains }`. An empty/absent selection matches everything (`empty:'all'`).
- Set `legend:{ "interactive": true }` on multi-series cartesian charts to let swatch
  clicks publish the **visible** series as a set selection (shift/alt-click isolates).

**Slicers** are first‑class visuals that publish a selection from a control:

| Slicer | Emits | Notable fields |
| --- | --- | --- |
| `dropdown` | set (or single) | `multiple`, `placeholder` |
| `list` | set (checkboxes) | `selectAll`, `searchThreshold` |
| `search` | text (contains) | `placeholder`, `debounce` |
| `range` | numeric range | `min`, `max`, `step`, `format` |
| `dateRange` | temporal range | `presets`, `format` |

Each reads one `field` and writes to `param` (default = the field name), so a slicer
auto‑connects to any visual that filters/highlights on that param name. Options and
bounds derive from the *unfiltered* data, so a slicer never hides its own choices.

```jsonc
{ "type": "dropdown", "field": "region", "multiple": true, "title": "Region" }
```

## Building dashboards

A `dashboard` spec composes charts and slicers into one cross‑interacting page — a
single JSON object, validated by `validateSpec`, rendered with `renderDashboard`.

```ts
import { renderDashboard, validateSpec } from 'graphein';

const dash = {
  type: 'dashboard',
  data: rows,                       // shared dataset; views inherit it
  layout: {
    cols: 12,
    density: 'comfortable',
    sections: [
      { title: 'Overview', views: ['region', 'total'] },
      { title: 'Sales detail', views: ['byRegion', 'trend'] },
    ],
  },
  views: [
    { id: 'region', title: 'Region filter', spec: { type: 'dropdown', field: 'region', multiple: true }, w: 3, h: 2 },
    { id: 'total', title: 'Total sales', accent: '#14b8a6',
      spec: { type: 'kpi', value: { field: 'sales', aggregate: 'sum' } }, w: 3, h: 2 },
    { id: 'byRegion', spec: { type: 'bar', stack: true,
        encoding: { x: { field: 'region' }, y: { field: 'sales', aggregate: 'sum' }, series: { field: 'product' } } }, w: 9, h: 3 },
    { id: 'trend',  spec: { type: 'line',
        encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'sales', aggregate: 'sum' }, series: { field: 'region' } } }, w: 9, h: 3 },
  ],
  interactions: 'auto',
};

validateSpec(dash);
const d = renderDashboard('#app', dash);
// d.getSelection(name?) · d.setSelection(name, value) · d.clearSelection(name?)
// d.on('selectionchange', (name, value) => …) · d.update(next) · d.resize() · d.destroy()
```

**Auto‑wiring** (`interactions:'auto'`, the default) follows Power BI semantics:

- **Slicers filter the whole page** — every non‑slicer view whose **data contains the
  field** is subset by the slicer (a KPI total, a table, a chart). Give the dashboard the raw
  rows and let each view `aggregate` them: selections narrow the rows *first*, so every
  total follows. A view with its own pre‑aggregated `data` only responds to the columns it
  carries; a filter on a missing column is **ignored for that view** (it is *not* blanked).
- **Clicks cross‑filter** — clicking a mark, a table row or a matrix cell subsets rows in
  every other view, while the clicked view dims its own unpicked marks instead of hiding them.
  A view is never filtered by a param it publishes. Views with nothing to click (`kpi`,
  `gauge`, `bullet`) only listen. Set `interact:'target'` on a view that should not drive the
  page, or `'source'` on one that should not react.
- **Brushes cross‑filter too** — give a chart `params: [{ name: 'period', select: { type:
  'interval' } }]` and dragging across it filters the other views to that range. A chart with
  `zoom: { param: 'period' }` zooms to it instead: an overview + detail pair.
- **Slicers follow each other only on request**: `cascade: true` on a slicer offers just the
  values the other slicers leave. `filterBar: true` on the dashboard lists what is selected as
  removable chips.

What a click selects depends on the chart: its category and series for a bar, the row's key
column for a table (`selectBy` picks another). `select.fields` overrides it, and may name
columns the chart doesn't encode. Opt out with `interactions:'none'`, or replace auto‑wiring
with explicit links:

```jsonc
"interactions": [
  { "source": "region", "target": "*", "as": "filter" },
  { "source": "byRegion", "target": ["trend"], "as": "highlight", "fields": ["region"] }
]
```

Layout is a responsive 12‑column grid; give a view `x`/`y`/`w`/`h` to place it, or omit
them to auto‑flow. Use `layout.sections` to create stacked BI bands (unlisted views land
in an implicit trailing section), `layout.preset:'kpi-first'|'sidebar'` for good default
placement, and page chrome like `maxWidth`, `density`, and `padding`. Each view can add
dashboard card chrome (`title`, `subtitle`, `accent`, `background`, `frame:false`,
`padding:'none'`) and per-view `responsive:[{maxWidth,w,h,hidden}]` spans. The grid still
reflows at `layout.breakpoints`, and compact slicers gather into a **navigator strip**
unless `layout.navigators:'inline'`. Theme cascades to every view.

> **Prefer the `dashboard` spec** for cross‑interaction. You can still hand‑place
> independent `render()` calls in your own grid for a static dashboard — share one
> `theme`, give each container a size (charts track resizes via `ResizeObserver`), and
> pass a shared `store` (`createSelectionStore()`) to `render(el, spec, { store })` if
> you want them to cross‑interact manually.

## Formatting & dates

- Numbers: use a [format hint](./spec-reference.md#format-mini-language) like `$,.0f`,
  `.1%`, `,d`, `.1s`. Without one, quantities get thousands separators; years and columns
  named like an id do not, and tables leave those out of their totals.
  Defaults retain tiny nonzero values and scientific exponent zeros. Numeric
  strings honor an explicit numeric format, but unformatted strings and
  leading-zero identifiers remain unchanged.
- Dates: JSON has no `Date`, so pass **ISO strings** (`"2024-01-15"`) or epoch ms.
  Mark the field `"type": "temporal"` for time axes. A `%` format (e.g. `%b %Y`)
  renders date strings in tables/labels. A temporal field also reads `Q1 2024`, `2024-W05`,
  `Jan 2024`, `Jan-24`, `5 Jan 2024`, `31.01.2024` and US `1/31/2024`; use a
  `parse` step for `31/01/2024` and Unix seconds.
- Another language: set `"locale": "de-DE"` on the chart or the whole dashboard and keep
  the formats as they are: `€,.2f` then reads `1.234,50 €` and `%b %Y` reads `Jan. 2024`.
  Write titles and labels in that language yourself, and translate the few words charts
  add with [`locale.words`](./spec-reference.md#languages-locale), e.g.
  `{ "tag": "de-DE", "words": { "Total": "Gesamt" } }`.
## Theming

```jsonc
"theme": "dark"
// or derive an accent from a brand color:
"theme": { "base": "light", "color": { "accent": "#7c3aed" } }
```

The default look is **flat and modern** (solid fills, minimal shadows). The built‑in
palette is accessible on both light and dark backgrounds.
`ThemeInput` supports typed nested partial token overrides (such as `color.accent`
or `font.family`); shared compact chrome adjusts spacing rather than shrinking fonts.
Use top-level `"palette": "colorblind"` for Okabe–Ito categorical colors, or
`"bright"`, `"muted"`, or a custom string array when a chart needs different series colors.
When a color means something, name it: `"palette": { "Won": "green", "Lost": "#dc2626" }` holds
whatever the order of the rows, and values you leave out take theme colors.

## Hand-drawn ("sketch") mode

Add `"sketch": true` to **any** spec to render it as a rough.js‑style hand‑drawn
sketch — wobbly outlines, hachure fills, and a handwriting font. It works for every
chart type and composes with everything else (themes, legends, animation, dashboards).

```jsonc
{ "type": "bar", "data": [/* … */], "encoding": { "x": { "field": "q" }, "y": { "field": "v" } }, "sketch": true }
```

Pass an object to tune it: `fillStyle` (`hachure` | `solid` | `cross-hatch`),
`roughness`, `bowing`, `hachureGap`/`hachureAngle`, `strokeWidth`, `font`, and an
optional `seed`. Reach for it for a casual, low‑fidelity, "napkin sketch" feel
(brainstorms, draft dashboards, playful reports); keep it off for precise/formal
charts. The output is deterministic, so the same spec always looks identical.

## Debug mode

Add `"debug": true` to **any** spec to replace the chart with an interactive **debug
view** — a diagnostic layout that visualizes the spec and its data instead of drawing
the chart. It composes a **live preview** of the real chart with the resolved **spec**
(collapsible JSON), a **data** sample (with inferred column types + row count), the
**validation** errors/warnings, the **render report** diagnostics, and the NL
**summary**. The original `type` is preserved, so clearing the flag restores the chart.

```jsonc
{ "type": "bar", "data": [/* … */], "encoding": { "x": { "field": "q" }, "y": { "field": "v" } }, "debug": true }
```

Pass an object to narrow it: `sections` (`preview`|`spec`|`data`|`validation`|`report`|
`summary`) and `rows` (data-sample cap). Reach for it when a chart doesn't look right and
you want to see exactly what the spec resolved to. It's a browser/DOM view; headless PNG
export gets a plain-text fallback, and `chart.report()` still reflects the real chart.

## Validation & gotchas

- **`encoding` is required** for `line`/`area`/`bar`/`scatter`/`box` (`x`+`y`), `pie`
  (`theta`+`color`), `heatmap` (`x`+`y`+`color`), `sankey` (`source`+`target`+`value`),
  and `choropleth` (`key`+`color`, plus a `geo` FeatureCollection). `kpi`/`table`/`matrix`
  use their own field lists instead of `encoding`. `sunburst` needs a top‑level `levels`
  array (innermost ring first) plus `encoding.value`; `bubbleMap` takes degrees in
  `longitude`/`latitude` (never names — nothing is geocoded) with an optional `geo` basemap
  and `projection` (`'albers'` for the United States); `gantt` annotations use `axis: 'x'`
  for dates and `axis: 'y'` for task lanes.
- **Field names must exist** in every `data` row (dotted paths like `a.b` read nested
  values).
- **Don't pre‑pivot** for charts — pass tidy rows and split with `series`. Use `matrix`
  when you actually want an aggregated cross‑tab.
- **Aggregation:** charts draw one mark per row until a channel sets `aggregate`; rows that
  agree on the other channels then combine. Pie, funnel, treemap, sunburst and radialBar sum
  repeated keys by default. Histogram, box and violin need the raw rows. KPI/gauge/bullet
  ValueRefs and `matrix.values[].op` aggregate too.
- **Tables/matrices:** conditional-format icons are Unicode glyphs (no icon fonts).
  Matrix `showAs` percentages compute denominators from leaf cells even when
  subtotals/grand totals are not shown. Numbers are never truncated: columns size to
  their content, browser tables scroll, and static exports drop trailing columns
  with a "…N more columns" cue. Don't pre-shorten values or pre-pivot for a matrix.
- Everything is plain JSON: no functions, no DOM nodes, no `Date` objects inside a spec.
- **Read the `warnings`.** Beyond structural `errors`, `validateSpec` runs a **dataviz
  linter** (also `lintSpec(spec)`) that flags best‑practice issues — too many pie
  slices, a date field typed `nominal`, a truncated bar baseline, a log axis over
  non‑positive data, too many series, a high‑cardinality axis. Each finding has a
  stable `rule` id and a `severity`; they never block rendering but usually point at a
  better chart.
- **Let the spec repair itself.** When a mistake has an unambiguous fix (a typo'd
  chart `type` or aggregate `op`, a temporal field typed `nominal`), the
  `ValidationError` carries a `fix` (JSON Patch ops) and/or a `suggestion`
  (`{ kind, candidates }` "did you mean"). Call `repairSpec(spec)` to apply every
  safe fix and re-validate in one shot — it returns `{ spec, applied, remaining }`,
  where `remaining` is empty once the spec is valid. Prefer this over regenerating
  from scratch; only the truly ambiguous problems are left for you to resolve.

## Verify the render (the critique loop)

Validation catches structural and best-practice problems **before** drawing. After
drawing, ask the chart whether it actually came out right — without needing to look
at it:

```ts
const chart = render('#chart', spec);
const report = chart.report();
if (!report.ok) {
  for (const d of report.diagnostics) {
    // d.code, d.severity, d.message — e.g. 'axis-label-overlap', 'legend-overflow',
    // 'low-contrast-mark', 'marks-clipped', 'degenerate-axis'
  }
}
```

`report()` retains counts (`markCount`, `seriesCount`, `colorCount`) plus
`diagnostics` — clipped axis labels, a truncated legend, near-invisible colors, a
flat/degenerate axis, marks falling outside the plot. It also carries `summary`, the
deterministic NL one-liner from `summarize(spec)` — handy as alt-text or a caption when
writing a report. It's computed from the resolved model (no pixels read), so it works the
same in the browser and headless. The full loop is **generate → `validateSpec` →
`repairSpec` → render → `report()`**: if the report isn't `ok`, adjust the spec (widen the
chart, move the legend, reduce categories) and re-render. See [Render
report](./spec-reference.md#render-report) for every diagnostic code.

`markCount` is the legacy bound-row count, **not proof that marks were painted**.
Inspect `report.evidence`: logical marks drawn/visible, source-row representation,
geometry failures, suppressed identifying labels, and per-area `coverage`.
Partial/absent coverage and a positive row count cannot establish readability.
Browser rows kept behind scrolling/windowing appear as `data.deferredRows`, not
discarded observations, and so do rows that a static table counts in its last line. Complete mark counts do not imply exact source-row
accounting for derived/composite visuals; literal values need not consume rows.
Dashboards expose the same aggregate report in the browser and headless, with
`views` retaining each child report and `viewId` / JSON Pointer paths identifying
affected views. A diagnostic's `action` distinguishes presentation defaults from
semantic or review-required decisions.

**Text diagnostics work for every chart type.** Each renderer draws its text through
one shared helper, which records what was actually painted and where. That ledger
gives three checks that apply to a pie's callouts and a sankey's node names exactly as
they do to tick labels:

| code | severity | meaning |
| --- | --- | --- |
| `text-clipped` | `info`, or `warning` past 50% | a label was ellipsized to fit its space |
| `label-collision` | `warning` | two labels' boxes overlap |
| `text-occluded` | `warning` | a label extends past the canvas edge |

Mild `text-clipped` is healthy — it's how the layout stays intact when a label is long.
Treat it as a signal to widen the chart or shorten the values, not as a failure.

### One call instead of five: `draft()`

`draft()` runs the whole loop and returns everything at once. It needs no DOM: pass
`target` for a headless 2D context, `container` for the browser, or neither to stop
after validate/repair/summarize.

```ts
import { draft } from 'graphein';

const { spec, valid, errors, warnings, repairs, report, summary } = draft(input, {
  container: '#chart',
  repairLevel: 'data',   // 'safe' (default) → validator fixes only
});
```

At `repairLevel: 'data'` repair also uses the spec's own `data` to correct a typo'd
`field`, scaffold a missing `encoding`, or infer a missing `type` — but only when the
match is unambiguous. Every inferred change comes back in `repairs` with a rationale
(`field "regoin" → "region" (nearest column)`), so you can audit what was assumed. If
errors remain after repair, `draft()` does not render — it returns them instead.

#### Specs from other libraries

Pass a Vega-Lite, Chart.js, Plotly, ECharts or Highcharts spec as it is, and it is
translated first:

```ts
const { spec, repairs } = draft(vegaLiteSpec);
// repairs[0].rationale → 'Translated from Vega-Lite. Not carried over: encoding.tooltip.'
```

Continue from the returned `spec`, not the original. `translateSpec(input)` does only this
step and returns `{ from, spec, dropped }`, or `null` when there is nothing to translate.
Rows behind a URL are not loaded: `data` stays empty for you to fill. `validateSpec` on its
own reports such a spec as one error at path `''`.

#### Opt-in presentation improvement

The default is still **one render**. `quality` is a runtime option, not part of the
JSON spec:

```ts
const result = draft(input, {
  container: '#chart',
  repair: false,         // optional: leave authoring repairs to the caller
  quality: true,         // at most THREE total whole-visual render attempts
});
if (!result.valid) console.log(result.errors);
console.log(result.spec, result.report); // selected effective spec and matching final frame
console.log(result.quality?.stopReason, result.quality?.applied, result.quality?.rejected);
// result.instance?.destroy();          // chart
// result.dashboardInstance?.destroy(); // dashboard
```

Eligible actions only fill absent presentation defaults, currently legend position,
x-label angle, and a default palette when the diagnostic permits it. They cannot
change explicit values, hide labels, remove a domain, rewrite data, choose aggregation,
alter encodings, filter rows, invent missing observations, or turn the long tail into
“Other.” Custom theme palettes and explicit `legend:false` / axis-label settings are
protected. `repairLevel:'data'` is a separate, explicit authoring choice, not something
presentation quality silently enables.

The controller batches actions into one candidate and validates it before drawing.
Browser quality passes draw completed frames, without entrance/tween intermediates;
the spec's animation settings and later instance updates remain unchanged.
The returned report is an invocation snapshot. Later resize/font-ready redraws use
the selected/current spec; call `instance.report()` or `dashboardInstance.report()`
again afterward. For a font-stable external browser capture, make requested fonts
ready before invoking the loop (for example, `await document.fonts.ready` for
declared web fonts).
It rejects new/increased diagnostics, lost represented marks/labels, weakened
coverage, or a smaller plot area. No measurable improvement also triggers rollback.
The plot-area guard is intentionally conservative: a useful rotation or legend move
that needs more label space can remain a caller decision rather than an automatic fix.
Because a supplied target is mutable, one pass is reserved for restoration:
initial → candidate → restore if necessary, **never three passes per diagnostic or
dashboard child**. `quality:{maxPasses:1}` or `{maxPasses:2}` therefore evaluates only
the initial render; neither budget can afford a candidate plus possible rollback.

The returned `quality` records actual `renderPasses`, `selectedPass`, per-pass
`iterations` (patches/report/failure), retained `applied` actions, `rejected` actions
with reasons, and `stopReason`. Unresolved warnings remain in the final report;
`'satisfied'` means no reported findings, not a guarantee of pixel-perfect output.
No target yields `evaluated:false`, zero passes, and `'no-target'`; invalid input
yields `'invalid-spec'`. If no final frame can be returned, `rendered` is false and
`renderError` explains the failure.

### Don't know the shape? Ask.

```ts
listChartTypes();      // chart/slicer types + purpose + requiredChannels + a runnable example
starterSpec('funnel'); // a minimal *valid* spec for one type, ready to fill in
recommendChart(rows);  // from data alone: ranked types with rationales
recommendDashboard(rows); // a whole page: { spec, findings }, or null when nothing can be charted
```

Send the table as you have it; `parseTable(text).rows` reads one that came as CSV, TSV, a
Markdown table or JSON text. When its numbers are text (`"$1,200"`) or its measures are
spread over columns (`2022`, `2023`, `2024`, or `revenue` and `costs`), the recommended spec
carries the `transform` that reads and unfolds them, and its `data` is your table unchanged.

`recommendDashboard(rows, { title, theme, table })` composes filters for the categories and
dates, a figure per measure, the main one over time and by category, how two measures relate,
and a table of the rows. Its `findings` say which measures it adds up and which it averages.
Confirm those, then edit the spec like any other: the views have ids such as `trend`,
`by-region` and `total-revenue`. Revenue, sales or an amount leads the page when there is
one, and a column that numbers the rows (`order_id`) names it: "Orders overview".

For evidence and unresolved choices, use the additive detailed result:

```ts
import { profileData, recommendChart } from 'graphein';

const profile = profileData(rows, {
  encoding: {
    keys: ['region', 'month'],
    values: [{ field: 'sales', type: 'quantitative' }],
    complete: true, // observed-key combinations only; does not assume a time cadence
  },
});
const proposed = recommendChart(rows, {
  detailed: true,
  intent: 'comparison',
  targetSize: { width: 640, height: 400 },
});
console.log(profile.columns, profile.encoding, proposed.status, proposed.findings);
// proposed.recommendations contains the same ranked-candidate array.
```

`profileData` reads heterogeneous rows, including nested fields, without changing
them. It reports presence/missing/invalid counts, numeric/date coercion evidence,
cardinality/ranges, type ambiguity, and optional duplicate/sparse encoded positions.
Counts are exact by default; `{sampleSize:n}` opts into deterministic sampling and
`sampling` discloses which rows the statistics cover. Type inference retains its
bounded inspection separately in each column's `inference` metadata.

The default `recommendChart(rows)` still returns an array. `{detailed:true}` adds
dataset-level `profile`, `findings`, and `status:'ready'|'needs-decision'|'no-candidate'`.
Candidates carry their own `status`, `findings`, `evidence`, and `alternatives`.
`needs-decision` is not a failed validation: it means a valid candidate still needs
the caller to resolve meaning, aggregation, ambiguity, or prerequisites.
`targetSize` supplies layout guidance, never automatic filtering/grouping.
Each `listChartTypes()` entry's `capabilities` describes field roles, requirements,
cardinality, supported features, and aggregation semantics.
Dashboards compose those chart/slicer families; they are not standalone entries
in this catalog.

### Running the loop server-side (no browser)

The whole critique loop runs in Node with [`@graphein/node`](https://www.npmjs.com/package/@graphein/node)
— no browser, no JSDOM. It renders a spec to a PNG **and** returns the same report,
so an agent can generate, validate, render, and critique a chart entirely on the
server (CI, report emails, PDF assets):

```ts
import { renderChart } from '@graphein/node';
const { png, report } = renderChart(spec, { width: 900, height: 480, dpr: 2 });
if (!report.ok) {
  // adjust the spec from report.diagnostics and re-render — same codes as the browser
}
await fs.writeFile('chart.png', png);
```

It supports the entire catalog (line, area, bar, scatter, box, pie, heatmap, sankey,
choropleth, combo, histogram, funnel, treemap, gauge, bullet, calendarHeatmap, waterfall,
slope, dumbbell, radar, gantt, sunburst, candlestick, bubbleMap, radialBar) **plus** the
formerly DOM-only kpi, table, matrix, slicers and dashboard — they paint a static canvas
snapshot, so every type validates and rasterizes server-side. Core's dependency-free
`renderToContext(target, spec)` paints onto any 2D context if you bring your own canvas
(`OffscreenCanvas`, `node-canvas`, …). Use the typed
`renderDashboardToContext(target, dashboardSpec)` for direct dashboard composition;
`draft` and the Node adapter dispatch chart/dashboard targets automatically.

Pass `{ quality:true }` to `renderChart` for the **same** bounded controller. Its
`spec`, `report`, and `png` describe the selected final frame; encoding happens only
once, after selection. Opt-in failures throw `NodeRenderError`, whose `result`
contains the core errors/history, rather than returning a mismatched PNG. Node does
not enable structural/data repair. Explicit font-registration failures remain
non-fatal, but appear in `fontRegistrations` and as `font-fallback` warnings. Characters
no installed font has (Japanese on a bare Linux server, say) appear as `missing-glyphs`:
install Noto Sans CJK or pass a font with `fonts`.
Opt-in Node results also include validation `warnings` (with data evidence and
`requiresDecision`) separately from the render report. For example, top-level
`palette:[]` is rejected without a replacement, while empty `theme.color.palette`
remains renderable via the existing sanitizer fallback and emits the unresolved
`empty-theme-palette` warning.

### Running the loop as an MCP tool

If you're an agent talking to an MCP client, you don't need to import anything — the
[`graphein-mcp`](https://www.npmjs.com/package/graphein-mcp) server exposes this whole
loop as tools and **serves the schema and these guides as resources**, so the API is
delivered to you at runtime. Point the client at it:

```jsonc
{ "mcpServers": { "graphein": { "command": "npx", "args": ["-y", "graphein-mcp"] } } }
```

Then:

- **`render_chart`** — validate → repair → render → returns the **PNG image** plus the
  vision-free critique (report diagnostics, lint warnings, repairs applied). One call.
- **`critique_chart`** — the same policy, without an image block. Both tools default
  to one render; opt in with `quality:true` for the bounded presentation loop and
  read `effectiveSpec`, `quality`, and the final `report` in text or
  `structuredContent`. Opted-in results also include `authoring.profile` and
  `authoring.capabilities`; dashboards scope own-data profiles to `authoring.views`
  and mark shared-data inheritance. These profiles describe supplied input rows
  before transforms, filters, or selection effects; the render evidence describes
  the actual effective data, so their counts/findings may legitimately differ.
  `repairLevel:'data'` is a separate authoring choice.
- **`recommend_chart`** / **`list_chart_types`** — ranked candidates with data
  evidence, or family capabilities and starters, before committing to an encoding.
  `recommend_chart` returns `profile`, `findings`, and `status` alongside its
  existing `recommendations`, and accepts optional `targetSize:{width,height}`.
- **`recommend_dashboard`** — a whole cross-filtering page from rows, CSV text or a file.
- **`validate_chart`** / **`repair_chart`** — structural errors with JSON-Patch fixes, or
  the auto-corrected spec.
- **`summarize_chart`** — the deterministic NL one-liner.
- Resources **`graphein://agent-guide`**, **`graphein://schema`**,
  **`graphein://spec-reference`** — read these instead of guessing the API.

Same loop, same diagnostic codes — just delivered over MCP instead of an import.

### Data decisions are not presentation repairs

- **Missing/non-finite values:** retain usable observations and inspect omitted-row
  diagnostics. Missing does not mean zero; filling gaps or removing observations
  requires an explicit data decision.
  For `waterfall`, a missing/non-finite delta or cumulative overflow stops subsequent
  cumulative bars and the generated total because the running level is unknown.
  Input rows/stage slots stay intact, including repeated labels; no zero is invented.
  Log-unrepresentable coordinates break line runs instead of being bridged across.
  Isolated drawable area observations are represented by point markers.
- **Repeated encoded keys:** charts draw one mark per row unless told otherwise. Decide
  whether to combine them (`aggregate` on the measure), split them with `series`, or choose
  a different representation. The quality loop never decides this for you.
- **Ambiguous dates, numeric identifiers, or measures:** use the profile evidence and
  choose the intended field roles instead of relying on a confident-looking guess.
  Presentation quality never changes field types, formats, scale kinds, or units.
- **Sparse grids/pairs and missing geometry:** supply the missing prerequisites or
  choose another chart; do not invent combinations, zero values, regions, or joins.
- **Dense data / narrow layouts:** try a larger host, deliberate faceting, scrolling
  tabular detail, or an explicit filter with its limitation disclosed. Quality may
  relocate an unspecified legend or rotate unspecified x labels, not silently apply
  top-N filtering, “Other” grouping, smaller text, or fewer identifying labels.

## Lifecycle

```ts
const chart = render('#chart', spec);
chart.update(nextSpec);   // new data/config, same container
chart.resize();           // re-measure after a layout change
chart.destroy();          // remove on teardown (SPA route change, etc.)
```

### Inspect & edit from the DOM

Every `render`/`renderDashboard` root carries its effective config — the spec **minus its
`data`** — as JSON in a `data-graphein-spec` attribute, plus a `data-graphein-type` marker.
A browser tool can find Graphein visuals with
`document.querySelectorAll('[data-graphein-spec]')` and read what they are without a JS handle.
It's **two-way**: editing the attribute re-renders the chart, merging your edited config with
the chart's existing in-memory data. Malformed JSON or specs that fail `validateSpec` are
ignored, so a partial edit can't break a live chart. Opt out per chart (or dashboard) with
`inspect: false` — `render(el, spec, { inspect: false })`, `renderDashboard(el, spec, { inspect: false })`,
or the `inspect` prop on `<Chart>` / `<Dashboard>`.

See the full field‑by‑field [Spec Reference](./spec-reference.md) and the
machine‑readable [JSON Schema](./chart-spec.schema.json).
