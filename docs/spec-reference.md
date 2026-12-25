# Graphein Spec Reference

Every Graphein chart is described by a single **`ChartSpec`** — a plain, JSON‑serializable
object. There are no functions, classes, or callbacks in a spec, so specs round‑trip
through `JSON.stringify` and are safe for a coding agent to emit, store, and replay.

```ts
import { render } from 'graphein';

const instance = render('#chart', {
  type: 'line',
  data: [{ month: '2024-01', users: 4200 }, { month: '2024-02', users: 4650 }],
  encoding: {
    x: { field: 'month', type: 'temporal' },
    y: { field: 'users', type: 'quantitative' },
  },
});
```

- **`type`** is the discriminator. One of 35 chart and slicer types:
  `line`, `area`, `bar`, `scatter`, `combo`, `histogram`, `pie`, `heatmap`, `funnel`,
  `kpi`, `treemap`, `gauge`, `bullet`, `calendarHeatmap`, `waterfall`, `slope`,
  `dumbbell`, `table`, `matrix`, `box`, `violin`, `sankey`, `network`, `choropleth`, `radar`,
  `gantt`, `sunburst`, `candlestick`, `bubbleMap`, `radialBar`, `dropdown`, `search`,
  `list`, `range`, `dateRange`.
- **`data`** is a tidy/row‑oriented array of records (`Array<Record<string, unknown>>`).
  The same long‑format table feeds every chart; you select fields via `encoding`
  (cartesian charts) or via explicit field lists (`table`, `matrix`).

Runnable JSON for every chart type lives in [`docs/examples/`](./examples).

---

## Table of contents

- [Common fields (`BaseSpec`)](#common-fields-basespec)
- [Encoding & `FieldDef`](#encoding--fielddef)
- [Scales](#scales)
- [Transforms](#transforms)
- [Annotations (reference lines, bands, zones, points)](#annotations-reference-lines-bands-zones-points)
- [Self-explaining charts (summaries & auto-insights)](#self-explaining-charts-summaries--auto-insights)
- [Trendlines (regression overlays)](#trendlines-regression-overlays)
- [Data labels](#data-labels)
- [Faceting (small multiples)](#faceting-small-multiples)
- [Chart types](#chart-types)
  - [line](#line) · [area](#area) · [bar](#bar) · [scatter](#scatter) · [combo](#combo) · [histogram](#histogram) · [pie](#pie)
  - [heatmap](#heatmap) · [kpi](#kpi) · [table](#table) · [matrix](#matrix)
  - [box](#box) · [violin](#violin) · [funnel](#funnel) · [sankey](#sankey) · [network](#network) · [choropleth](#choropleth)
  - [treemap](#treemap) · [gauge](#gauge) · [bullet](#bullet) · [calendarHeatmap](#calendarheatmap)
  - [waterfall](#waterfall) · [slope](#slope) · [dumbbell](#dumbbell)
  - [radar](#radar) · [gantt](#gantt) · [sunburst](#sunburst) · [candlestick](#candlestick) · [bubbleMap](#bubblemap) · [radialBar](#radialbar)
- [Slicers](#slicers)
  - [dropdown](#dropdown) · [search](#search) · [list](#list) · [range](#range) · [dateRange](#daterange)
- [Interactivity (selection · highlight · filter)](#interactivity-selection--highlight--filter)
  - [Brushing and hovering](#brushing-and-hovering) · [Zooming and panning](#zooming-and-panning)
- [Dashboards](#dashboards)
- [Conditional formatting](#conditional-formatting)
- [Themes](#themes)
- [Sketch (hand-drawn) mode](#sketchconfig)
- [Debug mode](#debugconfig)
- [Format mini‑language](#format-mini-language)
- [Languages (`locale`)](#languages-locale)
- [Enumerations](#enumerations)
- [Runtime API](#runtime-api)
  - [Live data](#live-data) · [Exporting](#exporting) · [Validation & linting](#validation--linting) · [Self-repairing specs](#self-repairing-specs) · [Render report](#render-report) · [Performance](#performance) · [Animation](#animation)
- [Accessibility](#accessibility)

---

## Common fields (`BaseSpec`)

Shared by **all** chart types.

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `data` | `Datum[]` | — | Row‑oriented records. Required for data-backed charts/tables; optional for literal-value `kpi`, `gauge`, and `bullet` specs. |
| `transform` | `Transform[]` | — | Declarative pipeline that reshapes `data` **before** charting: group, filter, compute, sort, rank, pivot, join and more. See [Transforms](#transforms). |
| `theme` | `'light' \| 'dark' \| ThemeOverride` | `'light'` | Theme name or a partial override (see [Themes](#themes)). |
| `locale` | `string \| { tag?, words? }` | English | Language of numbers, dates and month names: `'de-DE'`, `'fr'`, `'ja-JP'`. `words` translates what charts write themselves (see [Languages](#languages-locale)). |
| `palette` | `'graphein' \| 'colorblind' \| 'bright' \| 'muted' \| string[] \| Record<string, string>` | theme palette | Categorical palette name, a list of colors, or a color per value of the field that splits the chart: `{ "Won": "green", "Lost": "#dc2626" }`. Values a map leaves out take theme colors. A palette of 8 or more colors continues with generated hues, so every series keeps its own color; a shorter list repeats. |
| `dimensions` | `{ width?, height?, autoResize? }` | responsive | Omit `width`/`height` to fill the container and track resizes. |
| `title` | `string \| TitleConfig` | — | `string`, or `{ text, subtitle?, align? }`. |
| `description` | `string` | auto | Accessible alt text. Used verbatim as the chart's `aria-label`; auto‑synthesized from type/title/data when omitted (see [Accessibility](#accessibility)). |
| `legend` | `LegendConfig \| boolean` | auto | `false` hides it; `{ show?, position?, title?, interactive?, param? }`. `title` says what the entries are. `interactive:true` lets legend swatch clicks publish visible series as `{ kind:'set', field:<series field>, values:[...] }` (shift/alt-click isolates); `param` defaults to the series field. `position`: `top \| right \| bottom \| left`. |
| `tooltip` | `TooltipConfig \| boolean` | `true` | `false` (or `{ show: false }`) disables hover tooltips. `{ focus: false }` keeps the tooltip but stops hover from receding the marks that aren't under the pointer (see [Hover & focus](#hover--focus)). |
| `axes` | `{ x?: AxisConfig, y?: AxisConfig }` | auto | Per‑axis overrides (cartesian charts). |
| `animation` | `AnimationConfig \| boolean` | on | Brief entrance on first render. `false` disables; `{ enabled?, duration?, easing? }`. Honors `prefers-reduced-motion` (see [Animation](#animation)). |
| `padding` | `Partial<Insets>` | auto | Extra `{ top, right, bottom, left }` px around the plot. |
| `background` | `string` | theme bg | CSS color override for the chart surface. |
| `sketch` | `boolean \| SketchConfig` | `false` | Render with the hand‑drawn ("sketch") look — wobbly outlines, hachure fills, and a handwriting font (see [`SketchConfig`](#sketchconfig)). |
| `debug` | `boolean \| DebugConfig` | `false` | Replace the chart with a **debug view** — live preview + resolved spec + data sample + validation + report + summary (see [`DebugConfig`](#debugconfig)). |
| `params` | `SelectionParam[]` | — | Named selections this visual **publishes** (click/brush/slicer). See [Interactivity](#interactivity-selection--highlight--filter). |
| `highlight` | `HighlightConfig \| HighlightConfig[]` | — | Emphasize rows matching a param; dim the rest. An array unions sources. Tables and matrices tint the matches. |
| `filter` | `FilterClause[]` | — | Subset rows to those matching **every** clause (a `{ param }` or a literal predicate). Params narrow the rows before `transform`; literals apply after it. |

### `TitleConfig`

```jsonc
{ "text": "Monthly active users", "subtitle": "Trailing 6 months", "align": "left" }
```

### `AxisConfig`

| Field | Type | Notes |
| --- | --- | --- |
| `show` | `boolean` | Hide the whole axis with `false`. |
| `title` | `string` | Axis title (overrides the field title). |
| `grid` | `boolean` | Toggle gridlines for this axis. |
| `ticks` | `number` | Approximate tick count (a hint, not exact). |
| `tickValues` | `number[]` | Explicit tick positions. |
| `format` | `string` | [Format hint](#format-mini-language) for tick labels. Defaults to the channel's `format`, without its decimals where every tick is a whole number (`'$,.2f'` reads `'$2,000'` on an axis of thousands). |
| `labels` | `boolean` | Show/hide tick labels. |
| `labelAngle` | `number` | X‑axis only. Tick‑label rotation in degrees (`0`/`45`/`90`). Omit for **auto**: dense categorical labels rotate to 45° so all stay visible instead of being thinned. |

`axes.y2` takes the same fields for the right‑hand axis of a [`combo`](#combo). Its gridlines
are off unless `grid: true`.

### `SketchConfig`

Turns on the alternate **hand‑drawn renderer** — a from‑scratch, rough.js‑style
engine baked into `graphein` (no extra dependency). Marks get wobbly multi‑pass
outlines and hachure fills; text switches to a bundled handwriting font (Patrick
Hand, SIL OFL). Works for **every** chart type, including the DOM charts
(`kpi`/`table`/`matrix`, which get the font plus subtle hand‑drawn chrome).

Set `sketch: true` for all defaults, or pass an object to tune the look:

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `roughness` | `number` | `1` | Jitter amount. `0` ≈ clean; higher is wilder. |
| `bowing` | `number` | `1` | How much straight strokes bow/curve. |
| `fillStyle` | `'hachure' \| 'solid' \| 'cross-hatch'` | `'hachure'` | Shape fill style. |
| `hachureGap` | `number` | auto | Px between hachure lines (scales with stroke when omitted). |
| `hachureAngle` | `number` | `-41` | Hachure line angle, in degrees. |
| `strokeWidth` | `number` | `1` | Outline width multiplier. |
| `seed` | `number` | derived | Explicit PRNG seed. Omit for a stable seed derived from the spec (renders identically every time). |
| `font` | `boolean` | `true` | Apply the handwriting font. Set `false` to keep the theme font. |

```jsonc
// All defaults
{ "type": "bar", "data": [/* … */], "sketch": true }

// Tuned: bolder cross-hatch fill
{ "type": "pie", "data": [/* … */], "sketch": { "fillStyle": "cross-hatch", "roughness": 1.6 } }
```

Rendering is **deterministic**: a given spec always produces the same drawing, so
sketch charts are safe to snapshot/screenshot‑test. Turning sketch off restores the
default crisp rendering path exactly (zero cost when unused — the font and engine are
code‑split and only loaded on the sketch path).

### `DebugConfig`

Set **`debug: true`** on *any* spec to swap the chart for an interactive **debug
view** — a diagnostic panel layout that visualizes the spec and its data instead of
drawing the chart. The original `type` is preserved, so removing the flag restores
the chart exactly. Useful for inspecting *why* a chart renders the way it does.

The view shows, side by side:

- **Live preview** — the real chart, rendered from the same spec with debug off.
- **Summary** — the deterministic natural‑language one‑liner ([`summarize`](#render-report)).
- **Validation** — every `error`/`warning` from [`validateSpec`](#validation--linting).
- **Render report** — [`RenderReport`](#render-report) diagnostics (mark count, clipped
  labels, low‑contrast colors, …) for the previewed chart.
- **Spec** — the resolved spec as syntax‑highlighted, collapsible JSON (the `data`
  array is summarized to a row count; see the Data panel for the rows).
- **Data** — a scrollable table of the rows with inferred per‑column types and the
  total row/column count.

Pass an object to narrow it:

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `sections` | `('preview' \| 'spec' \| 'data' \| 'validation' \| 'report' \| 'summary')[]` | all | Which panels to show, in order. |
| `rows` | `number` | `50` | Max data rows listed in the Data panel (the true total is always shown). |

```jsonc
// Everything
{ "type": "bar", "data": [/* … */], "encoding": { /* … */ }, "debug": true }

// Just the resolved spec + a 10-row data sample
{ "type": "line", "data": [/* … */], "encoding": { /* … */ }, "debug": { "sections": ["spec", "data"], "rows": 10 } }
```

The debug view is a **browser/DOM** experience (rich HTML panels). Headless PNG export
(`@graphein/node`) instead paints a plain‑text fallback (type + validation summary +
spec JSON). `chart.report()` on a debug chart returns the *underlying* chart's report,
so programmatic diagnostics keep working.

---

## Encoding & `FieldDef`

Cartesian charts (`line`, `area`, `bar`, `scatter`) and `pie`/`heatmap` map data
columns onto visual **channels** through `encoding`.

```jsonc
"encoding": {
  "x":      { "field": "month", "type": "temporal" },
  "y":      { "field": "users", "type": "quantitative", "format": ",d" },
  "series": { "field": "region" }
}
```

### Channels (`Encoding`)

| Channel | Used by | Purpose |
| --- | --- | --- |
| `x` | line, area, bar, scatter, heatmap | Horizontal position. |
| `y` | line, area, bar, scatter, heatmap | Vertical position. |
| `y2` | bar, area | The other end of a range: a bar floats between `y` and `y2`, an area fills between them. |
| `yMin`, `yMax` | line, area, bar, scatter | Uncertainty around `y`: a shaded band on lines and areas, error bars on bars and points. |
| `color` | scatter, bar, heatmap, pie, maps, treemap | Names split the data into colored groups; numbers shade the marks along a ramp with a gradient legend. Set `type` to choose (`'nominal'` for numeric codes such as cluster ids). |
| `size` | scatter | Bubble radius. |
| `series` | line, area, bar, box | Splits data into multiple series (multi‑line, grouped/stacked bars, stacked areas, grouped boxes). |
| `theta` | pie | Angular measure (the slice value). |
| `source` | sankey, network | Link source node (one row per link). |
| `target` | sankey, network | Link target node. |
| `value` | sankey, network | Flow magnitude (ribbon/node thickness), or link weight (line width). |
| `key` | choropleth | Joins a data row to a map feature. |
| `label` | line, area, bar, scatter, bubbleMap | A column that names each mark. Printed beside it (see [Data labels](#data-labels)) and shown as the tooltip title of a point. |

### `FieldDef`

| Field | Type | Notes |
| --- | --- | --- |
| `field` | `string` | **Required.** Column name. Dotted paths (`a.b`) read nested values. |
| `type` | `FieldType` | `quantitative \| temporal \| ordinal \| nominal`. Inferred from the data when omitted. |
| `aggregate` | `AggOp` | Combine rows into one mark for each combination of the channels without an `aggregate`. See [Aggregating on a channel](#aggregating-on-a-channel). |
| `title` | `string` | Axis/legend title override. |
| `format` | `string` | [Format hint](#format-mini-language) for labels/tooltips. |
| `scale` | `ScaleConfig` | Per‑channel scale overrides (see below). |

> **Temporal fields:** JSON has no `Date` type, so pass dates as ISO‑ish strings
> (`"2024-01-15"`, `"2024-01"`) or epoch milliseconds. Graphein parses them for time
> axes, and `%` date formats coerce date strings for display in tables.
> Numeric evidence wins inference first, so a year-like string such as `"2019"`
> is quantitative unless you set `type:'temporal'`. Temporal strings without
> `Z`/offset parse in local time; `YYYY` is local Jan 1. Date-only range bounds
> cover whole local periods, so `max:"2024-01-31"` includes all of Jan 31.
> Strict calendar validation rejects impossible dates such as `"2024-02-30"`.
> A *number* in a temporal field is epoch milliseconds, so the year `2024` typed
> `temporal` lands in January 1970. Type year numbers `quantitative` or pass `"2024"`.

---

## Scales

`FieldDef.scale` tunes how a channel maps data → pixels/color.

| Field | Type | Applies to | Notes |
| --- | --- | --- | --- |
| `type` | `'linear' \| 'log' \| 'sqrt' \| 'pow' \| 'symlog' \| 'time' \| 'band' \| 'point'` | x/y | Override the inferred scale type. |
| `domain` | `[number, number] \| string[]` | x/y/color | Explicit domain: `[min, max]` for a continuous channel, or a list of category names (any length) that sets their order and leaves out the rest. A descending pair such as `[100, 0]` draws the axis reversed. |
| `nice` | `boolean` | continuous | Round the domain to nice tick values. On by default for numbers; opt in for `log` and time. |
| `zero` | `boolean` | continuous | Force the domain to include 0. |
| `clamp` | `boolean` | continuous | Clamp out‑of‑domain values into range. |
| `padding` | `number` (0..1) | band/point | Inter‑category padding. |
| `base` | `number` | `log` | Log base (default 10). |
| `exponent` | `number` | `pow` | Power applied to the values (default 1; `sqrt` is 0.5). |
| `constant` | `number` | `symlog` | Where the scale turns from linear to logarithmic (default 1). Raise it to keep more of the range around zero linear. |
| `reverse` | `boolean` | any | Reverse the output range. |

Choosing a type: `log` for positive values over several orders of magnitude,
`symlog` for the same with zeros or negative values, `sqrt` to soften large values
such as populations. On a log axis bars start a little below the smallest value, so
the smallest bar stays visible. Tick values never fall outside an explicit domain,
and are never closer together than `format` can show (`d` gives whole numbers).

The same scales are available in code:
`continuousScale({ type, domain, range, base?, exponent?, constant?, clamp?, reverse? })`.

---

## Transforms

`transform` is an ordered pipeline that reshapes the `data` array **inside the
spec**, before the chart model is built. It exists to kill the most common agent
mistake — *mis‑shaping the data array before charting*. Instead of pre‑aggregating
or pivoting rows in code, point a chart at raw rows and let a validatable transform
do the shaping. Encodings may reference columns the pipeline produces.

```json
{
  "type": "bar",
  "data": [ { "region": "West", "sales": 10 }, { "region": "West", "sales": 5 }, { "region": "East", "sales": 8 } ],
  "transform": [
    { "filter": { "field": "sales", "gt": 0 } },
    { "aggregate": [ { "op": "sum", "field": "sales", "as": "sales" } ], "groupby": ["region"] }
  ],
  "encoding": { "x": { "field": "region" }, "y": { "field": "sales" } }
}
```

Steps run in array order. Each step carries **exactly one** operator key. The
pipeline is pure (it never mutates `data`) and is also exported standalone as
`applyTransforms(transforms, data)`. Every `field` accepts a dotted path (`metrics.sales`).
Selections narrow the source rows **before** it runs, so a cross‑filtered chart
re‑aggregates what is left (its groups keep their unfiltered order). A selection on a
column only the pipeline produces, and every literal `filter` clause, applies to its
output instead.

| Operator | Shape | Notes |
| --- | --- | --- |
| `aggregate` | `{ aggregate: AggregateOp[], groupby?: string[] }` | Group rows and summarize. Omit `groupby` to collapse to one row. |
| `filter` | `{ filter: FilterPredicate }` | Keep rows matching a JSON predicate. |
| `calculate` | `{ calculate: string, as: string }` | Derive a column from a safe expression (see [`calculate`](#calculate-expressions)). |
| `timeUnit` | `{ timeUnit: TimeUnit, field: string, as: string, utc? }` | Reduce a timestamp to a calendar period, or to a repeating unit such as the weekday. |
| `bin` | `{ bin: string, as: string \| [string,string], maxbins?, step?, extent?, nice? }` | Bucket a numeric field. `as` as a `[start,end]` pair captures both edges (drives the histogram). |
| `sort` | `{ sort: { field, order? } \| [...] }` | Order the rows, and with them the categories on an axis. |
| `limit` | `{ limit: number, groupby? }` | Keep the first rows, overall or per group. |
| `top` | `{ top: number, field, by?, op?, other?, groupby? }` | Largest categories, with the rest rolled into "Other". |
| `window` | `{ window: WindowOp[], groupby?, sort? }` | Running totals, moving averages, ranks, changes, shares. |
| `fold` | `{ fold: string[], as?: [string,string] }` | Wide → long: gather columns into key/value rows (`as` defaults to `['key','value']`). |
| `pivot` | `{ pivot: string, value: string, groupby: string[], op? }` | Long → wide: one column per value of `pivot`. |
| `lookup` | `{ lookup: string, from: { data, key, fields }, as? }` | Copy columns from a second table by key. |
| `impute` | `{ impute: string, key: string, groupby?, method?, value? }` | Fill missing combinations and values. |
| `density` | `{ density: string, groupby?, bandwidth?, extent?, steps?, as? }` | Smooth distribution curve (kernel density). |
| `parse` | `{ parse: { [column]: ParseKind } }` | Read text as numbers or dates, in place. |

### `AggregateOp`

| Field | Type | Notes |
| --- | --- | --- |
| `op` | `AggOp` | `sum`, `mean`/`avg`, `median`, `mode`, `min`, `max`, `range`, `count`, `countDistinct`, `first`, `last`, `stdev`, `variance`, `p10`, `p25`, `p75`, `p90`, `p95`, `p99`. |
| `field` | `string` | Source column. Omit only for `count`. |
| `as` | `string` | Output column. |

Missing values are skipped. `first`, `last`, `min`, `max` and `mode` return the value
itself, so they also work on text and dates. `stdev` and `variance` are sample
statistics (n − 1) and need two values; percentiles interpolate linearly.

### `FilterPredicate`

A leaf predicate tests one `field`; `and` / `or` / `not` compose them. Two numbers
(or numeric strings) compare as numbers, anything else as dates, so temporal bounds
work as ISO strings. A date-only bound names its whole period: `lte: "2024-03"` keeps
all of March, `gt: "2024-03"` starts in April, and `range: ["2024-01", "2024-03"]` is
the full first quarter. Against dates, a bare `2024` is that year. `equals`, `ne` and
`oneOf` match a `Date` and the equivalent string. Either end of `range` may be `null`.

- Leaf on a `field`: one of `equals`, `ne`, `oneOf`, `range: [lo,hi]`, `contains`,
  `gt`, `gte`, `lt`, `lte`, or `valid: boolean` (drops null/NaN when `true`).
- Composite: `{ and: [...] }`, `{ or: [...] }`, `{ not: {...} }`.

```json
{ "filter": { "and": [
  { "field": "year", "gte": 2020 },
  { "field": "region", "oneOf": ["West", "East"] }
] } }
```

### `TimeUnit`

`year · quarter · month · week · day · hour · minute · second` truncate to the start
of the period (a `Date`), so rows aggregate by period without manual date math:

```json
{ "timeUnit": "month", "field": "date", "as": "month" }
```

Repeating units compare periods with each other: `weekday` ("Mon"), `monthName`
("Jan"), `quarterName` ("Q1"), `dayOfMonth` (1–31) and `hourOfDay` (0–23). They also
put the rows in calendar order, so an axis reads Mon … Sun rather than A–Z:

```json
[ { "timeUnit": "weekday", "field": "date", "as": "day" },
  { "aggregate": [ { "op": "mean", "field": "visits", "as": "visits" } ], "groupby": ["day"] } ]
```

Timestamps are read in the viewer's time zone. `utc: true` reads them in UTC, so the
buckets are the same everywhere; strings without a zone are unaffected.

### `sort`, `limit` and `top`

```json
[ { "sort": { "field": "sales", "order": "descending" } }, { "limit": 10 } ]
```

`order` is `ascending` (default) or `descending`. Numbers and dates sort by value,
month and weekday names in calendar order, other text naturally ("Item 2" before
"Item 10"). Missing values go last either way; ties keep their order.

`limit` cuts rows. To keep a chart readable without losing the total, use `top`:

```json
{ "top": 5, "field": "country", "by": "sales" }
```

It aggregates `by` with `op` (default `sum`; without `by` it counts rows into
`count`), keeps the largest categories and combines the others into one `Other` row,
which comes last. `other: "Rest"` renames that row and `other: false` drops it. With
`groupby`, categories are ranked over all groups and reported in each.

### `window`

Adds columns computed along the rows of each `groupby` group in `sort` order. Rows are
neither removed nor reordered, and later operations can use earlier results.

```json
{ "window": [ { "op": "movingAverage", "field": "visits", "frame": 7, "as": "avg7" } ],
  "groupby": ["site"], "sort": { "field": "date" } }
```

| `op` | Result |
| --- | --- |
| `cumsum` | Running total. |
| `movingAverage` | Mean over `frame`: that many trailing rows, or `[before, after]`. Shorter at the edges. |
| `rank`, `denseRank` | 1 for the largest `field` (without one, the first by `sort`). Ties share a rank; `denseRank` leaves no gaps. |
| `rowNumber` | Position, starting at 1. |
| `lag`, `lead` | Value `offset` rows before / after (default 1). |
| `delta`, `pctChange` | Change since `offset` rows before; `pctChange` is a fraction (0.1 is +10%). |
| `share` | Fraction of the group total. |

### `pivot`, `lookup` and `impute`

- **`pivot`** is the inverse of `fold`: `{ "pivot": "year", "value": "sales", "groupby": ["region"] }`
  gives one row per region with a column per year, `null` where nothing matched.
- **`lookup`** joins a second table: `{ "lookup": "code", "from": { "data": [...], "key": "id", "fields": ["name"] } }`
  copies `name` from the first row whose `id` equals `code`. Unmatched rows stay, with `null`.
- **`impute`** gives every `groupby` group a row for each `key` value in the data and
  fills `impute` where it is missing: with `value`, or by `method` `previous`, `linear`
  (interpolated) or `mean`. Use it so a stacked area or a line has no accidental gaps.

### `density`

`{ "density": "ms", "groupby": ["team"] }` replaces the rows with points of a smooth
curve per group, in columns `value` and `density` (rename with `as`). Draw them with an
`area` or `line`. Each curve has area 1. `bandwidth` controls the smoothness.

### `parse`

`{ "parse": { "price": "number", "day": "dayFirst" } }` replaces the text in each column with
what it says. Put it first: selections then compare numbers and dates, not text.

| Kind | Reads |
| --- | --- |
| `number` | `$1,200` · `12%` (0.12) · `1.2M` · `(45)` (−45) · `45 kg` · `1'200.50` |
| `decimalComma` | The same with a decimal comma: `1.234,50 €` · `1 234,5` |
| `date` | Any date a temporal field reads, Unix seconds or milliseconds, `20240131`, spreadsheet day numbers |
| `dayFirst` | `31/01/2024` · `31-01-24` |

`N/A`, `-` and similar become `null`. Text that does not read that way stays as it is and is
reported, as is a value in another unit than the rest of its column (`2 GB` among `MB`). Codes
such as `007` are not numbers.

### `calculate` expressions

`{ "calculate": "<expr>", "as": "col" }` derives a column by evaluating `<expr>`
for each row. Bare identifiers reference columns; use `datum['my field']` for
names with spaces. The expression is parsed to an AST and evaluated with **no
`eval`/`Function`** and no access to globals — it is pure and deterministic.

```json
{ "calculate": "round(revenue / users, 2)", "as": "arpu" }
```

Supported:

- **Operators:** `+ - * / %`, comparisons `< <= > >= == != === !==`, logical
  `&& || !`, ternary `cond ? a : b`. `+` concatenates if either side is a string,
  else adds numerically; comparisons coerce to numbers when both sides are numeric.
- **Literals:** numbers, `'single'`/`"double"` quoted strings, `true`, `false`, `null`.
- **Member access:** `datum.field` and `datum['field']` (prototype keys are blocked).
- **Functions:** `abs round floor ceil trunc sign sqrt exp log log10 log2 pow min
  max number isFinite isNaN str lower upper trim length substring replace contains
  startsWith endsWith concat coalesce if year quarter month day weekday hours minutes
  dateDiff dateAdd format`. No `now()`/`random()` — transforms stay deterministic.
- **Dates:** `dateDiff(from, to, unit?)` measures `to − from` in `unit`s (default
  `'day'`), fractional up to weeks and in whole elapsed months, quarters or years.
  `dateAdd(date, n, unit)` clamps to the end of the month (Jan 31 + 1 month is Feb 29).
  `weekday` is 1 for Monday to 7 for Sunday. `format(value, '%b %Y')` takes any
  [format hint](#format-mini-language). A date joined to text reads `2024-05-03`.
- **Limits:** expressions may be at most 10,000 characters and 100 nested levels.
  Unknown functions and wrong arity are validation errors, not render-time throws.

### Aggregating on a channel

Charts draw one mark per row unless a channel says how to combine them:

```jsonc
"encoding": {
  "x": { "field": "region" },
  "y": { "field": "sales", "aggregate": "sum" },     // one bar per region
  "series": { "field": "channel" }                   // … and channel
}
```

Rows that agree on every channel without an `aggregate`, and on the facet, become one
mark. This happens last, after `transform` and filters, so a dashboard slicer on a column
the chart doesn't show still narrows what is counted. Several channels can aggregate, each
in its own way: `yMin` and `yMax` with `p10` and `p90` draw a band around a median, and
`open`/`high`/`low`/`close` with `first`/`max`/`min`/`last` build candles from trades. An
untitled axis is named after the operation ("Average sales").

- Pie, funnel, treemap, sunburst, radialBar, network and calendarHeatmap combine repeated
  keys anyway and sum by default; `aggregate` picks another operation.
- Histogram, box and violin charts describe raw rows and ignore it.
- A combo applies it when every layer sets one and none is split into `series`.
- KPI, gauge and bullet values aggregate through their `ValueRef`, matrices through
  `values[].op`.

Use a `transform` instead when you also need to sort, rank or derive columns from the result.

Validation follows the columns through the pipeline: a field that an earlier step
removed is reported with the columns that remain. See [Validation](#validation--linting)
for how unknown properties are handled.
`filter` leaves may contain only one comparison operator (use `range` or compose
with `and`), bin params require integer `maxbins >= 1`, finite positive `step`, and
finite increasing `extent`, and ValueRef aggregates for `kpi`/`gauge`/`bullet` use
the same aggregate-op enum as other value references. `validateSpec` and
`validateDashboard` return structured failures for any JSON input rather than
throwing. Repair JSON Patches follow RFC 6901/6902 index rules, reject
`__proto__`/`constructor`/`prototype` path segments, and skip unresolvable ops.

---

## Annotations (reference lines, bands, zones, points)

Cartesian charts (`line`, `area`, `bar`, `scatter`, `box`, `violin`, `combo`, `histogram`) accept an optional
`annotations: Annotation[]` — reference lines, shaded bands, threshold zones, and labeled
points drawn over the plot. They're declarative data (no callbacks) and ship as overlay
marks plus an HTML label layer, so an agent can call out a target, SLA, safe range, or a
specific data point in one field.

```ts
{
  type: 'line',
  data: rows,
  encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'latency' } },
  annotations: [
    { value: 200, label: 'SLA', color: '#ef4444' },            // horizontal rule on y
    { type: 'zone', from: 0, to: 100, label: 'Healthy' },      // shaded threshold band
    { axis: 'x', value: '2024-06', label: 'Launch' },          // vertical rule on x
    { type: 'point', x: '2024-04', y: 210, label: 'Spike' },   // labeled marker dot
  ],
}
```

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `type` | `'line' \| 'band' \| 'zone' \| 'point'` | inferred | Omit to infer: `line` when `value` is set, `band` when `from`/`to` are set. `zone` is a semantic alias for a threshold band; `point` marks a single `(x, y)` coordinate. |
| `axis` | `'x' \| 'y'` | `'y'` | `y` draws a horizontal line / full‑width band; `x` draws a vertical line / full‑height band. |
| `scale` | `'left' \| 'right'` | `'left'` | Which value axis a `y` value is measured on in a dual‑axis `combo`. |
| `value` | `number \| string \| Date` | — | Reference value for a `line` (matches the chosen axis). |
| `from`, `to` | `number \| string \| Date` | — | Span extents for a `band`/`zone`. |
| `x`, `y` | `number \| string \| Date` | — | Data coordinates for a `point` callout (matching the x/y axes). |
| `markerRadius` | `number` | `3.5` | Dot radius in pixels for a `point`. |
| `label` | `string` | — | Short text drawn beside the annotation. |
| `color` | `string` | muted theme color | Stroke (line) / fill (band) / dot (point) color. |
| `strokeWidth` | `number` | `1.5` | Line width in pixels. |
| `strokeDash` | `number[]` | dashed | Dash pattern; `[]` is solid. |
| `fillOpacity` | `number` | `0.12` | Band/zone fill opacity (0..1). |
| `labelPosition` | `'start' \| 'middle' \| 'end'` | `'end'` | Where the label anchors along a line/band. |

The axis makes room for reference marks that lie beyond the data, so a target nobody has
reached yet is still visible. A band that runs far past the data (`from: 80, to: 100000`)
only adds a glimpse of where it starts. An explicit `scale.domain` is never widened.

Validation rules: a `line` needs `value`; a `band`/`zone` needs both `from` and `to`;
`value` and `from`/`to` are mutually exclusive; values must be scalars (number, string,
or date). Annotations on a non‑cartesian chart produce a warning (they're ignored).

---

## Self-explaining charts (summaries & auto-insights)

Graphein derives the analytical labeling and prose an agent would otherwise have to reason
out — deterministically, with no LLM. Two surfaces share one pure analysis core
([`analyze/`](../packages/core/src/analyze)):

**`summarize(spec): string`** — a one-line natural-language summary of what the numbers say
(trend + net change, the largest/smallest category and its share, scatter correlation, a
value vs. its target). It describes what is drawn: rows after `transform` and literal
`filter` clauses, in x-axis order. It doubles as alt-text and is attached to every render report:

```ts
import { summarize, render } from 'graphein';

summarize(spec);              // "Users rose 46% from 4,200 to 6,150 between 2024-01 and 2024-06, peaking at 6,400 in 2024-03."
render('#app', spec).report().summary;   // same string, on the RenderReport
```

The summary also feeds the chart's `aria-description` automatically (unless you set an
explicit `description`), so the chart explains itself to screen readers.

**`insights: boolean | InsightOptions`** — opt a cartesian chart (`line`, `area`, `bar`)
into automatic on-chart callouts. The library finds the notable points and draws labeled
`point` annotations, so an agent never hardcodes where the peak is:

```ts
{ type: 'line', data: rows, encoding: { /* … */ }, insights: true }       // marks max ▲ + min ▼
{ type: 'bar',  data: rows, encoding: { /* … */ }, insights: { outliers: true } }
```

| `InsightOptions` | Type | Default | Notes |
| --- | --- | --- | --- |
| `max` | `boolean` | `true` | Mark the maximum point (or top category for a `bar`). |
| `min` | `boolean` | `true` | Mark the minimum point (or bottom category). |
| `outliers` | `boolean` | `false` | Mark points beyond the 1.5×IQR Tukey fences. |

`insights: true` is shorthand for `{ max: true, min: true }`. Multi-series charts are
skipped (markers on every series would clutter the plot) — use `insights` on a single
series. Auto-insight annotations merge with any explicit `annotations` you provide.

---

## Trendlines (regression overlays)

`trendline: boolean | TrendlineConfig` — overlay a **curve of best fit** on a `scatter`,
`line`, or `area` chart, optionally with a confidence band and a forecast. The library
computes the fit from the plotted rows, so an agent never derives coefficients or
coordinates by hand — it just declares intent. A trendline needs a **continuous or
temporal x-axis**; asking for one on a categorical/band chart (e.g. `bar`) is a no-op
warning.

```ts
{ type: 'scatter', data: rows, encoding: { /* … */ }, trendline: true }            // one linear fit
{ type: 'scatter', data: rows, encoding: { /* … */, color: { field: 'group' } },
  trendline: { label: true } }                                                      // a fit per group + R²
{ type: 'line', data: monthly, encoding: { /* … */ },
  trendline: { forecast: 6, confidence: true } }                                    // six months ahead, 95% band
{ type: 'line', data: daily, encoding: { /* … */ },
  trendline: { method: 'movingAverage', window: 28 } }
```

When the chart splits into multiple series (a `color`/`series` channel), Graphein fits one
line **per group**, colored to match that group's points; otherwise it fits a single
overall line. The fit is stroked across each group's observed x-extent and clipped to the
plot. By default it is a light, dashed, slightly translucent stroke so it reads as a derived
overlay rather than another data series; `R²` badges sit on a knockout pill near each line
end and stack apart when several fits end close together.

| `TrendlineConfig` | Type | Default | Notes |
| --- | --- | --- | --- |
| `method` | `'linear' \| 'polynomial' \| 'exponential' \| 'logarithmic' \| 'power' \| 'loess' \| 'movingAverage'` | `'linear'` | The first five are least-squares regressions. `loess` (local regression) and `movingAverage` follow the data without assuming a formula. |
| `degree` | `number` | `2` | Degree of a `polynomial`, 2 to 6. |
| `span` | `number` | `0.3` | Share of the rows each `loess` point is fitted to. Lower follows the data more closely. |
| `window` | `number` | `7` | Rows a `movingAverage` covers: each one and those before it. |
| `confidence` | `boolean \| number` | — | Shade the confidence interval of the fitted curve: `true` for 95%, or a level such as `0.9`. Regressions only. |
| `forecast` | `number` | — | Extend the curve this many steps past the data; a step is the typical gap between x values. The axes grow to fit. Regressions only. |
| `groupBy` | `boolean` | auto | Fit per series group. Defaults `true` when the chart has multiple series, else one overall fit. |
| `label` | `boolean` | `false` | Label the end of each curve with its `R²` (a moving average states its window). |
| `color` | `string` | series color | Override the line color (drawn opaque; the default color is slightly translucent). |
| `strokeWidth` | `number` | `1.5` | Line width in px. |
| `strokeDash` | `number[]` | `[6, 4]` (dashed) | Dash pattern; `[]` draws a solid line. |

`trendline: true` is shorthand for `{ method: 'linear' }`. The overlay is purely derived —
no rows are added to your data, keeping the spec declarative and validatable. Rows a
logarithm can't take (zero or negative values) are left out of `exponential`,
`logarithmic` and `power` fits.

---

## Data labels

`labels: boolean | DataLabels` — print values on the marks of a `bar`, `line`, `area` or
`scatter`. Labels that would collide or not fit are left out and counted in the render
report, and the axes keep room for the ones past the outermost marks, so `labels: true` is
safe on any data.

```ts
{ type: 'bar', data, encoding, labels: true }                                       // the value past each bar's end
{ type: 'bar', data, encoding, stack: true, labels: { totals: true } }              // segments, and each stack's total
{ type: 'line', data, encoding, labels: { points: 'last', content: 'series' } }     // name lines directly, no legend
{ type: 'scatter', data, encoding: { x, y, label: { field: 'country' } } }          // name the points
```

| `DataLabels` | Type | Default | Notes |
| --- | --- | --- | --- |
| `show` | `boolean` | `true` | Master toggle. |
| `content` | `'value' \| 'percent' \| 'series' \| 'series-value'` | `'value'` | `percent` is the share of the stack (the default when `stack` is `'normalize'`), or of the series when bars aren't stacked. An `encoding.label` column takes precedence. |
| `points` | `'all' \| 'last' \| 'ends' \| 'extremes'` | `'all'` | Which points of each line or area to label. `last` with a series name replaces the legend. |
| `placement` | `'auto' \| 'inside' \| 'outside'` | `'auto'` | Bars: past the end when there is room, inside otherwise. Stacked segments are always labelled inside. |
| `format` | `string` | the `y` format | [Number format](#format-mini-language) for values. Without one, crowded columns shorten together (`420k`). |
| `totals` | `boolean` | `false` | Print each stack's total past its end. |

Naming a column with `encoding.label` switches labels on by itself; `labels: false` turns
them off again.

---

## Faceting (small multiples)

`facet: FacetConfig` — split a chart into a **trellis grid of panels**, one per distinct
value of a field, all sharing **identical x/y/color scales** so the panels are directly
comparable. A single field reference yields a whole comparison grid, which is why faceting
is so agent-friendly. Supported on `line`, `area`, `bar`, `scatter`, `box` and `violin`.

```ts
{ type: 'line', data: rows,
  encoding: { x: { field: 'month' }, y: { field: 'sales' } },
  facet: { field: 'region', columns: 2 } }          // one panel per region, 2 across
```

| `FacetConfig` | Type | Default | Notes |
| --- | --- | --- | --- |
| `field` | `string` | — (required) | The field whose distinct values become one panel each. Rows without a value share a last “(blank)” panel. |
| `columns` | `number` | ≈ √n | Automatic choice adapts to space; explicit column requests are not reduced just to make the layout fit. |
| `sort` | `'ascending' \| 'descending' \| 'none'` | `'ascending'` | Order the panels by their facet value: numbers by size, dates and month or weekday names by calendar, everything else alphabetically (`Store 2` before `Store 10`). `none` keeps the data's order. |
| `format` | `string` | — | Number or date format for the panel captions, e.g. `'%b %Y'`. |
| `axes` | `'outer' \| 'all'` | `'outer'` | Which panels label their axes. Only the left and bottom ones by default, which leaves every plot more room. |
| `yScale` | `'shared' \| 'independent'` | `'shared'` | `'independent'` gives each panel its own labelled y-domain, to compare shapes when panels hold different measures or very different sizes. |

Every panel reuses **one shared set of scales**: the y‑domain spans what the panels reach
between them (for stacked charts the tallest panel's stacks, not all panels piled up), the x
categories/domain are the union across panels, equal `size` values draw equal bubbles, and a
series keeps its color in every panel — even when a panel's subset is missing some categories
or series. The plots are all the same size and line up. A single **shared legend** (series, or
the ramp of a numeric `color`) and the axis titles are drawn once, around the grid. Facets
render identically headless via [`@graphein/node`](#render-report).

**Panels are interactive** like the charts they are. Hovering names the panel in the tooltip
(“West · Mar 2024”) and focuses marks in it, while a `line` or `area` echoes its crosshair at
the same x in every other panel. A click publishes the mark's fields **plus the facet field**,
so other views filter to exactly that mark; `highlight`, `filter`, and an interactive legend
apply to all panels at once.

In a small container panels drop their default axes (and an automatic legend) but keep their
captions and marks. What is left out is reported as
suppressed; explicit column, axis and legend settings remain authoritative. Enlarge the host
or consciously change those settings when the remaining information does not fit.

---

## Chart types

<!-- generated:chart-types:start -->
| Type | Label | Purpose | Required channels/properties |
| --- | --- | --- | --- |
| `line` | Line chart | Trend over time | `x`, `y` |
| `area` | Area chart | Part-to-whole or filled trend over time | `x`, `y` |
| `bar` | Bar chart | Compare categories | `x`, `y` |
| `scatter` | Scatter plot | Correlation or distribution across two measures | `x`, `y` |
| `combo` | Combo chart | Two measures or mark types on a shared axis | `x`, `layers[].mark`, `layers[].encoding.y` |
| `histogram` | Histogram | Distribution of one quantitative measure | `x` |
| `pie` | Pie chart | Composition of a total | `theta`, `color` |
| `heatmap` | Heatmap | Density across two categories | `x`, `y`, `color` |
| `funnel` | Funnel chart | Conversion through stages | `stage`, `value` |
| `kpi` | KPI card | Single headline value or compact scorecard | `value` |
| `treemap` | Treemap | Hierarchical or categorical part-to-whole | `category`, `value` |
| `gauge` | Gauge | Single value against a scale | `value`, `max` |
| `bullet` | Bullet graph | Compact KPI versus a target | `value` |
| `calendarHeatmap` | Calendar heatmap | Daily values over a year | `date`, `color` |
| `waterfall` | Waterfall chart | Running total or bridge of signed deltas | `stage`, `value` |
| `slope` | Slope chart | Before/after change across series | `x`, `y`, `series` |
| `dumbbell` | Dumbbell plot | Gap between two groups by category | `category`, `value`, `group` |
| `table` | Data table | Tabular detail | — |
| `matrix` | Pivot matrix | Pivot or cross-tab summary | `rows`, `values` |
| `box` | Box plot | Spread and distribution by group | `x`, `y` |
| `violin` | Violin plot | Shape of a distribution by group | `x`, `y` |
| `sankey` | Sankey diagram | Flows between nodes | `source`, `target`, `value` |
| `network` | Network diagram | Connections between nodes | `source`, `target` |
| `choropleth` | Choropleth map | Values over map regions | `geo`, `key`, `color`, `featureId` |
| `radar` | Radar chart | Compare several measures across series | `category`, `value` |
| `gantt` | Gantt chart | Schedule of tasks over time | `task`, `start`, `end` |
| `sunburst` | Sunburst chart | Hierarchical part-to-whole in rings | `levels`, `value` |
| `candlestick` | Candlestick chart | Open/high/low/close price action over time | `x`, `open`, `high`, `low`, `close` |
| `bubbleMap` | Bubble map | Sized points over geography | `longitude`, `latitude` |
| `radialBar` | Radial bar chart | Category values as arcs around a center | `category`, `value` |
| `dropdown` | Dropdown filter | Single- or multi-select field filter | `field` |
| `search` | Search filter | Text search filter for a field | `field` |
| `list` | List filter | Checkbox list filter for a field | `field` |
| `range` | Range filter | Numeric range filter for a field | `field` |
| `dateRange` | Date range filter | Temporal range filter for a field | `field` |
<!-- generated:chart-types:end -->

### line

Time/continuous series with optional multi‑series, markers, and area fill.
Large series are automatically [decimated (LTTB)](#performance) for fast redraws.
Missing/non-finite or log-unrepresentable coordinates break the line into runs;
the chart does not bridge across those observations as though they were valid.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `x`, `y`; optional `series` | Multi‑series via `series`. |
| `curve` | `CurveType` | `linear \| monotone \| step \| stepBefore \| stepAfter \| catmullRom`. |
| `points` | `boolean` | Draw point markers. |
| `area` | `boolean` | Fill under the line. |
| `encoding.yMin`, `encoding.yMax` | `FieldDef` | Shade the uncertainty around the line, such as a forecast interval. |
| `labels` | `boolean \| DataLabels` | Print values or series names at the points. See [Data labels](#data-labels). |
| `trendline` | `boolean \| TrendlineConfig` | Overlay a [fit, forecast or moving average](#trendlines-regression-overlays). |
| `zoom` | `boolean \| ZoomConfig` | Let readers [zoom and pan](#zooming-and-panning) the x-axis. |
| `facet` | `FacetConfig` | Split into a [trellis grid of small multiples](#faceting-small-multiples). |

A temporal axis with only a few dates ticks those dates; longer series get calendar ticks
inside the data's range. A quantitative x column that holds whole years reads as years.

→ [`examples/line.json`](./examples/line.json)

### area

Filled series; stack multiple series into a band chart.
Isolated drawable observations are rendered as point markers rather than silently
disappearing as zero-width filled regions; evidence records those markers separately
from area regions.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `x`, `y`; optional `series`, `y2`, `yMin`, `yMax` | `y2` fills between two columns instead of down to zero; `yMin`/`yMax` shade uncertainty. |
| `curve` | `CurveType` | Same options as `line`. |
| `stack` | `boolean \| 'normalize'` | Stack series (totals), or stack each one's share of 100%. Non‑stacked areas overlap with translucency. |
| `labels` | `boolean \| DataLabels` | Print values or series names. See [Data labels](#data-labels). |
| `trendline` | `boolean \| TrendlineConfig` | Overlay a [fit, forecast or moving average](#trendlines-regression-overlays). |
| `zoom` | `boolean \| ZoomConfig` | Let readers [zoom and pan](#zooming-and-panning) the x-axis. |
| `facet` | `FacetConfig` | Split into a [trellis grid of small multiples](#faceting-small-multiples). |

→ [`examples/area-stacked.json`](./examples/area-stacked.json)

### bar

Columns/bars with grouped or stacked series and rounded corners.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `x`, `y`; optional `series`, `color`, `y2`, `yMin`, `yMax` | A numeric `color` shades each bar by a second measure (when there is no `series`). `y2` floats each bar between two columns; `yMin`/`yMax` draw error bars. When `series` or `color` only says which group a category belongs to (or repeats its name), bars keep their full width. |
| `orientation` | `'vertical' \| 'horizontal'` | Default `vertical`. `'horizontal'` lists categories down the left gutter and grows value bars rightward from a left baseline (value axis along the bottom) — ideal for long category names or ranked lists. Works with `stack`/`group`, `cornerRadius`, `insights`, and annotations. |
| `stack` | `boolean \| 'normalize'` | Stack series, or stack each one's share of 100%. Tooltips give both the value and its share. |
| `group` | `boolean` | Side‑by‑side groups. Default when `series` is present and not stacked. |
| `sort` | `'ascending' \| 'descending' \| 'none'` | Order categories by their total (default: the order of the data). An explicit `encoding.x.scale.domain` wins. |
| `scheme`, `midpoint` | `string`, `number` | The ramp for a numeric `color`: a sequential scheme (default `teal`), or a diverging one centered on `midpoint`. |
| `labels` | `boolean \| DataLabels` | Print each bar's value. See [Data labels](#data-labels). |
| `cornerRadius` | `number` | Bar corner radius in px. |
| `facet` | `FacetConfig` | Split into a [trellis grid of small multiples](#faceting-small-multiples). |

→ [`examples/bar-grouped.json`](./examples/bar-grouped.json) · [`examples/bar-horizontal.json`](./examples/bar-horizontal.json)

### scatter

Points/bubbles with optional size and color grouping. Hover focuses the nearest point.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `x`, `y`; optional `size`, `color`, `series`, `label`, `yMin`, `yMax` | `size` drives bubble radius; `color` splits the points by name or shades them by number; `label` names the points; `yMin`/`yMax` draw error bars. |
| `scheme`, `midpoint` | `string`, `number` | The ramp for a numeric `color`: a sequential scheme (default `teal`), or a diverging one centered on `midpoint`. |
| `labels` | `boolean \| DataLabels` | On by default with a `label` column. The largest or most isolated points are labelled first. |
| `trendline` | `boolean \| TrendlineConfig` | Overlay a [curve of best fit](#trendlines-regression-overlays) (per group when `series`/`color` is set). |
| `zoom` | `boolean \| ZoomConfig` | Let readers [zoom and pan](#zooming-and-panning) the x-axis. |
| `facet` | `FacetConfig` | Split into a [trellis grid of small multiples](#faceting-small-multiples). |

→ [`examples/scatter.json`](./examples/scatter.json)

### combo

Dual-axis / layered cartesian chart — the canonical BI **bar + line**. Each entry in
`layers` is a mark (`bar`/`line`/`area`/`scatter`) plotting its own `y` measure over the
shared `encoding.x`. A layer can read against the primary (`left`) or a secondary
(`right`) y-axis, each with an independent scale. Multiple `bar` layers group side-by-side;
line/area/point layers align to category centres. The legend shows one entry per layer, or
per value of a layer's `series`.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `x` | The shared category/time axis. Bars force a categorical x, where numbers and dates run in ascending order (use `type: 'nominal'` to keep the data's). Without bars, dates and ISO strings get a real time axis. |
| `layers` | `ComboLayer[]` (≥1) | One mark + measure per layer (see below). |
| `axes.y2` | `AxisConfig` | The right axis: `show`, `labels`, `title`, `format`, `ticks`, `tickValues`, and `grid` (off by default). |
| `annotations` | `Annotation[]` | [Reference lines, bands, zones and points](#annotations-reference-lines-bands-zones-points). A `y` value is measured on the left axis unless the annotation sets `scale: 'right'`. |

**`ComboLayer`**

| Field | Type | Notes |
| --- | --- | --- |
| `mark` | `'line' \| 'bar' \| 'area' \| 'scatter'` | The mark drawn for this layer. |
| `encoding` | requires `y`; optional `series` | `y` is the measure (a `FieldDef`, with optional per-layer `format`). `series` splits the layer into one colour per value; layers split by the same field share colours. |
| `stack` | `boolean` | Stack a `bar` or `area` layer's `series` instead of placing them side by side (default `false`). |
| `axis` | `'left' \| 'right'` | Which y-axis to measure against (default `left`). Add a `right` layer for dual-axis. |
| `curve` | `CurveType` | Interpolation for `line`/`area` layers. |
| `points` | `boolean` | Show point markers (line/area). |
| `area` | `boolean` | Fill under a `line` layer. |
| `cornerRadius` | `number` | Bar corner radius. |
| `name` | `string` | Legend label (defaults to the y field's title/name). |
| `color` | `string` | Override the layer colour (else the palette). Ignored when the layer has a `series`. |

Stacked columns with a line on the right axis:

```jsonc
{
  "type": "combo",
  "encoding": { "x": { "field": "month" } },
  "layers": [
    { "mark": "bar", "stack": true, "encoding": { "y": { "field": "revenue" }, "series": { "field": "region" } } },
    { "mark": "line", "axis": "right", "encoding": { "y": { "field": "margin", "format": ".0%" } } }
  ],
  "axes": { "y2": { "title": "Margin" } },
  "annotations": [{ "value": 0.3, "scale": "right", "label": "Target margin" }]
}
```

> Dual-axis charts can imply correlations that aren't real — the linter emits an
> advisory `combo-dual-axis` (info) when both axes are used. Reserve a secondary axis for
> genuinely different units, and label both axes.

→ [`examples/combo-dual-axis.json`](./examples/combo-dual-axis.json)

### histogram

Distribution of a single quantitative field. Binning happens **inside** the chart
(reusing the `bin` transform), so you pass raw observations — no manual pre-binning. Bars
are gapless on a continuous x-axis; height is the per-bin count, or a probability density
when `density:true`. Clicking a bar selects its half-open range `[lower, upper)` (the last
bar includes its upper edge), exactly the rows it counts.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `x`; optional `series` | `x` is the quantitative field to bin (carries the axis title/format). `series` compares groups over the same bins: translucent bars over each other, or stacked with `stack`. |
| `bin` | `HistogramBin` | `{ maxbins?, step?, extent?, nice? }` — default ~10 nice bins. |
| `density` | `boolean` | Normalize heights to a probability density (area sums to 1). Overlaid series are each normalized on their own; a stack as a whole. Default `false` (raw counts). |
| `cumulative` | `boolean` | Accumulate from left to right: each bar covers every observation up to its upper edge. With `density`, heights are shares ending at 100%. Default `false`. |
| `stack` | `boolean` | Stack the `series` in each bin instead of overlaying them (default `false`). |
| `annotations` | `Annotation[]` | [Reference lines, bands and points](#annotations-reference-lines-bands-zones-points); `axis: 'x'` marks a value of the binned field (a mean, a limit). |
| `color` | `string` | Bar colour (defaults to the first palette colour). Ignored when there is a `series`. |
| `cornerRadius` | `number` | Bar corner radius. |

**`HistogramBin`**

| Field | Type | Notes |
| --- | --- | --- |
| `maxbins` | `number` | Target bin count (approximate — a "nice" step is chosen). Default `10`, at most `10000`. |
| `step` | `number` | Explicit bin width (overrides `maxbins`). A histogram draws at most 2,000 bars: a smaller step is widened to a multiple of itself, reported as `bins-widened`. |
| `extent` | `[number, number]` | Restrict binning to `[min, max]`; values outside are dropped. |
| `nice` | `boolean` | Snap bin edges to round numbers (default `true`). |

→ [`examples/histogram.json`](./examples/histogram.json)

### pie

Pie or donut with value/percent labels and slice‑lift hover.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `theta`, `color` | `theta` = value, `color` = slice category. Rows of one category combine with `theta.aggregate` (default `sum`); `count` and `countDistinct` also accept text fields. |
| `donut` | `boolean \| number` | `true` for a default donut, or a `0..1` inner‑radius ratio. |
| `sort` | `'ascending' \| 'descending' \| 'data'` | Slice order clockwise from the top, by value. `data` (default) keeps the order categories first appear. Colours follow the category either way. |
| `labels` | `boolean \| PieLabels` | `true`/`false` toggles labels; pass a `PieLabels` object for callout control (default `true` ⇒ auto). |

**`PieLabels`** — auto inside/outside callouts with leader lines:

| Field | Type | Notes |
| --- | --- | --- |
| `show` | `boolean` | Master toggle (default `true`). |
| `placement` | `'inside' \| 'outside' \| 'auto'` | `auto` (default) keeps a label inside when the text fits, otherwise an outside callout with a leader line. In a narrow chart callouts lose their pills, or put names above values, so that the pie keeps its size. |
| `content` | `'percent' \| 'value' \| 'category' \| 'category-percent' \| 'category-value'` | What each label says (default: `percent` inside, `category-percent` for outside callouts). |
| `minShare` | `number` | Hide labels for slices below this share of the total, `0..1` (default `0.01`). |
| `connector` | `'slice' \| 'muted'` | Leader-line colour for outside callouts (default `slice`). |

→ [`examples/pie-donut.json`](./examples/pie-donut.json) · [`examples/donut-callouts.json`](./examples/donut-callouts.json)

### heatmap

Dense category × category grid colored by a measure. Numbers and dates on `x`/`y` run in
ascending order; names keep the data's order. When rows repeat a cell the last one shows.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `x`, `y`, `color` | `x`/`y` are categories; `color` is the numeric measure. |
| `encoding.x.scale` / `encoding.y.scale` | `ScaleConfig` | `domain` lists the categories to show, in order (one without data keeps an empty row or column); on a numeric or date axis two values are bounds. `reverse: true` flips the order. |
| `encoding.color.scale` | `ScaleConfig` | `domain: [min, max]` pins the ends of the ramp, so several heatmaps share one meaning of color; values beyond an end keep its color. |
| `scheme` | `string` | Sequential ramp (`teal` by default, `blues`, `viridis`, `magma`, `greys`) or a diverging one (`redblue`, `bluered`, `spectral`) for values that matter in two directions. |
| `midpoint` | `number` | The value a diverging scheme gives its neutral middle. Defaults to `0` when the values span zero, else the middle of their range. Both sides reach equally far unless `color.scale.domain` pins them. |
| `labels` | `boolean \| { format? }` | Print each value in its cell, in an ink that contrasts with it. Values that don't fit are left out and counted in the report. `format` defaults to the color encoding's. Default `false`. |
| `legend` | `boolean \| LegendConfig` | `false` removes the color ramp and gives its room to the cells; `title` names it, else `encoding.color.title` does unless the chart's title says it already; `position: 'top'` puts it above (it is always horizontal). |
| `axes` | `AxesConfig` | `show`, `labels`, `title` and `format` for `x` and `y`, and `x.labelAngle`. Column names that don't fit rotate to 45°; numbers and dates are thinned instead. |

```jsonc
// A correlation matrix: a fixed −1…1 scale around zero, with the numbers in the cells
{
  "type": "heatmap",
  "encoding": {
    "x": { "field": "a" }, "y": { "field": "b" },
    "color": { "field": "r", "scale": { "domain": [-1, 1] } }
  },
  "scheme": "redblue",
  "labels": { "format": ".2f" }
}
```

→ [`examples/heatmap.json`](./examples/heatmap.json)

### kpi

The value tile — and the **only** single-number visual. At its simplest it degrades to a
plain **card**: one big centered number with an optional caption. Add a `delta`, a
`sparkline`, and/or `comparisons` and it grows into a full **scorecard** — a header (label
+ value + ▲/▼ delta), an inline trend with min/max/last markers, and a divider over a
stack of comparison rows (`BU ▼ -2% : -268`).

| Field | Type | Notes |
| --- | --- | --- |
| `value` | `number \| { field, aggregate? }` | **Required.** A literal, or a field aggregated over `data`. |
| `label` | `string` | Caption shown with the value. |
| `format` | `string` | [Format hint](#format-mini-language) for the value. |
| `delta` | `number \| { field, aggregate? }` | Drives the primary ▲/▼ indicator under the value (e.g. `0.124` → +12.4%). |
| `deltaFormat` | `string` | [Format hint](#format-mini-language) for the delta. By default it follows `format` when that is a percent format or the delta is larger than 1 in magnitude, and otherwise reads as a signed percent with one decimal. |
| `sparkline` | `boolean \| { field?, markers? }` | Inline trend from a numeric field (`true` uses the value's field). `markers` toggles the min/max/last dots (default `true`). |
| `comparisons` | `KpiComparison[]` | Named comparison rows beneath a divider (vs. budget, prior year, MoM …). See below. |
| `align` | `'start' \| 'center' \| 'end'` | Horizontal alignment of value + label. Default `'center'`. |
| `labelPosition` | `'above' \| 'below'` | Where the label sits relative to the value. Defaults to `'above'` when rich (delta/sparkline/comparisons), else `'below'` (the plain-card look). |
| `unit` | `string` | Optional suffix drawn after the value (e.g. `'%'`, `'B'`, `'ms'`). |
| `color` | `string` | Value color override (defaults to the theme text color). |

**`KpiComparison`** — one row: `{ label, delta, amount?, format?, amountFormat?, invert? }`.
The sign of `delta` drives the ▲/▼ glyph and its green/red color; `amount` shows the
absolute change after the percentage (`BU ▼ -2% : -268`). `format`/`amountFormat` are
[format hints](#format-mini-language): `format` defaults by the same rule as `deltaFormat`
(percentages with up to one decimal), `amountFormat` to the KPI's `format`.
`invert: true` flips the color so a *decrease* reads as good.

> **Degrades to a card:** with only a `value` (+ optional `label`), the KPI renders as a
> clean centered number — reach for this when you want *just the headline metric*. A field
> value may be aggregated (e.g. `aggregate: 'last'` shows the most recent row).

→ [`examples/kpi.json`](./examples/kpi.json)

### table

Virtualized, sortable data table with per‑column formatting, alignment,
[conditional formatting](#conditional-formatting), inline sparklines, and frozen
columns. Small tables render every row; large ones window rows (only the visible
slice is in the DOM) so 100k-row tables scroll and sort smoothly. Columns size to
their header and content; numbers are never cut short — a browser table scrolls
horizontally instead, and a static export drops trailing columns with a
"…N more columns" cue.

| Field | Type | Notes |
| --- | --- | --- |
| `columns` | `TableColumn[]` | Explicit columns; inferred from `data` keys when omitted. |
| `sort` | `{ field, order? }` | `order`: `asc \| desc`. `field` may be a hidden or unlisted column. Header clicks toggle sort; missing values always sort last. |
| `density` | `'comfortable' \| 'standard' \| 'compact'` | Row/header spacing preset. |
| `totals` | `boolean \| { label? }` | Adds a sticky footer row; additive measures default to `sum`. |
| `striped` | `boolean` | Zebra striping (off by default — flat aesthetic). |
| `stickyHeader` | `boolean` | Sticky header (default `true`). |
| `gridlines` | `'horizontal' \| 'vertical' \| 'both' \| 'none'` | Cell rules (default `'horizontal'` row separators). |
| `frozenColumns` | `number` | Leading columns pinned while the table scrolls horizontally (default `0`). |
| `selectBy` | `string \| string[]` | Column(s) that identify a clicked row, displayed or not. See below for the defaults. |

**`TableColumn`**

| Field | Type | Notes |
| --- | --- | --- |
| `field` | `string` | **Required.** Column key. |
| `title` | `string` | Header label (defaults to `field`). |
| `type` | `FieldType` | Affects default alignment/formatting. Quantitative columns right-align with tabular figures. |
| `format` | `string` | [Format hint](#format-mini-language). |
| `align` | `'left' \| 'center' \| 'right'` | Cell/text alignment. |
| `width` | `number` | Column width in px (otherwise sized to the header and content). Users can still resize it. |
| `conditionalFormat` | `ConditionalFormat` | In‑cell bar, color scale, icons, or rules. |
| `prefix` / `suffix` | `string` | Display text around formatted numeric values (for example `$`, `%`). |
| `negativeStyle` | `'sign' \| 'parens' \| 'red' \| 'parens-red'` | Negative number display. |
| `hidden` | `boolean` | Drops the column from rendering. |
| `sortable` | `boolean` | Set `false` to remove the sort button for that column. |
| `wrap` | `boolean` | Allows multi-line cell text (tables small enough to render every row). |
| `group` | `string` | Adds a top header band spanning consecutive columns with the same group. |
| `total` | `AggOp \| false` | Footer aggregation when `totals` is enabled. Defaults to `sum` for numeric columns, except percent-formatted ratios (format `%`, or suffix `%`), which stay blank unless set (for example `mean`). |
| `sparkline` | `boolean \| { type?, color?, domain? }` | Draw the cell's array of numbers as an inline `'line'` (default), `'area'`, or `'bar'` sparkline. `domain:'row'` (default) scales each row to its own range; `'column'` shares one scale so rows compare. |

**Selecting rows.** With a `params` selection, clicking a row publishes a point selection
on the param's `select.fields`, else on `selectBy`, else on every non-numeric column. In a
dashboard with `interactions:'auto'`, tables are cross-filter sources without any `params`:
a click selects by `selectBy`, defaulting to the first visible nominal, ordinal or temporal
column. All rows sharing the picked value stay tinted, and clicking one again clears it.
From the keyboard, Tab enters the rows, arrows / Page Up / Page Down / Home / End move
between them, and Enter or Space picks. A table that consumes a `highlight` tints the
matching rows.

**Resizing columns.** Drag a header's right edge, or focus it and use the arrow keys;
double-click (or Enter) fits the column to its content. Widths last until the chart is
destroyed or the spec declares a different `width` for that column. Matrices work the same.

→ [`examples/table.json`](./examples/table.json)

### matrix

Pivot/cross‑tab: hierarchical row & column groups, aggregated measures, and
subtotals/grand totals — rendered through the table engine. Rows are **stepped**:
every group gets its own labeled row with an expand/collapse chevron, children are
indented beneath it, and a collapsed group shows its aggregate. Clicking a header
sorts rows within every level by that column (the row header sorts by label). The
grand-total row is pinned to the bottom and the grand-total column is always last.

| Field | Type | Notes |
| --- | --- | --- |
| `rows` | `string[]` | **Required.** Row grouping fields (hierarchical, outer→inner). |
| `columns` | `string[]` | Column grouping fields (hierarchical). |
| `values` | `MatrixValueDef[]` | **Required.** Measures to aggregate. |
| `subtotals` | `boolean` | Show group aggregates on group rows, and subtotal columns for nested column fields. |
| `subtotalPosition` | `'top' \| 'bottom'` | Row subtotals on the group's own row (`'top'`, default) or in a closing "… Total" row. |
| `grandTotals` | `boolean` | Overall totals row (pinned to the bottom) and column (last). |
| `expandDepth` | `number` | Row levels initially expanded; omit to expand all, `0` to show collapsed top-level groups. |
| `rowSort` | `MatrixSort` | Order of the row groups, within their parent at every level. |
| `columnSort` | `MatrixSort` | Order of the column groups, likewise; the grand total stays last. |
| `density` | `'comfortable' \| 'standard' \| 'compact'` | Row/header spacing preset. |
| `gridlines` | `'horizontal' \| 'vertical' \| 'both' \| 'none'` | Cell rules (default `'horizontal'`); column groups always get separators. |

**`MatrixSort`** — `{ by?, valueIndex?, order?, values? }`

| Field | Type | Notes |
| --- | --- | --- |
| `by` | `'label' \| 'value' \| 'data'` | `'label'` (default): numbers by size, dates and month or weekday names (`Jan`, `March 2024`, `Tue`; weeks start on Sunday) by calendar, other text alphabetically. `'value'`: by an aggregated measure. `'data'`: in the order the rows first mention the groups. |
| `valueIndex` | `number` | Which of `values` to compare for `by:'value'` (default `0`). |
| `order` | `'asc' \| 'desc'` | Default `'asc'`. |
| `values` | `(string \| number)[]` | Groups to put first, in exactly this order, e.g. `["High", "Medium", "Low"]`. The rest follow by `by` and `order`. |

**`MatrixValueDef`**

| Field | Type | Notes |
| --- | --- | --- |
| `field` | `string` | **Required.** Measure column. |
| `op` | `AggOp` | **Required.** Aggregation (`sum`, `mean`, `count`, …). |
| `label` | `string` | Header label for the measure. |
| `format` | `string` | [Format hint](#format-mini-language). |
| `conditionalFormat` | `ConditionalFormat` | Formats the visible detail rows — leaves, and collapsed groups scaled against their own level. Expanded group subtotals, total columns, and the grand-total row stay plain. |
| `prefix` / `suffix` | `string` | Display text around formatted values. |
| `negativeStyle` | `TableColumn['negativeStyle']` | Negative number display. |
| `showAs` | `'value' \| 'percentOfRow' \| 'percentOfColumn' \| 'percentOfTotal'` | Display cell shares as percentages. Denominators sum leaf cells (never total columns), even when subtotals/grand totals are off. |

In a dashboard with `interactions:'auto'`, a matrix is a cross-filter source: clicking
a row publishes its group path (outer groups select fewer fields), and clicking a
value cell adds the column path. The selected group and its descendants are tinted. A
`highlight` works on the same fields: a region tints its group, a quarter that column's
cells, and a field the matrix doesn't group by tints nothing.

→ [`examples/matrix.json`](./examples/matrix.json)

### box

Box‑and‑whisker distributions: one box per category (and per `series`) showing
quartiles, median, whiskers, and outliers.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `x`, `y`; optional `series` | `x` is the category; `y` holds the **raw observations** (many rows per category) — Graphein computes the quartiles. `series` draws grouped boxes side‑by‑side. |
| `whisker` | `'tukey' \| 'minMax'` | `tukey` (default): whiskers reach the furthest points within 1.5×IQR of the quartiles; points beyond are outliers. `minMax`: whiskers span the full range (no outliers). |
| `outliers` | `boolean` | Draw outlier points beyond the whiskers (tukey only; default `true`). With `false` the value axis fits the whiskers instead of leaving room for points it doesn't draw. |
| `facet` | `FacetConfig` | Split into a [trellis grid of small multiples](#faceting-small-multiples). |

→ [`examples/box.json`](./examples/box.json)

### violin

The **shape** of a distribution per category: a kernel density estimate mirrored around the
category's center, with a small box plot inside. Reach for it when a [`box`](#box) would hide
something — two peaks, a long tail, a gap — and there are roughly 20 or more observations
per group.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `x`, `y`; optional `series` | `x` is the category; `y` holds the **raw observations** (many rows per category). `series` draws violins side by side within each category. |
| `inner` | `'box' \| 'quartiles' \| 'none'` | What to draw inside: `box` (default) = quartile box, median and 1.5×IQR whiskers; `quartiles` = lines across the shape, the median solid; `none` = the outline only. |
| `bandwidth` | `number` | Smoothing width in units of `y`. Smaller shows more detail, larger a smoother shape. Defaults per violin to Silverman's rule of thumb. |
| `points` | `boolean` | Also dot in the observations, spread across the shape (at most 1,000 per violin). Default `false`. |
| `annotations` | `Annotation[]` | [Reference lines, bands and points](#annotations-reference-lines-bands-zones-points). |

Every violin in a chart encloses the **same area**, so widths compare across categories
whatever their size; the hover shows each group's `n`. The shape stops at the smallest and
largest observation rather than smoothing past them, a log axis smooths in log space, and a
group without spread draws as a level line. Hover, selection, highlight and update morphs
work as they do for `box`.

→ [`examples/violin.json`](./examples/violin.json)

### funnel

Conversion funnel: tapering stages stacked top‑to‑bottom, each labeled with its value
and the share retained. Values are **aggregated by stage** (in first‑seen order), so you
can pass raw rows.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `stage`, `value` | `stage` = the step (ordered as first seen); `value` = the measure (**summed** per stage). |
| `labels` | `boolean` | Show stage name, value, and percent inside the funnel (default `true`). |
| `percent` | `'first' \| 'previous'` | Per‑stage percentage basis: `first` (default) = share retained vs. the top of the funnel; `previous` = step conversion vs. the stage above. |

→ [`examples/funnel.json`](./examples/funnel.json)

### sankey

Flow diagram: nodes linked by value‑weighted ribbons. Each data row is one
**link**; nodes are derived from the distinct `source`/`target` values and laid
out in layers by longest path, with each ribbon shading from its source node's
color to its target's.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `source`, `target`, `value` | One row per link. `value` sets ribbon/node thickness. |
| `nodeWidth` | `number` | Node block width in px (default `16`). |
| `nodePadding` | `number` | Vertical gap between stacked nodes in px (default `14`). |
| `nodeValues` | `boolean` | Show each node's total beside its label (default `true`). |

Links that would close a cycle, self‑links and nonpositive values cannot be laid out as flow;
they are left out and reported. When cycles matter, use a [`network`](#network). Clicking a
flow selects its `source` + `target`; clicking a node selects every flow through it.

→ [`examples/sankey.json`](./examples/sankey.json)

### network

Node‑link diagram: **how things are connected** — services that call each other, accounts
that trade, people who work together. Each data row is one **link**, and nodes are the
distinct `source`/`target` values. Cycles, links in both directions and self‑links are all
fine. Renders to canvas (headless‑safe).

```json
{
  "type": "network",
  "data": [
    { "person": "Ana", "colleague": "Ben", "projects": 5, "team": "Design" },
    { "person": "Ben", "colleague": "Dev", "projects": 2, "team": "Design" },
    { "person": "Dev", "team": "Engineering" }
  ],
  "encoding": {
    "source": { "field": "person" },
    "target": { "field": "colleague" },
    "value": { "field": "projects" },
    "group": { "field": "team" }
  }
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `source`, `target` | One row per link. Rows for the same pair merge into one link that adds up their values. A row with only one of the two adds that node without a link. |
| `encoding.value` | `FieldDef` | Positive link weight, shown as line width; heavier links also draw their nodes closer together. Every row counts 1 when omitted; rows with other values are left out and reported. |
| `encoding.group` | `FieldDef` | Node category, shown as color with a legend. **A node takes the value from the first row that names it as `source` and has one.** Nodes that no row gives a value stay gray (“Ungrouped”) — to color a node that is only ever a target, add a row with it as the `source` and no `target`, as `Dev` above. |
| `layout` | `'force' \| 'circular'` | `force` (default) places linked nodes near each other, so clusters show, with separate parts packed side by side. `circular` sets nodes around a ring, group by group. |
| `directed` | `boolean` | Draw arrowheads and keep A → B apart from B → A (default `false`: the same link). |
| `nodeSize` | `'degree' \| 'value' \| 'fixed'` | What a node's area stands for: its number of links (default), the total `value` of its links, or nothing. |
| `labels` | `boolean` | Name the nodes, largest first, as far as there is room (default `true`); the rest are reported as omitted optional labels and named on hover. |

The layout is **deterministic** — no randomness, so the same rows give the same picture in
every browser and on a server — and its work is bounded: 1,000 nodes with 3,000 links take
well under 150 ms on a laptop. Up to about a hundred nodes can be read one by one; beyond that a network
shows clusters and hubs. Filter or aggregate it when single links matter.

Hovering a node lights up its links and neighbours and lists the strongest; hovering a link
shows its weight. Clicking publishes a point selection on `source` + `target`: one pair for a
link, every pair it is part of for a node. Updates carry nodes and links to their new places.

→ [`examples/network.json`](./examples/network.json)

### choropleth

Thematic map: GeoJSON regions filled by a number on a color ramp (or in steps), or by a
category, with a legend and per‑region hover. Data rows join to features by a key.

| Field | Type | Notes |
| --- | --- | --- |
| `geo` | `GeoFeatureCollection` | **Required.** GeoJSON `FeatureCollection` of `Polygon`/`MultiPolygon` features. |
| `encoding` | requires `key`, `color` | `key` joins each row to a feature; `color` is what fills it. A numeric field runs along the ramp; a field without numbers, or one with `type: 'nominal'`/`'ordinal'`, gets a `palette` color per category and a categorical legend. |
| `encoding.color.scale` | `ScaleConfig` | `domain: [low, high]` pins the ends of the ramp (values beyond take the end colors), so maps stay comparable; `type: 'log'` suits values spanning magnitudes; `reverse` flips the ramp. |
| `scheme` | `string` | Sequential ramp: `teal` (default), `blues`, `viridis`, `magma`, `greys`; or diverging: `redblue`, `bluered`, `spectral`. |
| `midpoint` | `number` | Value at the neutral middle of a diverging `scheme`. Defaults to 0 when the values span zero, else the middle of their range. Equal distances from it look equally strong, unless `scale.domain` pins the ends. |
| `bins` | `number \| number[]` | Color in steps instead of a continuous ramp, with a stepped legend. A count (2–20) asks for about that many classes with round limits; an array gives the limits: `[10, 50, 100]` makes four classes, and a value on a limit belongs to the class above it. |
| `featureId` | `string` | Where to read a feature's join id: a property name (e.g. `'name'` → `feature.properties.name`), or `'id'` for the top‑level `feature.id`. Defaults to `feature.id` → `properties.id` → `properties.name`. |
| `projection` | `MapProjection` | `mercator` (default), `equirectangular`, `albers` (an equal‑area conic whose standard parallels are fitted to the features' latitudes — the familiar United States shape), or `identity` (coordinates are already planar `[x, y]`). |

Regions without a value are filled neutrally, and the legend explains them with a “No data”
entry. The map auto‑fits its container and keeps Greenwich in the middle, unless the geometry
leaves a wide gap there and sits astride the antimeridian (Fiji, New Zealand, Russia), when it
centers on the data instead; outlines that cross the map's edge are cut there. A world map in
`mercator` shows latitudes −60° to 84°, as the poles would otherwise dwarf every country — use
`equirectangular` to include Antarctica. Detailed files are fine: outlines are simplified to
what the screen can show and remembered per `geo` object, so pass the same object on updates
rather than a copy. For composite layouts like Alaska/Hawaii insets, pre‑project the geometry
to planar coordinates and use `projection: 'identity'`.

→ [`examples/choropleth.json`](./examples/choropleth.json)

### treemap

Part‑to‑whole as nested rectangles sized by a measure. A **squarified** layout keeps
tiles close to square so areas stay visually comparable; input order is preserved for
deterministic output. An optional `group` field nests leaves under one level of parent
tiles, each with a header label.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `category`, `value` | `category` labels/identifies each leaf tile; `value` is the numeric field sizing its area (summed per leaf, negative rows included; a leaf whose total is not positive has no area). |
| `encoding.group` | `FieldDef` | Optional parent grouping → nested parent tiles (one level deep), each with a header label. |
| `encoding.color` | `FieldDef` | Optional field driving tile color — numeric ⇒ along `scheme` (`scale.domain` pins its ends), otherwise the categorical palette; `type: 'nominal'` treats numeric codes as categories. Without it, tiles color by group (else category). |
| `scheme` | `string` | Sequential or diverging ramp name when `color` is numeric (default `teal`). |
| `labels` | `boolean` | Show the value beneath each tile's name (default `true`). Names are drawn wherever they fit. |

→ [`examples/treemap.json`](./examples/treemap.json)

### gauge

A clean **semicircular radial‑progress dial** showing one value against a `[min, max]`
scale. The full rounded track is the scale (**"Target"**); an accent arc fills from the
start to `value` (**"Actual"**); an optional `compare` value (e.g. a prior period) draws
as a thinner concentric inner arc (**"Prior period"**). A big value readout sits in the
middle with `label` beneath it, and an optional `legend` (top‑right) names the arcs. Like
[`kpi`](#kpi), `value`/`target`/`compare` are literals **or** fields (optionally aggregated
over `data`). Renders to canvas (headless‑safe).

| Field | Type | Notes |
| --- | --- | --- |
| `value` | `ValueRef` | The measured value: a literal number, or `{ field, aggregate? }` summarized over `data`. |
| `max` | `number` | **Required.** Scale end (full‑scale). |
| `min` | `number` | Scale start (default `0`). |
| `target` | `ValueRef` | Optional threshold drawn as a subtle tick across the arc. |
| `compare` | `ValueRef` | Optional comparison value (e.g. a prior period) drawn as a thinner concentric inner arc. |
| `bands` | `{ to: number, color? }[]` | Qualitative bands — recolor the value fill by the zone the value lands in. |
| `label` | `string` | Caption under the value (defaults to the title or value field). |
| `format` | `string` | Number format for the value readout (e.g. `,.0f`, `.0%`). |
| `legend` | `boolean` | Show a legend naming the arcs (top‑right). Defaults to shown when `compare` is set. |
| `valueLabel` | `string` | Legend label for the value (fill) arc. Default `'Actual'`. |
| `compareLabel` | `string` | Legend label for the comparison arc. Default `'Prior period'`. |
| `trackLabel` | `string` | Legend label for the full‑scale track. Default `'Target'`. |

→ [`examples/gauge.json`](./examples/gauge.json)

### bullet

A compact linear KPI‑vs‑target: a measure bar over qualitative `ranges` (poor/ok/good
background bands) with a `target` comparative tick. Value and target are literals or
fields (optionally aggregated) — ideal as a dashboard tile. Renders to canvas
(headless‑safe).

| Field | Type | Notes |
| --- | --- | --- |
| `value` | `ValueRef` | The featured measure (literal or `{ field, aggregate? }`). |
| `target` | `ValueRef` | Comparative marker drawn as a vertical tick. |
| `ranges` | `number[]` | Qualitative range boundaries on the scale (e.g. `[600000, 800000, 1000000]`). |
| `min` / `max` | `number` | Scale bounds. `min` defaults to `0`, or to the lowest of value, target and ranges when that is negative; the bar then grows from zero either way. `max` is derived from value/target/ranges when omitted. |
| `label` | `string` | Caption to the left of the bar (defaults to the title or value field). |
| `format` | `string` | Number format for the value + axis ticks. |

→ [`examples/bullet.json`](./examples/bullet.json)

### calendarHeatmap

A GitHub‑contributions‑style grid: one cell per day colored by a value on a sequential
scale, with weekday rows and month labels. Pass tidy `{ date, value }` rows — dates may
be `Date` objects or ISO strings (both coerce for the `temporal` field). Rows on the same
local day add up, and clicking a day selects all of them.

Up to a year of days is one strip. A longer range **stacks one block per calendar year**,
labeled with its year; cells shrink as years are added, and every day stays on the canvas.
Quiet years are drawn too, except runs of more than five without data (usually a stray or
placeholder date), which are skipped.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `date`, `color` | `date` → one cell per day; `color` is the numeric value driving the cell fill. |
| `encoding.color.scale` | `ScaleConfig` | `domain: [min, max]` pins the ends of the ramp. |
| `scheme` | `string` | Sequential or diverging ramp name for the value scale (default `teal`). |
| `legend` | `boolean \| LegendConfig` | Off by default. `true` draws the color ramp below the days (`position: 'top'` above them), named by `title`. |

→ [`examples/calendar-heatmap.json`](./examples/calendar-heatmap.json)

### waterfall

A cash‑flow / bridge chart: floating bars walk a running total across ordered `stage`s,
where each `value` is a **signed delta** (positive rises, negative falls). Mark a stage in
`totals` (or append one with `showTotal`) to draw an absolute bar from the baseline — it
shows the running total but does **not** advance it. Dashed connectors join each step to
the next. Renders to canvas (headless‑safe).

Each stage row keeps its own slot, including repeated stage labels. A missing
or non-finite delta, or cumulative numeric overflow, makes the running level
unknown: cumulative bars from that point onward and the generated grand total
are not drawn. The input and stage slots remain, and the report discloses
unrepresented rows. Unknown deltas are never silently treated as zero.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `stage`, `value` | `stage` → one bar per row (in data order); `value` is the **signed** change at that stage. |
| `encoding.value.scale` | `ScaleConfig` | `domain: [min, max]` zooms the level axis, e.g. to compare small steps between large totals. Bars are clipped to it, so a total no longer starts at zero. |
| `axes` | `AxesConfig` | `y.tickValues` and `y.ticks` set the level ticks, `x.labelAngle` the stage labels' rotation. |
| `totals` | `string[]` | Stage labels to draw as absolute running‑total bars from zero. |
| `showTotal` | `boolean` | Append a final bar summing every step (default `false`). |
| `totalLabel` | `string` | Label for the appended total bar (default `'Total'`). |
| `labels` | `boolean` | Show per‑bar value labels (default `true`). |
| `cornerRadius` | `number` | Bar corner radius in px (default `2`). |
| `increaseColor` / `decreaseColor` / `totalColor` | `string` | Override the up / down / total colors (default theme positive / negative / accent). |

→ [`examples/waterfall.json`](./examples/waterfall.json)

### slope

A slope graph — a minimal before/after chart: each `series` is a line joining its `y`
value across two (or a few) ordinal `x` positions, with **direct end labels** instead of a
legend, so change‑in‑rank and rise/fall read at a glance. Pass tidy `{ x, y, series }`
rows (one per series per x position). Renders to canvas (headless‑safe).

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `x`, `y`, `series` | `x` → the ordinal positions (typically two); `y` is the numeric value; `series` is one line each. |
| `colorByChange` | `boolean` | Color each line green/red by its net rise/fall instead of by series. |
| `labels` | `boolean` | Direct labels (series name + value) at each line's ends (default `true`). |
| `format` | `string` | Number format for the value labels and y‑axis. |

The value axis stays hidden while labels name the values; `axes.y.show: true` (or any
`axes.y.tickValues`) brings it in. `encoding.y.scale` sets its `domain`, `zero`, `reverse` and
`type: 'log'`, and `axes.x.labelAngle` turns long position names.

→ [`examples/slope.json`](./examples/slope.json)

### dumbbell

A dumbbell / connected‑dot plot: for each `category`, a dot per `group` placed on a shared
**horizontal** value axis and joined by a connector, so the gap between groups (before vs.
after, male vs. female) reads directly. Categories run down the y‑axis. Pass tidy
`{ category, value, group }` rows. Renders to canvas (headless‑safe).

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `category`, `value`, `group` | `category` → one band down the y‑axis; `value` → dot position on the x‑axis; `group` → one dot each (2+ levels), connected. |
| `sort` | `'ascending' \| 'descending' \| 'gap'` | Order the category rows (default: data order). `gap` sorts by dot spread. |
| `labels` | `boolean` | Value labels beside the dots (default `false`). |
| `format` | `string` | Number format for the value labels and x‑axis. |

`axes.x` configures the value axis along the bottom (`title`, `format`, `ticks`, `tickValues`,
`grid`, `show`) and `axes.y` the categories (`title`, `labels`, `show`; `grid: true` draws a
guide through each row). `encoding.value.scale` sets the value axis' `domain`, `zero`, `reverse`
and `type: 'log'`.

→ [`examples/dumbbell.json`](./examples/dumbbell.json)

### radar

A radar (spider) chart compares several measures at once: each `category` is a spoke
radiating clockwise from 12 o'clock, and each `series` is a closed polygon whose vertex
sits at its `value` along every spoke, so profiles (skills, product attributes, KPI
scorecards) and how series differ in shape read at a glance. Every spoke shares one
radial scale, so use comparable units (scores, percentages, normalized values). Pass tidy
`{ category, value, series? }` rows — one per series per spoke. The first usable value at a
series/spoke wins (repeats are disclosed, never summed), and a missing value breaks the
outline at its spoke instead of being drawn as zero. Renders to canvas (headless‑safe).

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `category`, `value` (+ optional `series`) | `category` → one spoke per distinct value, in first-seen order; `value` → distance from the center; `series` → one polygon each (a single polygon when omitted). |
| `min` | `number` | Value at the center (default `0`, or a round floor of the data when it goes negative). |
| `max` | `number` | Value at the rim (default: a round ceiling, so the rings land on readable values). Values outside `[min, max]` clamp to the center/rim; tooltips keep raw values. |
| `levels` | `number` (1–12) | Concentric gridline rings (default `4`). |
| `grid` | `'polygon' \| 'circle'` | Ring shape (default `'polygon'`; circles with fewer than three spokes). |
| `fill` | `boolean` | Translucent wash inside each polygon (default `true`). |
| `points` | `boolean` | Vertex markers (default `true`; an isolated value always keeps its marker). |
| `format` | `string` | Number format for the ring values and tooltips. |

→ [`examples/radar.json`](./examples/radar.json)

### gantt

A Gantt / timeline: one rounded bar per row spanning `start` → `end` on a shared time
axis, in one **lane per distinct `task`** (repeated tasks share a lane and draw several
bars). A row whose `end` equals its `start` is a **milestone diamond**. Color bars by
`group` (team, phase, status — with a legend) and shade each with its `progress` (0–1):
the completed share is full color over a lighter track of the same hue. Task names sit in
the left gutter over alternating lane bands; numeric `start`/`end` (or `type:
'quantitative'`) switch to a linear axis of abstract units. Labelled time rules and bands
(`annotations` with `axis: 'x'` — today, deadlines, freezes) get their own strip above the
lanes, and an annotated instant after the plan stays in view. Renders to canvas
(headless‑safe).

Rows with a missing or invalid `start`/`end`, or an `end` before its `start`, are skipped
and disclosed as unrepresented — never reordered, clipped or given a duration — and no
lane is invented for a task without a drawable row. Bars span the start instant to the
end instant (a bare date is local midnight). Hover shows start, end, duration, group and
progress with the bar in focus; clicking publishes a point selection on the `task` field.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `task`, `start`, `end` | `task` → one lane per distinct value; `start`/`end` are dates (ISO strings or `Date`) or numbers; optional `group` colors bars with a legend; optional `progress` shades the completed fraction (clamped to 0–1). |
| `sort` | `'data' \| 'start' \| 'end' \| 'duration'` | Lane order: first appearance (default), earliest start, earliest end, or longest total duration first. |
| `labels` | `boolean` | Bar labels where they fit (default `true`): inside the bar, else just past it, else omitted (disclosed). Beside the task axis they show the completed share or duration (`18d`) and a milestone's date; with `axes.y.show: false` they name the task. |
| `cornerRadius` | `number` | Bar corner radius in px (default `3`). |
| `annotations` | `Annotation[]` | `axis: 'x'` rules/bands on the time axis (e.g. `{ type: 'line', axis: 'x', value: '2025-04-07', label: 'Today' }`); `axis: 'y'` on task lanes by name. |

`axes.x.format` (or `encoding.start.format`) formats the time ticks, `axes.x.ticks` /
`tickValues` set their density, and `encoding.start.scale.domain` fixes the time window.

→ [`examples/gantt.json`](./examples/gantt.json)

### sunburst

A hierarchy as **concentric rings**: the innermost ring splits the total by the first of
`levels`, and each ring outward subdivides its parent's arc by the next level, so nested
part‑to‑whole reads from the center out. Arc angles are proportional to the summed
`value` (positive finite values only); a row whose deeper level is missing stops at its
last present level — parents are never invented. Each innermost category takes a palette
color and its descendants keep that hue, stepping toward the background ring by ring.
Arcs are named in place where a name fits (horizontally, along the ring, or along the
radius), the hole shows the formatted total, hover focuses an arc with its ancestors and
descendants, and a click publishes the arc's path as a point selection on
`levels.slice(0, depth + 1)`. Renders to canvas (headless‑safe).

| Field | Type | Notes |
| --- | --- | --- |
| `levels` | `string[]` | **Required.** Hierarchy fields from the innermost ring outward, e.g. `['region', 'country', 'product']`. |
| `encoding` | requires `value` | `value` is the positive measure summed at every level (arc angle). Its `title` captions the center total and tooltip. |
| `innerRadius` | `number` | Center hole as a fraction of the radius, `0`–`0.9` (default `0.32`); the hole shows the total. `0` draws pie‑like wedges and no total. |
| `labels` | `boolean` | Arc names where they fit (default `true`). A name that cannot keep half its text is omitted and reported; when an innermost name cannot be placed, the legend names the innermost categories instead. |
| `sort` | `'value' \| 'data'` | Sibling order: descending value (default) or first‑seen data order. |
| `format` | `string` | Number format for the center total and tooltip values (falls back to `encoding.value.format`). Unformatted totals group thousands and switch to SI when the full number cannot fit the hole. |
| `legend` | `boolean \| LegendConfig` | Lists the innermost categories. Unset, it appears only with `labels: false` or when an innermost name cannot be placed (the rings shrink to make room); `true` or an object forces it (`position` honored; otherwise right in landscape frames, bottom in portrait), and `false` hides it — dropped innermost names are then reported as required omissions. |

→ [`examples/sunburst.json`](./examples/sunburst.json)

### candlestick

Price action over time: one candle per row, a wick from the period's `low` to its `high`
and a body from `open` to `close`, colored by whether the period closed up
(`increaseColor`, default theme positive) or down (`decreaseColor`, default theme
negative). `style: 'ohlc'` draws classic OHLC bars instead — a high–low stem with the open
as a tick on the left and the close as a tick on the right. Pass tidy rows of
`{ x, open, high, low, close }`. Renders to canvas (headless‑safe).

The `x` field type picks the period axis: **temporal** lays candles on a time axis
(calendar gaps such as weekends stay visible); `type: 'ordinal'` spaces them evenly, one
slot per row, for a gap‑free trading‑session axis (pair it with a date `format` such as
`'%b %e'`); quantitative uses a linear axis. Bodies take ~70% of the smallest spacing between
periods (`encoding.x.scale.padding` sets the open share, default 0.3), from 1px up to 22px.
The price axis fits the data with a little padding — it is **not** forced to include zero.
`encoding.close.scale` changes that: `domain: [low, high]` pins it, `zero: true` extends it, and
`type: 'log'` gives equal percentage moves equal heights (prices at or below zero are then not
drawn, and reported).

Each row is one candle: repeated periods are drawn separately, never merged. A row whose
period or any price is missing or non‑finite is not drawn and is reported as unrepresented;
an inconsistent row (say `high` below `open`) is drawn to its true extremes and its raw values
appear in the tooltip — nothing is corrected or invented. Hover shows open/high/low/close and
the change (absolute and %), plus volume and averages when they are drawn; clicking publishes a
point selection on `x`. The legend names moving averages; `legend: true` adds Up / Down.

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `x`, `open`, `high`, `low`, `close` | `x` → the period (usually a date); one candle per row. |
| `encoding.volume` | `FieldDef` | Traded volume: a pane of bars under the prices, a fifth of the plot tall, on the same periods, in each candle's color and with its own small axis. Periods without a (nonnegative) volume have no bar. `title` captions the pane (default “Volume”) and `format` its labels. |
| `movingAverages` | `number[]` | Simple moving averages of the close, by how many periods each spans, e.g. `[20, 50]`. A line starts once that many periods are available; colors come from the `palette`. |
| `style` | `'candle'` \| `'ohlc'` | Filled candle bodies (default) or OHLC bars with open/close ticks. |
| `increaseColor` / `decreaseColor` | `string` | Colors for periods that closed up (close ≥ open) / down (default theme positive / negative). |
| `format` | `string` | Number format for prices — y‑axis labels and tooltip (`axes.y.format` overrides the axis). |
| `zoom` | `boolean` \| `ZoomConfig` | Zoom and pan through the periods; the price axis follows the ones in view. See [Zooming](#zooming-and-panning). |
| `annotations` | `Annotation[]` | Price levels (`axis: 'y'`, e.g. support/resistance bands) or dated events (`axis: 'x'`). |

→ [`examples/candlestick.json`](./examples/candlestick.json)

### bubbleMap

Proportional‑symbol map: one circle per row at its `longitude`/`latitude`, its **area**
proportional to `size`, optionally colored and labeled, over an optional GeoJSON basemap.
With a basemap the projection fits the map (so it stays put as data changes); without one
it fits the bubbles and draws a faint graticule. Larger bubbles paint first so small ones
stay visible, and a compact size key (nested reference circles on the map's own scale)
sits in the emptiest corner when there is room. Renders to canvas (headless‑safe).

| Field | Type | Notes |
| --- | --- | --- |
| `encoding` | requires `longitude`, `latitude` | Degrees (−180…180 / −90…90; any finite pair under `identity`). Rows with missing, non‑finite or out‑of‑range coordinates are omitted and counted in the render report — names are never geocoded. |
| `encoding.size` | `FieldDef` | Bubble area ∝ this nonnegative measure; the largest bubble gets `maxRadius` and zero is a small dot. `scale.domain: [0, max]` pins the value `maxRadius` stands for, so maps stay comparable. Non‑finite sizes are omitted; a negative size keeps only its location (a hollow ring). Omit for equal‑size dots. |
| `encoding.color` | `FieldDef` | Numeric ⇒ sequential or diverging `scheme` with a ramp legend, whose ends `scale.domain` pins (`scale.type: 'log'` and `reverse` work too) and a “No data” entry for bubbles without a value; otherwise the categorical `palette` with a legend. |
| `encoding.label` | `FieldDef` | Names a bubble in tooltips, on labeled bubbles and in click selections; also keys update morphs. |
| `geo` | `GeoFeatureCollection` | Optional basemap (`Polygon`/`MultiPolygon`), drawn as quiet land; the projection fits it and bubbles off the map are omitted and counted. Basemap positions outside ±90° latitude or ±360° longitude are ignored (0–360° basemaps work). |
| `projection` | `MapProjection` | `mercator` (default), `equirectangular`, `albers` (equal‑area conic fitted to the map's latitudes — the familiar United States shape), or `identity` (planar `[x, y]`). World basemaps are cut and centered as in a [`choropleth`](#choropleth), but reach on toward a pole where there are bubbles. |
| `scheme` | `string` | Sequential ramp for a numeric `color` (default `teal`). |
| `maxRadius` | `number` | Largest bubble radius in px (default ≈6% of the map's shorter side, 4–40px). |
| `labels` | `boolean` | Label the largest bubbles where they fit without covering other bubbles or labels (default `false`); the rest are reported as omitted optional labels. |

Hover focuses the topmost bubble under the pointer (tooltip: label, size, color,
coordinates); clicking publishes a point selection on `label` (else longitude + latitude).

→ [`examples/bubble-map.json`](./examples/bubble-map.json)

### radialBar

Category values as **arcs around a shared center**. In the default `radial` layout each
category gets its own concentric **track** (the first category outermost) and its arc sweeps
clockwise from 12 o'clock with a length proportional to `value / max` — progress rings. In the
`polar` layout each category gets an **equal‑angle wedge** whose **area** is proportional to
`value / max` (the radius grows with the square root) — a polar‑area / nightingale rose. Rows are
summed per `category` in first‑seen order; negative and non‑numeric values are never drawn (they
are disclosed as unrepresented rows), and a category at zero keeps its empty track. Values above
`max` fill their track and carry a small `»` chevron; the tooltip shows the true value and its
share of max. Labels name each arc at its start (radial, left of the 12 o'clock line) or around
the rim (polar, with values inside wedges that fit); when tracks get too thin, a legend names the
arcs instead. Renders to canvas (headless‑safe).

| Field | Type | Notes |
| --- | --- | --- |
| `encoding.category` | `FieldDef` | **Required.** One arc (radial) or wedge (polar) per category, in data order. |
| `encoding.value` | `FieldDef` | **Required.** Nonnegative measure, summed per category; its `title` labels the tooltip. |
| `layout` | `'radial' \| 'polar'` | `'radial'` (default): concentric progress tracks. `'polar'`: equal‑angle wedges sized by area. |
| `max` | `number` | Value of a full arc / full radius (default: the largest category total). Larger values fill their track and are flagged. |
| `sweep` | `number` | Largest arc in degrees for the radial layout, `30`–`360` (default `270`). Up to 270° labels sit in the empty quarter; full `360` rings are named by a legend. |
| `innerRadius` | `number` | Center hole as a fraction of the radius, `0`–`0.9` (default `0.25`). |
| `labels` | `boolean` | Category names and values (default `true`); dropped and disclosed when tracks are too thin, with a legend taking over. |
| `track` | `boolean` | Faint background track behind each arc — in the polar layout, the full‑radius slot behind each wedge (default `true`). |
| `format` | `string` | Number format for values (e.g. `.0%`); defaults to `encoding.value.format`. |
| `legend` | `boolean \| LegendConfig` | Shown automatically when labels can't name the arcs; `true` or an object forces it, `false` hides it. |

→ [`examples/radial-bar.json`](./examples/radial-bar.json)

---

## Slicers

Interactive controls that **publish a selection** instead of plotting marks. A slicer
reads one `field` and writes to a `param` (defaulting to the field name), so it
auto‑connects to any visual that filters/highlights on that param. Options and bounds
derive from the **unfiltered** data, so a slicer never hides its own choices. Slicers
render standalone (they're ordinary DOM widgets) and slot into a [dashboard](#dashboards)
like any other view. They share the [common slicer fields](#common-slicer-fields) below
plus their own.

#### Common slicer fields

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `field` | `string` | **required** | Column the slicer reads options/bounds from and filters on. |
| `param` | `string` | `field` | Param name to publish to (the wire other visuals consume). |
| `label` | `string` | `title`/`field` | Label shown above the control. |
| `as` | `'filter' \| 'highlight'` | `'filter'` | How views linked by a dashboard react: subset rows, or emphasize matches. |
| `cascade` | `boolean` | `false` | Offer only what the **other** active slicers leave (options, or bounds). The slicer's own selection never narrows it. Standalone, it cascades through its own `filter` clauses. |

Plus all [`BaseSpec`](#common-fields-basespec) chrome (`theme`, `title`, `sketch`, …).

Slicers always show the current value of their param, wherever it was set, and keep focus,
caret, scroll position and an open menu through updates. A selected value the data no
longer contains stays listed and checked, so an active filter can always be undone. In a
card one short row high, the label moves from above the control to beside it.

### dropdown

Choose one (single) or several (multi) of a field's distinct values. Emits a `set`.

| Field | Type | Notes |
| --- | --- | --- |
| `multiple` | `boolean` | Allow multiple values. Default `false` (single‑select). |
| `placeholder` | `string` | Shown when nothing is selected. |

### search

A debounced substring filter over a text field, insensitive to case and accents ("zoe"
finds "Zoë"). Emits a `text` selection (`contains`).

| Field | Type | Notes |
| --- | --- | --- |
| `placeholder` | `string` | Input placeholder. |
| `debounce` | `number` | Ms before publishing the query (default `200`). |

### list

A scrollable checkbox list of a field's distinct values (multi‑select). Emits a `set`.

| Field | Type | Notes |
| --- | --- | --- |
| `selectAll` | `boolean` | Show the "Select all" / "Clear" row (default `true`). |
| `searchThreshold` | `number` | Show a search‑within box once options exceed this (default `8`). |

### range

A numeric min/max range over a quantitative field (dual‑thumb slider). Emits a `range`.

| Field | Type | Notes |
| --- | --- | --- |
| `min` / `max` | `number` | Bounds; default to the data min/max of `field`. |
| `step` | `number` | Thumb step; defaults to a fraction of the range. |
| `format` | `string` | Number [format hint](#format-mini-language) for value labels. |

### dateRange

A temporal min/max range over a date field, with relative presets. Emits a `range`.

| Field | Type | Notes |
| --- | --- | --- |
| `presets` | `boolean` | Show relative presets (last 7/30/90 days, counting the latest date in the data; all) where the height allows. Default `true`. |
| `format` | `string` | Date [format hint](#format-mini-language) for value labels. |

→ [`examples/slicer-dropdown.json`](./examples/slicer-dropdown.json)

---

## Interactivity (selection · highlight · filter)

The unit of interactivity is a **selection** — a named, JSON‑serializable value a
visual *publishes* and others *consume*. Selections are plain data (no callbacks), so
specs still round‑trip through `JSON.stringify`. Inspired by Vega‑Lite params, pared
down to point/interval definitions and four resolved value shapes.

**Publish — `params`.** A `SelectionParam` names a selection a visual writes when the
user clicks a mark, brushes, or changes a slicer:

```jsonc
"params": [{
  "name": "pick",
  "select": {
    "type": "point",        // 'point' (discrete picks) | 'interval' (a range)
    "on": "click",          // 'click' (default) | 'hover'
    "fields": ["region"],   // identity fields; default = the chart's key channel(s)
    "toggle": true,         // click to add/remove (default true for click)
    "empty": "all"          // empty selection ⇒ match all (default) | none
  },
  "value": { "kind": "set", "field": "region", "values": ["West"] }   // optional start value
}]
```

`fields` decides what a click means. Fewer fields than the chart encodes widen it (a point
of the West line selects all of West); a field the chart doesn't encode is read from the
rows under the mark. One click updates every `point` param of a chart. With `empty:"none"`,
views filtered by the param stay empty until something is picked. `value` applies once:
clearing it sticks, also through later updates.

**Consume — `highlight` & `filter`.** `highlight: { param }` emphasizes rows matching a
param and dims the rest (per‑mark, ~22% dim alpha); an array unions several sources.
`filter` subsets rows to those matching **every** clause (logical AND). Each clause is a
named param or a literal predicate:

| Clause | Shape | Meaning |
| --- | --- | --- |
| param | `{ "param": "region" }` | Match the param's current value. |
| equals | `{ "field": "region", "equals": "West" }` | `field === value`. |
| oneOf | `{ "field": "region", "oneOf": ["West","East"] }` | Membership. |
| range | `{ "field": "sales", "range": [100, 500] }` | Inclusive numeric/temporal span. |
| contains | `{ "field": "product", "contains": "wid" }` | Substring, insensitive to case and accents. |

**Resolved value shapes** (`SelectionValue` — what `getSelection` returns and
`setSelection` accepts):

| `kind` | Shape | Emitted by |
| --- | --- | --- |
| `point` | `{ kind, fields, tuples }` | clicking marks |
| `set` | `{ kind, field, values }` | `dropdown`, `list` |
| `range` | `{ kind, field, min?, max?, maxExclusive? }` | `range`, `dateRange`, brushing, clicking a `histogram` bar (`maxExclusive: true` leaves `max` itself out, since it belongs to the next bar) |
| `text` | `{ kind, field, query }` | `search` |

To link **independently rendered** charts, pass a shared store:

```ts
import { render, createSelectionStore } from 'graphein';
const store = createSelectionStore();
render('#a', specA, { store });   // a publishes `params`
render('#b', specB, { store });   // b consumes via `highlight`/`filter`
```

### Brushing and hovering

What `params[0].select` says decides how a chart is selected on:

- **`type: 'point'`** — click a mark. With `on: 'hover'`, the mark under the pointer is
  selected while it stays there, which suits highlighting the same thing in other charts.
- **`type: 'interval'`** (`line`, `area`, `bar`, `box`, `violin`, `scatter`, `combo`, `histogram`,
  `candlestick`) — drag across the plot. On a
  continuous axis the result is a `range` of the x field; over categories it is a `set` of
  those the brush covers, and on a histogram a range of whole bins. Drag the brush to move
  it, its edges to resize it, and click to clear it. Name the y field in `fields` to brush
  along the value axis instead.

Linked charts follow while the brush moves:

```ts
render('#timeline', { type: 'area', data, encoding,
  params: [{ name: 'window', select: { type: 'interval' } }] }, { store });
render('#by-region', { type: 'bar', data, encoding: { /* … */ }, filter: [{ param: 'window' }] }, { store });
```

### Zooming and panning

`zoom: boolean | ZoomConfig` lets readers explore a `line`, `area`, `scatter` or
`candlestick` along a continuous x-axis (or a candlestick's evenly spaced sessions): scroll or pinch to zoom at the pointer, drag to pan (Shift+drag when the
chart also has a brush), double-click or "Reset zoom" to see everything again. Zooming in
brings back full detail from a decimated series. Once fully zoomed out, scrolling moves the
page as usual.

| `ZoomConfig` | Type | Default | Notes |
| --- | --- | --- | --- |
| `fitY` | `boolean` | `false` (`true` for `candlestick`) | Rescale the y-axis to the rows in view. |
| `wheel` | `boolean` | `true` | Zoom on scroll. Pinching always works. |
| `param` | `string` | — | Publish the visible range as a selection, and follow it. |

With a `param`, charts zoom together, and a brush publishing the same param makes an
overview with a detail view. Either side moves the other:

```ts
render('#overview', { type: 'area', data, encoding, params: [{ name: 'window', select: { type: 'interval' } }] }, { store });
render('#detail', { type: 'line', data, encoding, zoom: { param: 'window', fitY: true } }, { store });
```

`chart.zoomTo([from, to])` does the same from code; `chart.zoomTo(null)` shows everything.
Reports count rows out of view as `evidence.data.deferredRows`, not as missing.

---

## Dashboards

A `dashboard` is the single‑JSON, agent‑facing layer that composes charts and slicers
into one cross‑interacting page. It owns a shared dataset and selection store, lays
views out on a responsive grid, and **auto‑wires** cross‑interaction. Validated by
`validateSpec`; rendered with `renderDashboard`.

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `type` | `'dashboard'` | — | Discriminator. |
| `data` | `Datum[]` | — | Shared dataset; views without their own `data` inherit it. |
| `transform` | `Transform[]` | — | [Steps](#transforms) applied to the shared `data` before any view reads it. |
| `views` | `DashboardView[]` | **required** | The placed charts/slicers. |
| `layout` | `DashboardLayout` | see below | Grid sizing + responsive behavior. |
| `interactions` | `'auto' \| 'none' \| InteractionLink[]` | `'auto'` | Cross‑interaction policy. |
| `params` | `SelectionParam[]` | — | Dashboard‑level selections (e.g. seeded initial values). |
| `filterBar` | `boolean` | `false` | Row under the header with a removable chip per active selection ("Region: West, East", "Sales: 10 – 50") and "Clear all". Hidden while nothing is selected. Static exports list the selections they were seeded with. |
| `subtitle` | `string` | — | Muted line shown under the title in the page header. |
| `dimensions` | `Dimensions` | container width, content height | Page size. With a `height`, a taller page scrolls inside it. |
| `theme` `title` `background` | — | — | Page chrome; `theme` cascades to every view. |
| `locale` | `string \| { tag?, words? }` | English | Language of every view without its own, and of the filter bar. |

**`DashboardLayout`** — `{ cols?, rowHeight?, gap?, breakpoints?, navigators?, sections?, preset?, maxWidth?, density?, padding? }`:

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `cols` | `number` | `12` | Grid columns at full width. |
| `rowHeight` | `number` | `96` | Height of one grid row (px). |
| `gap` | `number` | `14` | Gap between cells (px). |
| `breakpoints` | `{ maxWidth, cols }[]` | `[{600,1},{960,6}]` | Responsive column counts: when narrower than a breakpoint's `maxWidth`, the grid switches to its `cols` and tiles reflow (DataZen‑style). Smallest match wins. |
| `navigators` | `'top' \| 'inline'` | `'top'` | `top`: compact slicers (`dropdown`/`search`/`range`/`dateRange`) form a navigator strip above the grid (a BI filter bar); `inline`: every slicer is placed in the grid like a chart. |
| `sections` | `DashboardSection[]` | — | Stack multiple section grids with header bands; views omitted from all sections render in an implicit trailing section. |
| `preset` | `'auto' \| 'kpi-first' \| 'sidebar'` | `'auto'` | Auto-arrange unplaced views. Explicit `x`/`y`/`w`/`h` placement always wins. |
| `maxWidth` | `number` | — | Constrain and center the dashboard page. |
| `density` | `'compact' \| 'standard' \| 'comfortable'` | `'standard'` | Applies spacing/row-height presets before explicit `gap`/`rowHeight` overrides. |
| `padding` | `number` | derived from `gap` | Page padding in px. |

**`DashboardSection`**:

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `id` | `string` | — | Optional stable id for the section. |
| `title` / `subtitle` | `string` | — | Header band copy above the section grid. |
| `views` | `string[]` | **required** | View ids in this section; each id may appear in only one section. |
| `cols` | `number` | layout `cols` | Section-specific columns. |
| `rowHeight` | `number` | layout `rowHeight` | Section-specific row height. |
| `background` | `string` | transparent | Header band tint. |
| `collapsed` | `boolean` | `false` | Start with the body hidden behind a clickable header. |

**`DashboardView`** — `{ id, spec, x?, y?, w?, h?, title?, subtitle?, frame?, background?, accent?, padding?, responsive?, interact? }`.
`id` is unique within the dashboard (used for layout + link references). `spec` is any
chart or slicer spec (inherits the dashboard's `data` when it has none). `x`/`y` are
1‑based grid placement (omit to auto‑flow); `w`/`h` are column/row spans (sensible
per‑type defaults).

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `title` / `subtitle` | `string` | — | Card header drawn by the dashboard. When present, Graphein suppresses the inner chart `title` to avoid duplicate headings. |
| `frame` | `boolean` | `true` | Draw the framed card chrome. Set `false` for frameless tiles. |
| `background` | `string` | theme surface | Card background, also behind the chart. When the inherited theme's text would be hard to read on it, the card switches to the theme's dark (or light) counterpart. A view's own `spec.theme` styles its card too. |
| `accent` | `string` | — | Solid left accent bar color. |
| `padding` | `'none' \| 'standard'` | `'standard'` | Use `'none'` for flush tables/maps. |
| `responsive` | `{ maxWidth, w?, h?, hidden? }[]` | — | Per-view span overrides at section/dashboard widths; smallest matching `maxWidth` wins. |
| `interact` | `'auto' \| 'none' \| 'source' \| 'target'` | `'auto'` | Role in auto cross-interaction. `'none'` = inert (never drives or reacts); `'source'` = drives filters but is never filtered/dimmed itself; `'target'` = reacts to others but never drives. |

**`interactions: 'auto'`** (Power BI semantics):

- **Slicers filter the whole page** — every non‑slicer view whose data contains the
  field is subset by the slicer (a KPI, a table, a chart that inherits the dashboard
  data). A filter on a column a view's data doesn't contain is **ignored for that view**,
  not blanked — so a pre‑aggregated view only reacts to the dimensions it carries.
  A slicer with `as:'highlight'` highlights instead, and one with `cascade:true` is itself
  narrowed by the other slicers.
- **Clicks cross‑filter** — clicking a chart mark, a table row or a matrix cell subsets
  rows in every other view (like a slicer); the clicked view emphasizes its own pick
  instead of hiding the rest. Every chart type takes part except the single values `kpi`,
  `gauge` and `bullet`, and small multiples (`facet`).
- **Interactive legends cross‑filter** — hiding a series hides its rows page‑wide.
- **Nothing filters itself** — a view ignores filters on a param it publishes, so whatever
  undoes the selection stays in reach.

**Explicit links** replace auto‑wiring with an array of `InteractionLink`:

| Field | Type | Notes |
| --- | --- | --- |
| `source` | `string` | View id whose selection drives the interaction. |
| `target` | `string \| string[] \| '*'` | Target view id(s), or `'*'` for every other view. |
| `as` | `'highlight' \| 'filter' \| 'none'` | How targets react. Default: a slicer's own `as`, `'highlight'` for clicks, `'filter'` for an interactive legend. |
| `fields` | `string[]` | Fields a click selects by; defaults to the source's key field(s). May name columns the source doesn't encode. |

`validateSpec` warns about links that can't do anything: a source with nothing to click, a
view filtering itself, or a slicer target without `cascade`.

```jsonc
"interactions": [
  { "source": "region", "target": "*", "as": "filter" },
  { "source": "byRegion", "target": ["trend"], "as": "highlight", "fields": ["region"] }
]
```

`renderDashboard(target, spec, options?)` returns a **`DashboardInstance`**:
`update(next)`, `resize()`, `destroy()`, `spec`, plus the
[selection API](#selections--dashboards) (`getSelection` / `setSelection` / `clearSelection` /
`on('selectionchange', …)` / `off`) and `views` (the mounted chart instances, in view order).
Updates that change only data, wording or view specs keep the mounted views. Views in a
collapsed section, or hidden at the current width, don't draw until they are shown.

→ [`examples/dashboard.json`](./examples/dashboard.json)

---

## Conditional formatting

Used by `table` columns and `matrix` values.

```jsonc
// In‑cell horizontal bar sized by value; zero-baseline bars diverge for negatives
{ "type": "bar", "color": "#0d9488", "negativeColor": "#dc2626", "baseline": "zero" }

// Background or text color scale
{ "type": "colorScale", "scheme": "teal", "domain": [0, 1], "target": "background" }

// Unicode icon set (no icon fonts)
{ "type": "icon", "set": "arrows", "position": "left" }

// First matching rule wins
{ "type": "rules", "rules": [{ "when": "lt", "value": 0, "color": "#dc2626", "weight": "bold" }] }
```

| Field | Type | Applies to | Notes |
| --- | --- | --- | --- |
| `type` | `'bar' \| 'colorScale' \| 'icon' \| 'rules'` | all | Selects the style. |
| `domain` | `[number, number]` | `bar`, `colorScale` | Value range; inferred from the column when omitted. |
| `color`, `negativeColor`, `baseline`, `showValue` | strings/boolean | `bar` | Bar fill, diverging negative fill, zero/min baseline, and value overlay toggle. |
| `scheme`, `midpoint`, `diverging`, `target` | mixed | `colorScale` | Sequential/diverging ramp controls; `target:'text'` colors text instead of background. |
| `set`, `rules`, `position` | mixed | `icon` | Built-ins: `arrows`, `triangles`, `dots`, `trafficLights`; rules override thresholds. |
| `rules` | `ValueRule[]` | `rules` | `when`: `gt`, `gte`, `lt`, `lte`, `eq`, `ne`, `between`; `between` is inclusive and needs `to`. |

Icon glyphs are Unicode: arrows `▲ ▬ ▼`, triangles `▲ ▼`, dots/traffic lights `●` with green/amber/red tones.

- **Bars sit beside their value**, in a lane shared by the whole column so lengths
  compare; very narrow columns draw a translucent bar under the text instead. An
  inferred domain includes zero (bar length ∝ value); mixed-sign columns diverge
  from a zero line. `baseline:'min'` restores a min-anchored range.
- **Color scales** keep the author's hue: `diverging:true` (or a `midpoint`) with a
  sequential scheme such as `teal` runs red → neutral → teal; named diverging schemes
  (`redblue`, `bluered`, `spectral`) are used as-is. On dark themes, ramps whose
  neutral end is near-white are lightness-mirrored so low values sink into the
  background and high values glow; cell text picks a 4.5:1 ink automatically, and
  `target:'text'` colors are nudged to 4.5:1 against the background.

---

## Themes

An explicit top-level `palette:[]` is a structural validation error requiring a
caller decision, never an automatic replacement. Malformed palette shapes and
invalid/non-finite color entries produce path-pointed errors. Named and omitted
palettes retain their existing behavior. An empty `theme.color.palette` retains
the theme sanitizer's historical fallback but emits `empty-theme-palette`
(`warning`, `requiresDecision:true`, no automatic fix), including in dashboards
and their child specs.

`theme` is either a built‑in name (`'light'` / `'dark'`) or a partial override
with an optional `base`:

```jsonc
"theme": { "base": "dark", "color": { "accent": "#2dd4bf" } }
```

Overridable token groups: `color` (`background`, `surface`, `text`, `textMuted`,
`axis`, `grid`, `border`, `accent`, `palette[]`, `positive`, `negative`),
`font`, `spacing`, `radius`, `stroke`. The default categorical `palette` is a
vibrant, accessibility‑tuned 10‑color set that reads well on light and dark. For
one chart, prefer top-level `palette: 'colorblind'` (or `'bright'`, `'muted'`, or
an explicit `string[]`) instead of overriding theme tokens.
`ThemeInput` accepts typed nested partial overrides, so changing `color.accent` or
`font.family` does not require copying the rest of that token group. Shared compact
chart chrome tightens spacing/allocation while retaining font sizes.

**Colors** may be written as any CSS name (`steelblue`), hex, `rgb()`, `hsl()`, `oklch()`
or `oklab()`, with commas or spaces, `/ alpha`, and angles in `deg`, `rad`, `grad` or
`turn`. Validation warns about a color it cannot read.

---

## Format mini‑language

A small, dependency‑free subset of d3‑format (numbers) plus strftime‑style dates.
Without a format, quantities get thousands separators and keep the decimals they are
written with, up to four; computed values stop at five digits. Labels, headline values and
summaries round further (`27.35`, `260,750`), and the numbers of a table column share their
decimals. Tiny nonzero values stay visible, in scientific notation when needed. Explicit
formats remain authoritative. An explicit numeric format also applies to numeric strings; without
a format, strings (including leading-zero identifiers) remain unchanged.

**Numbers** — grammar `[sign][currency][,][.precision][~][type][unit]`:

| Hint | Input | Output |
| --- | --- | --- |
| `,d` | `1234567` | `1,234,567` |
| `.1f` | `3.14159` | `3.1` |
| `.0%` | `0.42` | `42%` |
| `$,.0f` | `5230` | `$5,230` |
| `€,.2f` | `5230` | `€5,230.00` |
| `+.1f` | `2.5` | `+2.5` |
| `(,.0f` | `-1200` | `(1,200)` |
| `.2~f` | `1.5` | `1.5` |
| `.1s` | `1200` | `1.2k` |
| `.2e` | `12300` | `1.23e+4` |
| `.3g` | `12345` | `12300` |
| `.1f ms` | `12.34` | `12.3 ms` |
| `.1fx` | `2.5` | `2.5x` |
| `$,.0fK` | `1145` | `$1,145K` |

- **sign**: `+` marks values that are not negative; `(` puts negatives in parentheses.
- **currency**: any currency symbol, with letters if needed (`US$`, `R$`).
- **type**: `d` whole number, `f` fixed, `%` percent, `s` SI suffix, `e` scientific,
  `g` significant digits. `~` drops trailing zeros.
- **unit**: text after the type is kept as it is. It labels the number and does not scale it:
  `.0fK` is for values already in thousands, `.0s` turns 1145 into `1k`.
  `%` as a type multiplies by 100; as a unit (`.1f%`) it only labels the number.

Spreadsheet pictures work too: `0`, `0.00`, `#,##0`, `$0,0.00`, `0.0%`, `0.0a`, `#,##0 "kg"`.

**Dates** — a hint with `%` followed by a letter is a date pattern. Tokens:
`%Y` (2024), `%y` (24), `%q` (quarter, 1–4), `%m` (01), `%d` (01), `%e` (1),
`%B`/`%b` (January/Jan), `%A`/`%a` (Monday/Mon), `%u` (1–7 from Monday), `%V` (ISO
week), `%j` (day of year), `%H` (00‑23), `%I` (01‑12), `%M`, `%S`, `%L` (ms),
`%p` (AM/PM), `%F` (2024-01-02), `%T` (14:30:00), `%%` (literal `%`). `-` drops the
padding: `%-d`, `%-m`, `%-I`. Example: `%b %e, %Y` → `Jan 2, 2024`. A four-digit number
formatted with `%Y` is a year.

A format applies to category labels as well: `%b %Y` turns the category `"2024-01"` into
`Jan 2024`. Validation warns about a hint that is neither form.

---

## Languages (`locale`)

Charts speak English unless `locale` names another language by its tag. Formats stay the
same; the language decides how they read:

```json
{ "type": "bar", "locale": "de-DE", "encoding": { "x": { "field": "month", "format": "%b %Y" }, "y": { "field": "revenue", "format": "€,.2f" } } }
```

| | Omitted | `de-DE` | `fr-FR` | `ja-JP` |
| --- | --- | --- | --- | --- |
| `€,.2f` | `€1,234.50` | `1.234,50 €` | `1 234,50 €` | `€1,234.50` |
| `.1%` | `42.6%` | `42,6 %` | `42,6 %` | `42.6%` |
| `.1s` | `12.3M` | `12,3 Mio.` | `12,3 M` | `1234.6万` |
| `%b %e, %Y` | `Jan 5, 2024` | `5. Jan. 2024` | `5 janv. 2024` | `2024年1月5日` |
| `%A` | `Friday` | `Freitag` | `vendredi` | `金曜日` |

- It applies to everything a chart formats: axes, labels, tooltips, tables, slicers and
  automatic dates. Text also sorts by the language's alphabet.
- A date pattern with a month or weekday name takes the language's order. An all-numeric
  one (`%d/%m/%Y`) is written exactly as given.
- `timeUnit` names (`monthName`, `weekday`) are produced in the language, so a literal
  `filter` on them has to use it too.
- The language data is the browser's or Node's own (`Intl`), so nothing is downloaded.
- `summarize()` and the automatic alt text stay in English, numbers included. Set
  `description` to replace the alt text.

`words` translates what charts write themselves, by its English text. Keep the `{…}`
placeholders. Titles, labels and data are yours, so write those in the language directly.

```json
{ "locale": { "tag": "de-DE", "words": { "Total": "Gesamt", "No data": "Keine Daten", "+{n} more": "+{n} weitere" } } }
```

<!-- generated:built-in-words:start -->
`No data` · `No values` · `No positive values` · `(blank)` · `true` · `false` · `{n} rows` · `+{n} more` · `+{n} more rows` · `+{n} more columns` · `Total` · `Grand Total` · `Value` · `Count` · `Density` · `Share` · `Change` · `Rows` · `% of total` · `% of max` · `% of {name}` · `vs previous` · `vs first` · `Running total` · `Actual` · `Target` · `Prior period` · `Gap` · `Location` · `{n}-point average` · `Max` · `Q3` · `Median` · `Q1` · `Min` · `Outliers` · `Date` · `Start` · `End` · `Duration` · `Progress` · `Open` · `High` · `Low` · `Close` · `Volume` · `Up` · `Down` · `In` · `Out` · `{in} in, {out} out` · `Links` · `Linked to` · `Ungrouped` · `All` · `Any` · `From` · `To` · `Last {n}d` · `{n} selected` · `No matches` · `Filter…` · `Search {name}…` · `Select all` · `Clear` · `Clear all` · `Reset zoom` · `Clear selection` · `Active filters` · `Remove filter {name}` · `Filter {name} options` · `Expand {name}` · `Collapse {name}` · `Resize {name}`
<!-- generated:built-in-words:end -->

---

## Enumerations

| Name | Values |
| --- | --- |
| `ChartType` | `line`, `area`, `bar`, `scatter`, `combo`, `histogram`, `pie`, `funnel`, `heatmap`, `kpi`, `treemap`, `gauge`, `bullet`, `calendarHeatmap`, `waterfall`, `slope`, `dumbbell`, `table`, `matrix`, `box`, `violin`, `sankey`, `network`, `choropleth`, `radar`, `gantt`, `sunburst`, `candlestick`, `bubbleMap`, `radialBar`, `dropdown`, `search`, `list`, `range`, `dateRange` |
| `SlicerType` | `dropdown`, `search`, `list`, `range`, `dateRange` |
| `SelectionKind` | `point`, `set`, `range`, `text` |
| `FieldType` | `quantitative`, `temporal`, `ordinal`, `nominal` |
| `AggOp` | `sum`, `mean`, `avg`, `min`, `max`, `range`, `count`, `countDistinct`, `median`, `mode`, `stdev`, `variance`, `p10`, `p25`, `p75`, `p90`, `p95`, `p99`, `first`, `last` |
| `TimeUnit` | `year`, `quarter`, `month`, `week`, `day`, `hour`, `minute`, `second`, `quarterName`, `monthName`, `weekday`, `dayOfMonth`, `hourOfDay` |
| `ScaleType` | `linear`, `log`, `sqrt`, `pow`, `symlog`, `time`, `band`, `point` |
| `CurveType` | `linear`, `monotone`, `step`, `stepBefore`, `stepAfter`, `catmullRom` |
| `MapProjection` | `mercator`, `equirectangular`, `albers`, `identity` |
| Sequential schemes | `blues`, `teal`, `viridis`, `magma`, `greys`. On a dark theme, those that run from light to dark turn around, so that more always stands out more. |
| Diverging schemes | `redBlue`, `spectral`, `blueRed` |
| `LegendPosition` | `top`, `right`, `bottom`, `left` |

---

## Runtime API

```ts
import { render } from 'graphein';

const chart = render(target, spec); // target: HTMLElement | CSS selector string
chart.update(nextSpec);             // re-render with new data/config
chart.append(rows, { maxRows });    // add rows from a live feed
chart.zoomTo([from, to]);           // show part of a zoomable x-axis (null for all of it)
chart.toSVG(); chart.toCSV();       // the chart as an SVG document, its rows as CSV
await chart.toPNG({ scale: 2 });    // the chart as a PNG Blob
chart.resize(width?, height?);      // re-measure (or force explicit dims) and redraw
chart.destroy();                    // tear down DOM, observers, listeners
chart.spec;                         // the currently rendered spec (readonly)
```

`render()` returns a **`ChartInstance`**. With responsive `dimensions` (the
default), the chart tracks its container via `ResizeObserver`. When a render
settles, Graphein sets `data-graphein-ready="true"` on the surface root and increments
`window.__GRAPHEIN_READY` — handy for screenshot/automation tooling to wait on.

### Live data

`chart.append(rows, { maxRows })` adds rows to the end of the data. Calls in quick
succession are drawn together once per frame, so it is safe to append every message as it
arrives; `maxRows` keeps the latest rows and drops older ones. A slow feed glides to each
new state, a fast one redraws directly. A chart zoomed to the end of its axis keeps
following the newest rows, and one zoomed elsewhere holds still.

```ts
socket.onmessage = (event) => chart.append(JSON.parse(event.data), { maxRows: 5000 });
```

### Exporting

| Call | Gives | Needs |
| --- | --- | --- |
| `chart.toSVG({ width?, height?, idPrefix? })` | SVG document of the chart as it is now, with its selections and zoom | a mounted chart |
| `chart.toPNG({ width?, height?, scale? })` | `Promise<Blob>` of the same picture | a mounted chart |
| `chart.toCSV()` | The rows on screen, after transforms and filters | a mounted chart |
| `renderToSVG(spec, { width?, height?, idPrefix? })` | `{ svg, report }` for any chart or dashboard | nothing: no DOM, no canvas |
| `toCSV(rows, columns?)` | Any rows as CSV (RFC 4180) | nothing |

SVG keeps text as text in the theme's font family, and is titled and described for
assistive technology. Fonts are not embedded. Set `idPrefix` when several SVGs are inlined
on one page. `@graphein/node` has its own `renderToSVG`, which measures with real fonts so
the layout matches its PNGs, and `@graphein/react/static` has `<StaticChart>` for server
components.

### Validation & linting

```ts
import { validateSpec, lintSpec } from 'graphein';

const { valid, errors, warnings } = validateSpec(spec);
```

`validateSpec(spec)` returns `{ valid, errors, warnings }`. Each item is a
`ValidationError` `{ path, message, rule?, severity?, fix?, fixLevel?, suggestion? }`:

- **`errors`** are structural problems (missing channel, unknown option value, wrong
  type of value). Fix every one — `valid` is `false` while any remain.
- **`warnings`** include **dataviz lint** findings: best-practice advice that never
  blocks rendering. Lint findings carry a stable `rule` id and a `severity`
  (`'warning'` | `'info'`) so you can recognize or suppress a specific one.
- **`fix`** — when the right correction is unambiguous (a misspelled chart `type`
  or enum value, a temporal-looking field typed as a category), the error carries
  a list of **JSON Patch** (RFC 6902) ops that resolve it. Apply them directly
  instead of regenerating, or let [`repairSpec`](#self-repairing-specs) do it.
  `fixLevel: 'data'` marks a fix that reads intent from the data; only
  `repairSpec(spec, { level: 'data' })` applies it.
- **`suggestion`** — `{ kind, candidates }` "did you mean" hints (nearest first)
  for an unrecognized `type`, enum, property, or field name. Suggestions are advisory;
  only the unambiguous ones also come with a `fix`.

**Unknown properties are warnings.** They have no effect, so a misspelled or borrowed
option would otherwise be lost without a trace. Every object in a spec is checked
against the TypeScript types, and names from other libraries are translated:
`stacked` → `stack`, `horizontal: true` → `orientation: 'horizontal'`, `smooth` →
`curve: 'monotone'`, `colour` → `color`, `groupBy` → `groupby`, top-level `x`/`y` →
`encoding`, `width`/`height` → `dimensions`, `xAxis` → `axes.x`, axis `min`/`max` →
`scale.domain`. The same goes for values (`desc` → `descending`, `std` → `stdev`) and
chart types (`column` → `bar`, `donut` → `pie` with `donut: true`, `map` → `choropleth`
or `bubbleMap`). A bare field name (`"x": "month"`) is an error whose fix writes the
definition.

`lintSpec(spec)` runs just the lint rules (also reachable via `validateSpec`
warnings). Current rules:

| `rule` | Fires when |
| --- | --- |
| `temporal-typed-as-categorical` | a date‑like field on a line, area or scatter axis is typed `nominal`/`ordinal` (set `type:"temporal"`). |
| `year-typed-as-temporal` | a field of year numbers is typed `temporal`, which reads them as milliseconds since 1970. |
| `aggregate-ignored` | a channel has `aggregate` on a histogram, box or violin chart, or on only some layers of a combo. |
| `pie-too-many-slices` | a pie/donut has more than 7 slices. |
| `too-many-series` | a `series`/`color` field has more than 12 distinct values. |
| `bar-nonzero-baseline` | a bar's `y` scale disables zero (`zero:false`) or starts above 0. |
| `waterfall-total-differs` | a stage in `totals` has a value of its own that the steps before it don't add up to. |
| `network-ungrouped-nodes` | a network has a `group`, and nodes that are only ever a `target` get none. |
| `log-nonpositive-data` | a `log` axis covers data with values ≤ 0. |
| `high-cardinality-axis` | a discrete `x`/`y` axis has more than 50 categories. |

Lint rules evaluate the **post‑`transform`** data, so cardinality reflects what
actually renders.

`validateSpec` also emits a structural **`log-scale-nonpositive-domain`** warning
(severity `'warning'`, carrying a `fix`) when an explicit log‑axis `scale.domain`
includes a value ≤ 0 — a domain that has no logarithm. The `fix` removes the bad
`domain` so the runtime can derive a strictly positive one from the data;
[`repairSpec`](#self-repairing-specs) applies it automatically.

### Self-repairing specs

```ts
import { repairSpec } from 'graphein';

const { spec, applied, remaining } = repairSpec(brokenSpec);
// spec      → a corrected copy (input is never mutated)
// applied   → the JsonPatchOp[] that were applied, in order
// remaining → structural errors still unresolved (empty ⇒ the spec is now valid)
```

`repairSpec(spec)` applies every **safe, unambiguous** `fix` that `validateSpec`
attaches, then re-validates — iterating, because one fix can unlock another (e.g.
correcting `type` changes which channels are required). It only applies fixes the
validator is confident about; genuinely ambiguous problems (a missing channel
with no obvious field, a far-from-anything type) are left in `remaining` for you
to resolve. This turns the common agent mistakes — a typo'd chart type, a
misspelled aggregate `op`, an option name from another library — into a one-step
correction rather than a full regenerate. Fixes for warnings count too, so `draft()`
repairs a valid spec that carries a misnamed option.

A correction is only automatic when it cannot plausibly be something else: names must
share their first letter and any digits and have no equally close rival, and a known
meaning always beats a similar spelling. `repairSpec(spec, { level: 'data' })` also uses
the rows: it corrects field names and adds a missing `type` or `encoding`, each only
when the data leaves one choice.

You can also apply fixes yourself with the exported JSON Patch helpers
`applyPatch(doc, ops)` and `toPointer(dottedPath)`.

### Specs from other libraries

A spec written for Vega-Lite, Chart.js, Plotly, ECharts or Highcharts is recognized by
its shape. `validateSpec` reports it as a single error at path `''`. `repairSpec`,
`draft` and the MCP tools translate it first, also as a view of a dashboard, and record
that as one `replace` whose rationale names what was lost. `translateSpec` does only that:

```ts
import { translateSpec } from 'graphein';

const translation = translateSpec({
  mark: 'bar', data: { values: rows },
  encoding: { y: { field: 'region', sort: '-x' }, x: { aggregate: 'sum', field: 'sales' }, tooltip: { field: 'cost' } },
});
// from    → 'Vega-Lite'
// spec    → { type: 'bar', data: rows, orientation: 'horizontal', sort: 'descending',
//             encoding: { x: { field: 'region' }, y: { field: 'sales', aggregate: 'sum' } } }
// dropped → ['encoding.tooltip'], settings without a counterpart by their path in the original
```

It returns `null` for anything else, and when there is nothing in a spec that Graphein can
draw. The input is never changed and no function in it is ever called.

| Library | Translated | Not translated |
| --- | --- | --- |
| **Vega-Lite** | All marks except `geoshape` and `image`; selections, transforms and expressions; layers as one chart with labels, annotations, bands or a trendline, or as a `combo`; facets; concatenated and repeated views as a dashboard | Rows behind `data.url` (`data` stays empty), `sample`, tooltips, `shape`, `strokeDash`, `config` |
| **Chart.js** (2 and later) | Every built-in chart type, mixed ones as a `combo`; scales, titles, legend; lines and boxes of the annotation plugin | Fills between lines, tooltip callbacks |
| **Plotly** | Figures and single traces: `bar`, `scatter` (lines, areas, bands), `pie`, `histogram`, `box`, `violin`, `heatmap`, `candlestick`, `ohlc`, `sankey`, `treemap`, `sunburst`, `funnel`, `waterfall`, `indicator`, `table`, polar charts, points on maps; shapes and annotations; subplots as a dashboard | 3D, parallel coordinates and regions without `geojson`; sliders, menus, frames |
| **ECharts** | `line`, `bar`, `scatter`, `pie`, `radar`, `heatmap` (also on a calendar), `candlestick`, `boxplot`, `funnel`, `gauge`, `sankey`, `graph`, `treemap`, `sunburst`, `themeRiver`; `dataset`, mark lines and areas | `map`, `parallel`, `tree`, `custom`; most `visualMap`s of lines and bars |
| **Highcharts** | Line, area, column, bar, scatter, bubble, range, pie, heatmap, treemap, sunburst, sankey, network, funnel, gauge, waterfall, box plot, polar, X-range and stock series; plot lines and bands | Word clouds, Venn diagrams, maps, drilldown |

Stacking, orientation, order, scale types and limits, titles and units carry over. Where a
library has another default than Graphein, the result states it: Vega-Lite stacks colored
bars and sorts categories by name; Plotly and ECharts list horizontal bars from the bottom.
Rows come out tidy: one series is a column with its name, several share a `series` column.
Colors stay where every series has its own, or where they set some bars apart. A formatter
becomes a format when all it adds is a unit, such as `'{value} °C'` or `v => '$' + v`.

A Graphein spec with mistakes is never taken for one of these. One with `mark` in place of
`type`, for example, gets that fixed.

### Data profiles and recommendation evidence

`profileColumns(rows, options?)` retains its array API and original
`field`/`type`/`cardinality` fields, returning `DetailedColumnProfile[]` with additive
counts and evidence. `profileData(rows, options?)` wraps those columns in a
`DatasetProfile` with dataset/encoding findings. Neither modifies rows or chooses
data preparation operations:

| Profile option | Meaning |
| --- | --- |
| `fields` | Optional `(string \| {field,type?})[]`; default is discovered fields, including nested/dotted paths. An explicit type affects validity evidence, not inferred type or source data. |
| `sampleSize` | Optional deterministic, evenly spaced sample; default inspects every row. |
| `encoding.keys` | Fields jointly identifying a position/cell/pair; each is a string or `{field,type?}`. |
| `encoding.values` | Required values at those positions, with optional expected types. |
| `encoding.complete` | Request missing combinations of **observed** keys. Does not infer missing categories or a time cadence. |

`DatasetProfile` contains `rowCount`, `invalidRows`, `sampling:{mode,inspectedRows,totalRows}`,
`columns`, optional `encoding`, and `findings`. Columns retain `field`, `type`,
`cardinality` and add presence/absence/missing/valid/invalid counts, `structured`,
`nonMissingCardinality`, quantitative and temporal counts/ranges, and `ambiguity`.
Missing includes absent/null/undefined/blank values, not zero. All counts describe
inspected rows; per-column `inference:{inspectedValues,exact}` separately discloses
the legacy bounded type-inference sample.

Encoding evidence distinguishes usable/missing/invalid rows, observed/distinct keys,
`duplicateKeys`, `duplicateRows`, and (when exact and requested)
`possibleCombinations` / `missingCombinations`. `DataFinding` includes
`code`, `severity`, `message`, optional `fields` / `count`, and
`requiresDecision`. Findings suggest decisions, never silently apply them.
An observed key with an invalid measure is not an absent combination. Dotted field
paths honor direct-key precedence, matching the renderer's data access.

Validator findings `data-invalid-values` (warning) and `data-missing-values` (info)
also expose exact `evidence:{inspectedRows,present,missing,valid,invalid}` and an
optional `requiresDecision` flag. MCP validation/rendering/critique preserves those
fields in its warnings/lint output.

`recommendChart(rows, options?)` still returns `RecommendedChart[]`. Options include
`intent`, `maxResults`, and `targetSize:{width,height}` (guidance only). The overload
`recommendChart(rows, {...options, detailed:true})` returns
`{recommendations,profile,findings,status}`, where status is
`'ready'|'needs-decision'|'no-candidate'`. Candidates add their own status, findings,
evidence (selected columns, sampling, optional encoding/intent/size), and alternatives.
A high score or valid spec does not resolve an ambiguous identifier/date, aggregation
choice, sparse key, or missing geometry.

Column names and values decide the ranking: open/high/low/close columns suggest a
`candlestick`, a task with start and end dates a `gantt`, longitude and latitude a
`bubbleMap`, a column of years a `line`. Identifiers are never used as measures.
`intent` moves a family to the top: `trend` line and area, `comparison` bar,
`distribution` histogram and box, `relationship` scatter, `composition` pie, treemap
and stacked area.

Each `listChartTypes()` entry includes `capabilities`:
`fieldRoles`, `requirements`, `cardinality`, `aggregation`, and `features`.
The catalog covers standalone charts and slicers; dashboards compose these entries.
`aggregation` says how a type treats repeated keys (`mode`, `by`, `defaultOp`), where
to choose the operation (`operationPath`), and what to watch for (`caveats`).

### Drafting and bounded presentation quality

`draft(input, options?)` repairs/validates unknown input, optionally renders a chart
or dashboard, and returns `spec`, `valid`, `rendered`, authoring `patches` /
`repairs`, `errors`, `warnings`, and optional `summary` / `report`.
Typed chart/dashboard inputs select `DraftResult<RenderReport>` /
`DraftResult<DashboardRenderReport>` overloads. Unknown input returns the default
`DraftResult<AnyRenderReport>`; histories also use that proper report union.

| Option | Default | Meaning |
| --- | --- | --- |
| `repair` | `true` | Apply authoring repairs before rendering. Set `false` to leave them to the caller. |
| `repairLevel` | `'safe'` | `'data'` additionally permits unambiguous inference from the supplied rows. Independent of presentation quality. |
| `target` | — | Caller-owned `HeadlessTarget`; takes precedence over `container`. |
| `container` | — | Browser element or selector. Charts return `instance:ChartInstance`; dashboards return `dashboardInstance:DashboardInstance`. |
| `renderOptions` | — | Browser options (including shared selection `store` and `inspect`) forwarded to the appropriate renderer. |
| `quality` | `false` | `true` or `{maxPasses?:1\|2\|3}`; opt in to presentation-default improvement. This is **not a ChartSpec field**. |

By default, a valid spec renders **once**. With quality enabled, the hard limit is
**three total whole-visual render attempts**, including the initial draw, failed
candidates, and restoration. Actions are batched, not retried independently per
diagnostic/view. Mutable targets reserve a rollback pass, so budgets of one or two
allow only the initial evaluation.
Browser quality attempts paint completed frames rather than transient animations;
explicit spec animation settings are retained for subsequent instance updates.
Headless quality captures the supplied canvases' original pixels once, then replays
each candidate/restoration on that underlay rather than painting over earlier
attempts. Transparent backgrounds, caller transforms/clips, and existing content
are preserved. If a supplied canvas cannot provide a readable pixel baseline, the
initial evaluation remains available but unsafe retries are explicitly `blocked`.
The direct single-render path does not capture or replace caller pixels.
The returned report describes that invocation, not a future resize/font event.
Later lifecycle redraws read the selected/current spec; re-read the instance's
`report()` afterward. Load requested fonts before invoking the loop when an external
browser screenshot must be font-stable (`document.fonts.ready` where applicable).

The policy accepts only `add` operations on absent legend positions, x-label angles,
and a default colorblind palette, including the corresponding dashboard child
paths. Nested default objects may be added without replacing existing objects.
Review-required actions, explicit values (including custom theme palettes), hidden
labels, data/transforms, encodings, types, domains, and all other paths are blocked.
Every candidate validates before rendering. Comparison uses diagnostic severities
and counts, measured marks/rows/labels/geometry, coverage, plot area, and child
reports where available; a warning count reduction alone is not enough.
A candidate may cost up to 20% of the plot area, which moving a legend or tilting
labels needs. Fixes for warnings are judged first and on their own; optional (`info`)
ones are tried afterwards if a pass remains, and otherwise listed in `rejected`.
Inexact diagnostic lower bounds (`details.exact:false`), such as a bounded
collision scan, cannot certify an automatic improvement merely by getting smaller.
Unavailable optional row counts are never treated as zero. Newly available counts
alone do not prove a visual improvement, and previously known accounting must not
disappear from a selected candidate's evidence.

When opted in, `quality:QualityResult` contains:

| Field | Meaning |
| --- | --- |
| `enabled`, `evaluated` | `enabled:true`; `evaluated` means the initial rendering produced a report. |
| `maxPasses`, `renderPasses` | Effective ceiling and number of actual whole-visual render attempts. |
| `selectedPass` | Pass that produced the returned frame/report; absent if rendering failed. |
| `iterations` | `{pass, phase, outcome, patches, report?, error?}[]`; phase is `initial`, `candidate`, or `restore`. |
| `applied` | Only actions retained in the selected spec: `{diagnostic, patches, reason, path?, viewId?}[]`. |
| `rejected` | Blocked, duplicate, ineffective, invalid, failed, or rolled-back actions, each with a reason. |
| `stopReason` | `no-target`, `invalid-spec`, `satisfied`, `no-actions`, `blocked`, `no-progress`, `repeated-spec`, `pass-limit`, `candidate-invalid`, `candidate-failed`, `candidate-regressed`, `render-failed`, or `restore-failed`. |

`spec` and `report` always describe the selected final frame, including a restored
frame. The input is not mutated; authoring repairs are reported separately from
presentation actions. Unresolved warnings stay visible. `satisfied` means no
diagnostics remain, not that incomplete measurements prove perfect visual quality.
Without a target the result has no report, `quality.evaluated:false`, and
`stopReason:'no-target'`. Failed opt-in rendering returns `rendered:false` and
`renderError` rather than a stale report. Default rendering exceptions are unchanged.

`@graphein/node`'s `renderChart(spec, {quality:true})` shares this controller and
returns `spec`, `report`, `quality`, and the final PNG; `NodeRenderError.result`
contains core failure details when no frame can be returned. Node does not repair
specs. Its opt-in `warnings` retain validation advisories separately from render
diagnostics; the direct single-render default omits them. MCP `render_chart` /
`critique_chart` accept the same `quality` option plus
the separate `repair` / `repairLevel` policy; opted-in responses include
`effectiveSpec` and `quality` in both JSON text and `structuredContent`.
Opted-in MCP results also expose `authoring.profile` (supplied input rows before
transforms, filters, or selection effects)
and `authoring.capabilities` when available; dashboards include `authoring.views` with per-view
capabilities, own-data profiles, or `inheritsSharedData:true`. `recommend_chart`
returns the core detailed result fields alongside `ok` and accepts `targetSize`.
Authoring-profile counts/findings may differ from rendered/effective-row evidence
after an explicit transform or filter; profiling neither runs that pipeline nor
invents an encoding.

### Render report

After a chart draws, `instance.report()` returns a **machine-readable** description
of what was actually rendered — so an agent can verify the chart "looks right"
without ever seeing a pixel. It closes the critique loop: generate → validate →
render → **report** → repair.

```ts
const chart = render('#app', spec);
const report = chart.report();
// report.ok          → true when no warning/error diagnostics were raised
// report.markCount   → legacy bound-row count, not proof of drawing
// report.evidence    → observed logical marks, data representation, labels, coverage
// report.seriesCount → distinct series
// report.colorCount  → distinct series colors
// report.plot        → the plot rectangle (cartesian charts)
// report.diagnostics → RenderDiagnostic[] (most-severe first)
for (const d of report.diagnostics) {
  // d.code · d.severity ('error' | 'warning' | 'info') · d.message · d.axis? · d.details?
  // d.path? · d.viewId? · d.action? ('presentation'/'semantic', 'default-only'/'requires-review')
}
```

`buildRenderReport(input)` is also exported as a pure function if you want to
compute a report outside the render lifecycle. It combines resolved models with
renderer-supplied evidence and drawn/suppressed-label ledgers — **no canvas
read-back**. Browser/headless share these definitions but may expose different
static/interactive limitations and text measurements. To run the
loop server-side, [`@graphein/node`](https://www.npmjs.com/package/@graphein/node)'s
`renderChart(spec)` returns the PNG **and** this report; core's dependency-free
`renderToContext(target, spec)` returns it while painting onto any 2D context.
`renderDashboardToContext(target, dashboardSpec)` is the typed direct dashboard
composition entry point; `draft` dispatches `AnySpec` targets to the correct path.

`evidence:RenderEvidence` is additive; the legacy `markCount` semantics are retained.
Inspect these fields rather than assuming input rows equal visible data:

- `marks:{drawn,visible,byKind,segments}` counts **logical marks**, not canvas calls:
  a bar, pie slice, line run, table cell, or literal value are different kinds.
  `visible` means finite positive bounds intersect the clip at nonzero opacity,
  not that every mark is unoccluded or distinguishable.
- `data:{inputRows,representation,representedRows?,omittedRows?,reducedRows?,deferredRows?}`
  separates row representation, existing aggregation, draw-side reduction, and
  rows retained behind intentional browser scrolling/windowing, or counted in the last
  line of a static table ("+12 more"). Deferred rows are not discarded observations. Complete row-mode accounting distinguishes
  represented, omitted, and deferred rows; literal-mode values deliberately need
  not consume supplied rows. Unavailable source-row accounting is unknown, not
  evidence of zero omissions.
- `geometry:{method:'primitive-bounds',bounds?,nonFinite,clipped}` describes observed
  primitive geometry, not a retained scene graph or pixel analysis.
- `labels:{drawn,suppressed,requiredSuppressed,contrastChecked}` accounts for
  identifying text that could not be drawn as well as painted labels.
- `coverage:{marks,data,geometry,colors,text,textContrast}` reports
  `'complete'|'partial'|'none'` for each measurement area. Incomplete coverage must
  not be interpreted as a defect-free chart. Complete marks and unknown source-row
  accounting can coexist for derived or composite visuals.
- `colors:{samples,truncated}` contains bounded samples of actual primary paints,
  not guesses from a theme palette. Contrast requires recorded paints and a known
  nominal backdrop, not a pixel-level account of overlapping marks. Samples with
  `intentionalDim:true` retain their actual opacity but are not treated as contrast
  defects caused by deliberate cross-highlighting.
- `binning:{requested,drawn,step}` appears on a `histogram` whose bins were too fine to
  draw: the bin count asked for, the count drawn, and the widened step. The report adds
  a `bins-widened` info diagnostic with the same numbers.
- `backingStore:{requestedDpr,effectiveDpr,pixelWidth,pixelHeight,clamped}` appears
  when a renderer can report canvas allocation. If `clamped` is true, the report
  includes `backing-store-clamped` info because Graphein lowered DPR to keep the
  raster within safe browser/headless limits while preserving CSS layout size.

Dashboards expose `views:[{id,index,report}]` with each child's own size/evidence.
Aggregate diagnostic paths and `viewId` identify the affected view. Both
`DashboardInstance.report()` and headless dashboard rendering expose this shape.
Their return type is `DashboardRenderReport` (`type:'dashboard'`, required `views`).
Single-chart reports retain `RenderReport`; `AnyRenderReport` is their union for
APIs and UI components that handle both, without casting dashboards to charts.
Child `index` values refer to the original spec array. Aggregate diagnostic `path`,
`fix` paths, and `action.paths` are scoped under `/views/{index}/spec`. Browser views
hidden by responsive rules or collapsed sections are intentionally absent from the
report. Headless views are clipped to the page viewport; `view-clipped` discloses
that static-output limitation rather than counting off-page marks as visible.

**Diagnostic codes**

<!-- generated:diagnostics:start -->
| `code` | Severity | Meaning | What to do |
| --- | --- | --- | --- |
| `aggregation-choice` | warning | A recommendation adds up or averages a measure, which only its meaning can justify. | Confirm the aggregation, or change `aggregate` to one that fits the measure. |
| `ambiguous-type` | info | A profiled field has mixed evidence and no single type dominates. | Choose the field type explicitly in the encoding or clean the source values. |
| `annotation-clipped` | warning | Point annotation markers or labels overflow the plot. | Increase the chart size, shorten labels, or remove optional annotation labels/insights. |
| `axis-label-overlap` | warning | Not every x-axis category label can be shown readably. | Widen the chart, rotate labels, facet, filter, or aggregate the long tail. |
| `backing-store-clamped` | info | The requested canvas DPR was lowered to keep the backing store within safe limits. | Reduce the chart dimensions or requested DPR if you require the exact raster scale. |
| `bins-widened` | info | A histogram step or maxbins needed more bars than it can draw, so bins were widened. | Set a wider bin.step, fewer maxbins, or a narrower bin.extent if the exact bins matter. |
| `chart-type-unavailable` | error | The page has no renderer for this chart type, so it draws a note instead. | Fix `type`, or pass its renderer to `createRender()` when using `graphein/slim`. |
| `dashboard-placement-adjusted` | warning | A dashboard view could not keep its requested grid placement. | Review the view span, row pin, and dashboard column count. |
| `degenerate-axis` | warning / info | An axis collapsed to one value or too few ticks. | Check constant data, explicit domains, or use a mark type that better suits a single value. |
| `duplicate-keys` | info | Profiled rows contain repeated keys for a candidate encoding. | Decide whether to aggregate, preserve repeated rows, or add a series/detail field. |
| `empty-dashboard` | warning | A dashboard has no views. | Add at least one view. |
| `empty-data` | warning | No rows remain to render. | Check data, transforms, filters, and selection state. |
| `empty-plot` | error / warning | The plotting area collapsed or every series resolved to zero rows. | Increase size, reduce chrome, or fix encoding field names. |
| `empty-view` | error | A dashboard child view collapsed to an unusable size. | Increase the view span/page size or reduce card chrome. |
| `flow-cycle` | warning | A recommended Sankey contains feedback/cyclic flow that cannot be fully laid out. | Use a network chart, remove feedback links, split the flow into stages, or expect omitted links. |
| `font-fallback` | warning | A requested Node font could not be registered. | Supply a readable font file registered under the family used by the theme. |
| `invalid-label-geometry` | error | A label reached reporting with non-finite or invalid bounds. | Fix invalid data/geometry or report a renderer bug with the spec. |
| `invalid-mark-geometry` | error | A logical mark reached drawing with non-finite or negative geometry. | Check invalid values, scale domains, and renderer evidence. |
| `invalid-rows` | warning | Profiling skipped non-object rows. | Pass tidy row objects or parse tabular data before profiling/recommendation. |
| `invalid-values` | warning | A profiled field contains values that do not fit its inferred role. | Clean/coerce the field or set the intended type explicitly. |
| `label-collision` | warning | Drawn labels overlap. | Give the chart more room or reduce optional labels while preserving identifiers. |
| `label-collision-coverage` | warning | The bounded label collision scan was incomplete. | Do not treat the absence of detected collisions as proof of readability; simplify or enlarge the chart. |
| `labels-suppressed` | warning / info | Some required or optional labels were intentionally not drawn. | Provide more room or choose a presentation that can show the identifiers. |
| `legend-overflow` | warning | The legend was truncated to fit. | Move the legend to top/bottom, increase height, filter series, or facet. |
| `low-contrast-fill` | info | A pale fill relies on a contrasting perimeter for identification. | Keep the boundary visible or choose stronger fills/backgrounds. |
| `low-contrast-mark` | warning | Recorded mark paints have low contrast against their backgrounds. | Choose palette/background changes explicitly. |
| `low-contrast-text` | warning | Recorded text fails the 4.5:1 contrast target. | Adjust theme text colors or background. |
| `marks-clipped` | warning | Data falls outside an explicit value-axis range and is clipped. | Drop or widen the manual scale domain after reviewing the semantic impact. |
| `missing-glyphs` | warning | No font available to Node has some of the characters to draw, so they appear as empty boxes. | Install a font for that script, such as Noto Sans CJK, or pass one with the `fonts` option. |
| `missing-maximum` | warning | A bounded value chart recommendation lacks a finite maximum. | Supply a meaningful max/range rather than inferring one from the data alone. |
| `missing-values` | info | A profiled field has missing values. | Decide whether missingness is acceptable, should be filtered, or needs imputation outside the spec. |
| `no-visible-marks` | warning | Rows or literal values exist, but no visible finite logical marks were observed. | Inspect encoded values, chart size, explicit domains, and render evidence. |
| `nonfinite-values` | warning | A profiled field contains non-finite numeric values. | Remove or replace NaN/Infinity before rendering quantitative marks. |
| `render-evidence-incomplete` | warning | Renderer evidence is incomplete. | Do not infer visual success from row counts; inspect available evidence and renderer coverage. |
| `sampled-data` | info | Profiling sampled a large dataset. | Treat profile counts as sample evidence unless you profile the full data yourself. |
| `scatter-quantized` | info | Dense scatter rendering reduced drawn points for performance. | Filter, aggregate, resize, or accept quantization while using full data for interaction. |
| `shared-unit` | warning | A recommended chart puts several columns on one axis. | Confirm they are measured in the same unit; otherwise compare fewer of them, or use a combo. |
| `signed-composition` | warning | A composition recommendation found negative or mixed-sign values. | Use a signed chart type or explicitly transform values before part-to-whole charts. |
| `sparse-combinations` | info | Profiled categorical combinations are sparse. | Decide whether absent combinations are meaningful gaps or just missing rows. |
| `structured-values` | warning | A profiled field contains arrays/objects. | Flatten or stringify the values deliberately before encoding. |
| `text-clipped` | info / warning | Text was shortened to fit; severe truncation is a warning. | Widen the chart, shorten source labels, or move space-consuming chrome. |
| `text-occluded` | warning | Text extends past the visible boundary. | Increase chart size or reduce competing chrome. |
| `text-values` | info | A profiled column holds numbers or dates written as text. | Add the `parse` transform the message names, or send plain values. |
| `too-many-categories` | info | A categorical axis has more bands than are individually readable. | Aggregate, filter to top-N, or choose a different visual. |
| `too-many-colors` | info | Series share a color, or there are more of them than readers can tell apart. | Facet, filter, or group the long tail with a "top" transform; drop an explicit palette that repeats. |
| `truncated-baseline` | warning | A bar value axis starts above zero. | Remove the truncated domain unless the semantic distortion is intentional and disclosed. |
| `unrepresented-data` | warning | Some effective rows were omitted rather than represented. | Inspect missing values, joins, unsupported values, and duplicate positions. |
| `view-clipped` | warning | A headless dashboard view extends beyond the static viewport. | Increase the page size or reduce/reflow dashboard content for static output. |
| `view-render-error` | error | A dashboard child view threw while rendering. | Inspect the scoped viewId/path and fix that child spec. |
<!-- generated:diagnostics:end -->

The text and label diagnostics come from a ledger of the text each renderer actually drew, so they
apply to **every** chart type — a pie callout, a sankey node name or a treemap tile
label is checked exactly like an axis tick. Mild `text-clipped` is a healthy outcome
(it is how the layout stays intact); treat it as a prompt to widen the chart or shorten
the values rather than as a failure.

In `@graphein/react`, read the report from the instance handed to `onReady`:
`<Chart spec onReady={(c) => console.log(c.report())} />`.

### Selections & dashboards

Both `ChartInstance` and `DashboardInstance` expose an imperative **selection API**,
and `renderDashboard` mounts a whole [dashboard](#dashboards) spec:

```ts
import { renderDashboard, render, createSelectionStore } from 'graphein';

const d = renderDashboard(target, dashboardSpec);
d.getSelection(name?);                 // current SelectionValue (or a map when name omitted)
d.setSelection('region', value);       // drive a param programmatically
d.setSelection({ region: ['West'], sales: [10, 50], product: null }); // several at once
d.clearSelection(name?);               // clear one / all params
const off = d.on('selectionchange', (name, value) => {/* … */});
off();                                 // or d.off('selectionchange', fn)
d.update(next); d.resize(); d.destroy(); d.spec; d.views; d.store;

// Linking standalone charts: share one store across render() calls.
const store = createSelectionStore();
const a = render('#a', specA, { store });
a.on('selectionchange', (name, value) => {/* … */});
```

`setSelection` with an object sets several params as one change and leaves the others
alone. Each entry is a `SelectionValue`, `null` to clear, or a bare array: the values to
select, `[min, max]` for a `range` / `dateRange` slicer, or `[query]` for a `search` slicer.
Bare values apply to the first field the param is keyed by, else to a field of that name.

`render(target, spec, options?)` accepts `{ store?, synchronous?, frame?, inspect? }`;
subscribe to selections with `on('selectionchange', …)`. In `@graphein/react`,
`<Dashboard spec store? onSelectionChange? />`, `<Chart spec store? onSelectionChange? />`,
and `useSelection(source, name) → [value, setValue]` mirror this surface.

### Performance

- **LTTB decimation** downsamples very large line/area series to roughly one point
  per pixel of the part in view, while hit‑testing/tooltips keep full resolution.
  Zooming in brings the detail back.
- **Typed columns:** each series is parsed once into numeric arrays that domains,
  layout and hover share, and redraws of unchanged data (resizing, zooming,
  highlighting) reuse them. A million-row line mounts in under 100 ms and redraws in
  about half that on a laptop.
- **Dense marks:** a scatter with more points than its plot can hold draws smaller,
  fainter points and at most one per pixel; a heatmap with cells under 6px drops
  their gaps and outlines.
- **Layered canvases:** hover/crosshair and hover focus paint only an interaction
  layer, never the marks layer — so interaction never triggers a full redraw.
- **Virtualized tables** window rows so `table`/`matrix` stay responsive at large
  row counts: scrolling rebinds a small pool of recycled rows (static styling lives
  in one scoped stylesheet), sorting compares precomputed typed keys, and a matrix
  builds its row/column hierarchy in the same single pass that aggregates the cube.
  Rows, sort order, totals and cube are reused until the data, the config or an
  `update()` changes them.

`npm run bench` measures mounting, redrawing and hovering in Chromium; add
`-- --against <dist>` to compare two builds.

### Animation

Charts play a brief **entrance animation** the first time they render; **resizes**
are always instant (no re‑animation, no jank while dragging). Each family uses the
motion that best fits its marks — and every entrance's **final frame is
pixel‑identical to a static draw**:

- **Lines and areas draw on** left‑to‑right at full strength, with a glowing head
  riding each series' leading edge (exactly on the stroke, whatever the `curve`);
  the heads fade away before the final frame. Axes, gridlines, and labels draw
  immediately so only the data "draws on".
- **Bars grow out of the value baseline** as a staggered wave across the categories
  (grouped and stacked; horizontal bars grow from the left, top to bottom).
- **Scatter points pop in** as a left‑to‑right wave with a slight overshoot.
- **Box plots** sweep in left‑to‑right with a short fade.
- **Pie / donut / gauge arcs sweep in** radially (the gauge fill arc and readout climb
  from the minimum to the value).
- **KPI numbers count up** from 0 to the value (the box is sized from the final
  number, so the layout never reflows mid‑count).
- **Networks** pop their nodes in, hubs first, while the links between them fade up.
- **Funnel, sankey, choropleth, heatmap, treemap, tables** fade and rise in subtly.
- **Reference lines, bands, and trendlines draw in after the data**: once the marks
  have mostly arrived, rules draw across the plot, bands open out from their middle,
  point callouts pop in, and trendlines draw on from the left; their labels fade in
  last, so nothing is labelled before it exists.

**Updates morph.** On **`update()`** — and whenever a cross‑filter, a highlight, or
an interactive legend changes what a chart shows — canvas charts **carry their
marks from what is on screen to the new data** instead of redrawing:

- **Bars** grow, shrink, and slide to their new slots; entering bars grow out of
  the baseline and leaving bars shrink into it. Stacked segments open and close on
  their neighbours without gaps. Switching between grouped and stacked plays as two
  moves (stacking lifts each bar into its stack, then widens it; grouping narrows
  the bars into their slots, then drops them to the baseline).
- **Lines and areas** reshape vertex by vertex: new points grow out of the old line
  and dropped points flatten into the new one; whole series fade in and out, and
  stacked bands collapse onto the band beneath them.
- **Scatter points** glide to their new positions (the same row is tracked across
  updates — by identity, or by its non‑positional columns for fresh rows); entering
  points grow in and leaving points shrink away.
- **Box plots** glide their quartiles, whiskers, and medians to the new levels;
  outliers slide out of (or retract into) the nearer whisker, new boxes unfold from
  their median, and removed boxes fold flat.
- **Pie / donut slices** re‑balance their angles; entering slices open from zero and
  leaving slices close.
- **Waterfall, funnel, histogram, and bullet bars, treemap tiles, heatmap and
  calendar cells, sankey and network nodes and links, slope and dumbbell points, choropleth
  regions, and combo layers** travel to their new positions, sizes, and colors
  (marks are matched by their stage, category, cell, node, or series); new marks
  grow or fade in, removed ones collapse or fade out, and value labels count to
  their new numbers.
- Highlight dims and selection emphasis fade instead of snapping.

**Axes and annotations move with the marks.** Gridlines, tick marks, and tick
labels glide to the new scale in step with the data: a tick on both scales slides
between its positions, a new tick slides in from where its value sat on the old
scale while fading in, and a tick that's gone heads to its place on the new scale
while fading out (ticks stay hidden outside the plot, like their gridlines). This
covers every chart drawn on the shared axes — line, area, bar, scatter, box, combo,
histogram, waterfall, gantt, and candlestick. Reference lines,
bands, and point callouts ride the same moving scale; annotations that appear or
disappear (including `insights` callouts that move to a new extreme) fade, and
trendlines and their R² badges glide to the new fit.

The final frame is pixel‑identical to an instant redraw, and an update that
interrupts a morph continues from where the marks and axes are. `kpi` and `gauge`
roll their numbers and arcs from the previous value; DOM charts (`table`/`matrix`)
update instantly; sketch‑mode charts, debug views, and custom charts with more
than 5,000 rows **cross‑fade** the marks layer instead. A simultaneous size change
snaps (that's a resize, not a data morph).

**Dashboards update in place.** `dashboard.update(next)` with the same views,
layout, params, and theme hands each view its new spec, so every chart morphs to
its new data rather than re‑mounting and replaying its entrance (views whose data
didn't change morph invisibly). A structural change — or a view that fails to
update — rebuilds the page.

> All motion styles are automatic per chart type — there's no per‑motion spec field
> to set.

Tuning via the `animation` field:

```jsonc
{ "animation": false }                                  // disable entirely
{ "animation": { "duration": 700, "easing": "cubicOut" } }
```

- Default entrance duration is **480ms** (easing `cubicOut`; staggered bar and
  scatter entrances stretch it slightly so every mark keeps a full ease); update
  morphs and cross‑fades take **360ms** (easing `cubicInOut`), and a grouped ↔
  stacked toggle takes a little longer for its two moves.
- **`prefers-reduced-motion`** is honored automatically — when the OS requests
  reduced motion, entrances, morphs, and cross‑fades are suppressed and charts
  render directly in their final state.
- Automation/screenshot harnesses can force‑disable all motion (including hover
  glides) by setting `window.__GRAPHEIN_DISABLE_ANIM = true` before rendering, which
  keeps captures deterministic without changing any spec.
- **Web fonts:** axis‑gutter and label widths depend on the chart's font. If a
  chart renders before its web font has loaded, it lays out with fallback metrics
  and then **re‑lays‑out automatically once the font loads**, so the final result
  is always correct. (For pixel‑exact screenshots, also `await
  document.fonts.ready` before capturing.)

### Hover & focus

Hovering a chart **focuses what is under the pointer**: the rest of the plot recedes
behind a soft veil of the chart background while the focused marks stay at full
strength.

- **Bars** focus the hovered category (every series in it); **multi‑series lines,
  areas, and scatters** focus the series nearest the pointer (for stacked areas, the
  band under it); **funnel stages, waterfall steps, pie slices, and sankey flows**
  focus the hovered mark (a pie slice also lifts out, and a sankey or network node
  lights up everything linked to it).
- The **crosshair and focus markers glide** between x positions instead of jumping,
  and focus fades in and out as the pointer arrives and leaves.
- The **tooltip glides** between anchors and eases in and out.
- Set `tooltip: { focus: false }` to keep the tooltip and crosshair without dimming
  anything. Focus never changes the marks layer or the render report.
- Hover motion follows `prefers-reduced-motion` (focus still applies, without the
  fades and glides).

---

## Accessibility

Every rendered chart is wrapped as an accessible **figure**:

- The surface root gets `role="figure"` and an `aria-label`. Set `description`
  for precise alt text; otherwise Graphein synthesizes one from the type, title, and
  row count (e.g. _"Bar chart: Quarterly revenue. 4 data points."_).
- The canvas layers are `aria-hidden` (decorative). For canvas‑drawn charts
  (line/area/bar/scatter/pie/heatmap) Graphein also injects a **visually‑hidden
  `<table>`** mirroring the data (capped at 100 rows) so screen‑reader users can
  read the underlying numbers. `table`/`matrix` already render a semantic
  `<table>` (with `aria-sort` on sortable headers) and `kpi` renders real text,
  so no fallback is added for those.
- All titles, axis labels, and legends are real DOM text (not canvas pixels), so
  they're selectable and readable by assistive tech.
- **Every hoverable chart works from the keyboard.** <kbd>Tab</kbd> reaches it. Arrows step
  through its marks with the same tooltip and highlight as the pointer, and each one is
  announced through a live region; <kbd>↑</kbd>/<kbd>↓</kbd> move between series at the same
  x. <kbd>Home</kbd>/<kbd>End</kbd> jump to the first and last, <kbd>Enter</kbd> or
  <kbd>Space</kbd> selects like a click, and <kbd>Esc</kbd> lets go, then clears the
  selection. Zoomable charts take <kbd>+</kbd>, <kbd>-</kbd>, <kbd>0</kbd> and
  <kbd>Shift</kbd>+arrows.
