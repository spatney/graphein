# Upgrading

## Dependency changes in 0.23.1

`graphein-mcp` moved from zod 3 to zod 4 (4.6.6 or later) and needs MCP SDK 1.32 or later,
which clears the `npm audit` warning that zod 3 caused. There is nothing to change: the tools
take the same arguments and give the same replies, apart from the wording of argument errors.
A project that uses another version of zod gets both, and an app that embeds `createServer()`
can keep adding its own tools with the version it has.

## Behavior changes in 0.23.0

A broad release: every renderer was reworked for speed and fidelity, options that were
silently ignored now work, and mistakes that were silently ignored are now reported. Most
specs render as before or better. Check the points below if you compare screenshots, rely
on defaults, or treat validation warnings as failures.

### Validation
- **Nothing is ignored silently.** An unknown property is a warning, as is a channel the chart
  type does not read (`color` on a radar, which `repairSpec()` moves to `series`), and a wrong value
  (`curve: 'smooth'`, `legend: 'bottom'`, `donut: 60`, `null`) is an error, so such a spec is not `valid`
  until it is fixed. `repairSpec()` and `draft()` fix the common ones, names from other
  libraries included.
- `repairSpec()` also applies the fixes attached to warnings, and no longer retypes dates
  on bar charts.
- **Specs for other libraries are translated.** `repairSpec`, `draft` and the MCP tools accept
  Vega-Lite, Chart.js, Plotly, ECharts and Highcharts specs, and `translateSpec` is new.
  `validateSpec` returns a single error at path `''` for them.
- **More first guesses are understood**: `y: ['a', 'b']`, `names`/`values` on a pie, `ylim`,
  `xLabel`, `sort: '-y'`, `unit`, `"72%"` for a number, and combo layers without an `encoding`.
- New lint rules: `waterfall-total-differs` and `network-ungrouped-nodes`.
- New warnings cover numbers and dates that arrive as text (`"$1,200"`), Unix seconds, and a
  `transform` that leaves no rows.

### Rows and aggregates
- **`aggregate` on a channel now groups rows** in every chart type except `histogram`, `box`
  and `violin`. It used to be ignored by `line`, `area`, `bar`, `scatter`, `combo`, `heatmap`
  and others. Remove it if you want one mark per row.
- **Selections narrow rows before `transform`**, so charts that aggregate there follow
  slicers and clicks. Literal `filter` clauses still apply after it. Categories keep their
  unfiltered order.
- A date-only bound covers its whole period (`lte: '2024-03'` keeps all of March), and
  `equals`, `ne` and `oneOf` match dates by instant.
- **More dates are read, and fewer invented.** Temporal fields take `Q1 2024`, `2024-W05` and
  `31.01.2024`; `Jan-24` is January 2024 instead of January 24, 2001; and `Store 12` is no
  longer a day in 2001. Dotted dates are now recognized without `type: 'temporal'`.
- `first`, `last`, `min` and `max` return dates and text instead of `null`. `fold` reads
  nested columns. `contains` ignores accents as well as case.

### Charts
- **An axis writes its ticks in its own `axes.*.format`** when it has one. The channel's `format`
  used to win. Decimals that came with the channel are left out where every tick is a whole
  number (`$2,000`, not `$2,000.00`).
- On a dark theme, the sequential color schemes of heatmaps, calendars, maps and treemaps turn
  around, so that more stands out more. Diverging ones get a dark middle.
- Color legends show `encoding.color.title`, unless the chart's title says the same.
- `palette` also takes a color per value: `{ Won: 'green', Lost: 'red' }`.
- New types: `violin` and `network`. The `ChartType` union grows, so an exhaustive `switch`
  needs two more cases.
- A chart too small for all of its ticks takes fewer, rounder ones over the same range, instead
  of dropping labels. `axes.*.ticks` still decides when it is set.
- Axes: automatic value domains start and end on a tick, x ticks stay within the data, ticks
  are never finer than their format, year numbers are not grouped (`2024`), and hourly or
  monthly ticks fall on local hours and months. Reference lines, bands and points widen the axis
  they are on.
- `encoding.label`, `encoding.y2`, `scale.reverse`, `legend.title`, `labels: false` on an
  axis, and format hints such as `+`, `(`, `€` or a unit now take effect.
- Series beyond the palette get new colors instead of repeating it, and a category keeps its
  color when others are filtered out, so some default colors change.
- Pie and donut callouts stay clear of the slices, and a label goes inside a ring only when it
  fits there. Long names are shortened before their value. In narrow charts callouts lose their
  pills and can put names above values, so that the pie stays readable.
- A waterfall total that comes first uses its own value as the opening level; it used to be zero.
- Labels of ranges (`y2`) go outside bars that are too short for them.
- A stacked area whose series miss rows no longer tears apart where they do. An explicit `null`
  still breaks its band.
- Bars that have a category to themselves use its full width. Dense scatter plots draw
  smaller, more transparent dots without an outline, so that the densest places look it.
- **Small multiples** label only the outer axes (`facet.axes: 'all'` restores the rest), use
  smaller captions, and sort naturally (`Store 2` before `Store 10`, `Feb` after `Jan`).
  Stacked panels share the tallest panel's domain.
- Heatmap and combo categories that are numbers or dates sort ascending; use `type: 'nominal'`
  for data order. Combos without bars get a time axis for ISO dates.
- Histograms draw at most 2,000 bars. Calendars stack one block per year. Treemap subtracts
  negative rows from their tile, and `labels: false` hides only values. `box` with
  `outliers: false` fits the axis to the whiskers.
- Quantities have thousands separators in every chart, table and slicer that has no `format`
  (`1,234,567`). Years and columns named like an id do not; tables no longer total them and
  align them left.
- Without a `format`, computed values stop at five digits (`27.346`, not `27.345679`); labels,
  headline values and summaries round further (`27.35`, `260,750`), the labels of one chart as
  its largest value does; and table and matrix columns give all their numbers the same decimals.
  A number written into a `kpi`, `gauge` or `bullet` stays as written.
- The label of a lowest value (`insights`) sits below its point.
- Tooltips and legends capitalize the words charts add (`No data`, `Target`, `Running total`),
  blank categories always read `(blank)`, and a static table counts hidden rows as `+12 more`.
- KPI: a fractional delta beside a currency or number format reads as a percent (`+12.4%`,
  previously `+$0`). Set `deltaFormat` to choose.
- World Mercator maps are centered on Greenwich and cut to −60…84° latitude; use
  `projection: 'equirectangular'` to show Antarctica. Choropleths add "No data" to the legend.
- `slope`, `dumbbell` and `candlestick` honor `scale`; `waterfall`, `dumbbell` and `heatmap`
  honor more of `axes`.

### Interaction
- Charts can be focused and read with the keyboard. In small multiples every panel now has
  hover, clicks and an interactive legend; a click also publishes the facet field.
- `select: { type: 'interval' }` brushes, and `on: 'hover'` selects under the pointer. Both
  used to act as a click.
- `tooltip: false` hides the tooltip only; clicks still select.
- A param's `value` is applied once, so clearing it sticks. `empty: 'none'` works.
- `select.fields` and link `fields` are honored. A sankey click selects flows as
  `source` + `target` pairs.
- In auto-wired dashboards, table rows, matrix cells, brushes and every chart type with
  clickable marks filter the page. Set `interact: 'target'` on a view that should not. A view
  is never filtered by a param it publishes.

### Tables, matrices, slicers, dashboards
- Matrix labels sort by number, date, month or weekday instead of as text. Use
  `rowSort: { by: 'data' }` or `values` for another order.
- `dateRange` presets count the latest day, so "Last 7 days" spans seven.
- The filters above a dashboard are as tall as they need to be, fill their rows evenly, and no
  longer grow with `layout.rowHeight`. In narrow cards the date presets read `7d`, `30d`, `90d`.
- Rows that a static table or list counts in its last line ("+12 more") are `deferredRows`, and
  the report mentions them as `info` instead of a warning.
- Untitled dashboard cards get the standard padding (`padding: 'none'` opts out), and a card's
  `background` or a view's `theme` also applies behind its chart.

### Runtime
- `render()` loads the validator on demand (for live DOM edits and the debug view), so
  `debug: true` fills in its validation panel a moment later.
- Entrances of more than 10,000 rows fade in instead of growing.
- `ChartInstance` gains `append`, `zoomTo`, `toSVG`, `toPNG` and `toCSV`, and
  `DashboardInstance` gains `toSVG` and `toPNG`. Test doubles that implement them need
  the new methods.
- `@graphein/react` leaves a chart alone when it gets an equal spec.
- `renderToContext()` measures text with the canvas it draws on, so its layouts now match the
  browser's without `setMeasureContext()`. It also works in a web worker.
- Custom renderers: `RenderContext.param` and `def` became `params`; `revision` changes on
  every update.
- Summaries group thousands ("rose from 4,200 to 6,150"), skip filtered rows, and give a share
  of the total only when values add up.
- `recommendChart` ranks by what the columns mean, and `intent` decides the chart family. For
  numbers written as text, or measures spread over columns, its specs carry a `transform`.
  `recommendDashboard(rows)` is new and makes a whole page, and `parseTable(text)` reads CSV.
- Formats accept a unit made of letters, as in `.1fx` or `$,.0fK`.
- The package includes its docs, JSON Schema (`graphein/schema.json`) and example specs
  (`graphein/examples/*`).

### Node and MCP
- An omitted size comes from `spec.dimensions` before 800×500. A dashboard is 1200 wide and as
  tall as its views need instead, which goes for `renderToSVG` too.
- Text in scripts the default font lacks (Chinese, Japanese, Korean, Hindi, emoji…) uses an
  installed font that has them, and the report warns with `missing-glyphs` when none does.
- MCP replies are compact JSON. Inline data above 200 values is left out (`dataOmitted`), and
  `list_chart_types` needs `details: true` for capabilities.
- In CSV files, blank and "NA" cells of numeric columns are `null`, and `1,234`, `$5` and
  `12%` are numbers.

## Behavior changes in 0.22.0

Specs from 0.21 keep validating and rendering. This release rebuilds the `table` and
`matrix` visuals: the changes below alter what they show and add new options.

### Matrix
- Rows are stepped: every row group gets its own labeled row with an expand/collapse
  chevron, and children are indented beneath it. Previously a multi-level matrix
  without `subtotals` showed no parent labels at all.
- With `subtotals`, group aggregates now sit on the group's own row. Set
  `subtotalPosition: 'bottom'` to keep the closing "East Total" rows.
- `showAs` denominators no longer include the grand-total column, which halved every
  percentage whenever `grandTotals` was on.
- The grand-total column stays last under `columnSort`, the grand-total row is pinned
  to the bottom of the scroll area, and a matrix without `columns` labels its value
  column with the measure label instead of "Grand Total". `columnSort` orders columns
  within each column group, keeping nested headers.
- Conditional formatting applies to the visible detail rows only (leaves and
  collapsed groups, each scaled against its own level). Subtotal and grand-total
  cells were previously colored against the leaf domain and saturated.
- Row groups sort in natural label order (`Region 2` before `Region 10`); blank group
  keys display as "(Blank)" and dates as formatted dates.
- New: `expandDepth`, `rowSort`, `subtotalPosition`, `gridlines`; header clicks sort
  rows; matrices are cross-filter sources in auto-wired dashboards.

### Table
- Percent-formatted measures (format `%` or suffix `%`) no longer default to a summed
  total; set `total: 'mean'` (or another op) to show one.
- Missing values sort last in both directions, and two columns over the same field
  sort independently.
- Small tables (up to 250 rows) render every row, so wrapped text keeps its height
  and `report().evidence.data.deferredRows` is 0 for them.
- New: `sparkline` columns, `frozenColumns`, `gridlines`, and row selection through
  `params` (click or Enter/Space).

### Both
- Columns size to their header and content. Numbers are never ellipsized: a browser
  table scrolls horizontally, and a static export drops trailing columns with a
  "…N more columns" cue.
- Data bars sit beside their value instead of under it, at a fixed height. Inferred
  bar domains include zero, so bar length is proportional to the value; use
  `baseline: 'min'` for the previous min-anchored bars.
- `colorScale` with `diverging: true` and a sequential scheme (for example `teal`)
  runs red → neutral → teal instead of falling back to red/blue. On dark themes,
  light-neutral ramps are lightness-mirrored.
- Restyled: muted headers, horizontal row rules (`gridlines`), tabular figures, row
  hover, and a frame that hugs the content instead of filling the whole area.

## Behavior changes in 0.21.0

Specs from 0.20 keep validating and rendering. This release adds chart types, makes
motion the default when data changes, and polishes several renderers. Motion only
affects the frames in between: the final frame equals an instant draw, so `report()`
and headless output never depend on animation.

### New chart types
- `radar`, `gantt`, `sunburst`, `candlestick`, `bubbleMap` and `radialBar` join the
  catalog (see [the spec reference](./spec-reference.md#chart-types)). The `ChartType`
  and `ChartSpec` unions grow accordingly, so TypeScript code that switches exhaustively
  over `ChartType` needs cases for them, and `listChartTypes()` returns them.
- `MapProjection` gains `'albers'`, an equal-area conic fitted to the data's latitudes,
  for `choropleth` and `bubbleMap`.
- `gantt` and `candlestick` accept `annotations`, like the other axis charts.

### Motion
- A data change — `update()`, a cross-filter or highlight, a legend toggle — moves marks
  from what is on screen to the new values instead of replaying the entrance or
  cross-fading: bars grow and slide, lines reshape vertex by vertex, points glide, pie
  slices re-balance, and every other canvas chart moves its keyed marks while labels
  count to the new numbers. Custom charts with more than 5,000 rows, sketch mode and
  debug views still cross-fade.
- Axes, gridlines and tick labels glide to the new scale; reference lines, bands,
  points and trendlines ride along, and annotations that appear or disappear fade. On
  first render, annotations and trendlines draw in after the data and their labels
  appear last.
- `dashboard.update(next)` with the same views, layout, params and theme updates each
  view in place, so views morph instead of re-mounting. Structural changes still rebuild.
- Entrances are livelier: bars rise in a staggered wave, scatter points pop in (the
  scatter entrance is now `'grow'` instead of `'wipe'`), and lines and areas draw on.
- Hover focuses the marks under the pointer and recedes the rest; the tooltip, crosshair
  and markers glide between positions. `tooltip: { focus: false }` keeps the tooltip
  without dimming; sketch mode keeps the classic hover.
- `animation: false` and `prefers-reduced-motion` still turn all of this off.

### Rendering
- Gauge arcs are drawn as true arcs, pie and donut slices honor rounded corners and
  padding, sankey links use gradients, treemap tile borders are lighter, and trendline
  R² labels avoid collisions. Charts using them look slightly different.
- Full-turn arcs (a one-slice pie or donut, a full ring) are drawn as two half-turns,
  which fixes their wedges coming out blank in `@graphein/node` PNGs.

## Behavior changes in 0.20.0

These changes fix bugs or make semantics consistent across the library. Most specs
render the same; check the items below if your charts or integrations depend on them.

### Validation and repair
- Every present encoding channel, `FieldDef`, scale and `ValueRef` is shape-checked.
  Wrong types are errors (they used to crash at render time); unknown properties inside
  these objects are warnings with did-you-mean suggestions.
- `calculate` expressions are limited to 10,000 characters and nesting depth 100;
  unknown functions and wrong arity are validation errors.
- `ValueRef.aggregate` (kpi/gauge/bullet) is validated, with an enum fix for `repairSpec`.
- A transform `filter` leaf may contain only one comparison operator (use `range` or `and`).
- Bin parameters must be sane: integer `maxbins` ≥ 1, finite `step` > 0, finite increasing
  `extent`.
- `validateSpec` / `validateDashboard` never throw, whatever the input.
- `applyPatch` rejects `__proto__` / `constructor` / `prototype` path segments, follows
  RFC 6901/6902 index rules, and skips (never throws on) unresolvable operations.

### Data typing and time
- One type classifier is used everywhere (render, validate, lint, repair, profile,
  recommend, insights). It is numbers-first (`"2019"` is quantitative), needs ≥ 80 % of
  sampled non-empty values to call a column quantitative or temporal, validates calendar
  dates strictly (`"2024-02-30"` is not a date) and supports dot-path fields.
- Date strings without an offset are local time; `'YYYY'` parses as local Jan 1.
- Date-only range bounds (filters, range selections, the dateRange slicer) cover whole
  periods: `max: '2024-01-31'` includes all of Jan 31.
- Selections match temporally: a `Date` and an ISO string for the same instant are equal.
- `countDistinct` ignores missing values and returns `null` when none remain.
- Multi-decade time axes use multi-year ticks; `%j` is DST-safe.

### Rendering
- `Date` values on categorical x axes render (with compact date labels).
- Log axes inside a single decade get ticks; SI formatting promotes the prefix after
  rounding (`999950` → `1M`, not `1000k`).
- `parseColor` returns `null` for invalid colors; `contrastRatio(fg, bg, backdrop?)`
  alpha-composites translucent colors, so the argument order matters for them.
- Stacked areas with mixed signs stack positives up from zero and negatives down, like
  bars. `bullet` with `value: 0` and no max renders on a [0, 1] scale.
- combo honors explicit per-axis `scale` settings and covers every layer in tooltips and
  picks; slope and dumbbell honor `palette`; choropleth, sankey and histogram publish
  selections; heatmap and calendar picks publish raw row values.
- sankey reports feedback links it cannot draw; treemap draws missing quantitative color
  values with a neutral "no data" fill.
- Bar summaries and alt text describe the drawn rows instead of silently summing
  duplicate categories.
- Oversized canvases lower their effective DPR to stay within safe backing-store limits
  and report it (`backing-store-clamped`, `evidence.backingStore`).
- Every chart type has a specific accessible label; slicers get no hidden data table.

### Interaction, runtime and dashboards
- Hit-testing is correct in CSS-scaled or zoomed containers.
- `SelectionStore` isolates listener errors, freezes stored values and gains an optional
  `batch(fn)`; `clear()` emits once per changed param inside a batch.
- After `destroy()`, instance methods are no-ops and `report()` returns the last report.
  `update()` always re-runs transforms, device-pixel-ratio changes redraw, and
  selection-driven redraws are coalesced per microtask unless `synchronous: true`.
- The `data-graphein-spec` inspector attribute never contains row data (nested dashboard
  view data is stripped too).
- Custom renderers receive `RenderContext.signal`; slicer popovers, timers and drag
  listeners no longer outlive redraws or `destroy()`.
- Slicers: the dropdown follows the WAI-ARIA select-only combobox pattern; the range
  slider supports Home/End/PageUp/PageDown; the dateRange slicer steps by calendar day;
  long option lists are windowed; search/list filtering ignores case and diacritics.
- Tables: interactive sort persists across redraws while the spec's own `sort` is
  unchanged and follows columns by key; totals are cached; conditional formatting matches
  between DOM and headless output. Matrix rows are windowed (`evidence.data.deferredRows`).
- Dashboards: headless output uses the browser's layout plan; `interactions: 'auto'`
  only links views that use the field or share the dataset; multi-series picks publish
  `[x, series]` tuples; row-pinned placements stay in the grid
  (`dashboard-placement-adjusted`).

### Packages and tooling
- `graphein` now ships per-module ES modules, so importing one function no longer pulls
  in the whole library (for example `formatNumber` costs ~2 KB instead of ~300 KB).
- `@graphein/react`: changing only `store` no longer drops the next spec update;
  `useSelection` uses `useSyncExternalStore`; `<Chart>` / `<Dashboard>` forward div props
  and refs.
- `@graphein/node` validates render sizes (width/height 1–8192 CSS px, dpr 0.25–4, at most
  67,108,864 raster pixels) and throws `RangeError`; `graphein-mcp` returns these as tool
  errors, keeps leading-zero CSV identifiers as strings, and only serves bundled resources.
- All packages report their real `VERSION`.

## Public API curation and `graphein/internal`

The root `graphein` entry point is now curated for chart authoring,
validation/repair, analysis, rendering, formatting, scales, colors, themes, and
selection state. Renderer plumbing moved to the unstable `graphein/internal`
subpath. That subpath is intended for Graphein leaf packages and advanced
integrations, and is not covered by semver.

Moved root names:

`aggregateDashboardReports`, `animate`, `AnimateOptions`, `AnimationHandle`, `applyA11y`,
`applyPick`, `arc`, `ArcOptions`, `area`, `AreaOptions`, `AreaPoint`,
`autoInsightAnnotations`, `AxisInput`, `BackingSize`, `backOut`, `BinLayout`, `bounceOut`,
`boxesOverlap`, `buildCartesianInteraction`, `buildCartesianModel`, `buildComboModel`,
`buildDataTableFallback`, `buildFacetModels`, `buildHistogramModel`, `BuildOptions`,
`CanvasLayer`, `CanvasPillStyle`, `CanvasTextCmd`, `CARTESIAN_TYPES`, `CartesianChartSpec`,
`CartesianInteractionBuilder`, `cartesianInteractionBuilders`, `CartesianModel`,
`CartesianRenderer`, `cartesianRenderers`, `ChartSummary`, `chartTitleText`,
`checkExpression`, `clamp01`, `ComboAxisModel`, `ComboLayerModel`, `ComboModel`,
`ComboSide`, `compileExpression`, `compilePredicate`, `computeBackingSize`, `computeBins`,
`computeFrame`, `ControllerSelect`, `createDiv`, `createInspector`, `createRoughPen`,
`cubicIn`, `cubicInOut`, `cubicOut`, `Curve`, `curveCatmullRom`, `curveLinear`,
`curveMonotoneX`, `curveStep`, `curveStepAfter`, `curveStepBefore`, `CustomRenderer`,
`customRenderers`, `DashboardCell`, `DashboardPlacementOptions`, `DebugViewDeps`,
`DebugViewResult`, `DEFAULT_ENTRANCE_DURATION`, `DEFAULT_ROUGH_STYLE`,
`DEFAULT_UPDATE_DURATION`, `defaultSpan`, `dependentParams`, `DIM_ALPHA`,
`drawAnnotationLabels`, `drawAnnotations`, `drawAxesUnderlay`, `drawDebugCanvas`,
`drawFacet`, `drawLegend`, `drawOverlay`, `drawTitle`, `drawTrendlineLabels`,
`drawTrendlines`, `DroppedChrome`, `EasingFunction`, `easings`, `elasticOut`, `ellipsize`,
`Emphasis`, `ensureSketchFont`, `EntranceContext`, `expoInOut`, `expoOut`,
`FACETABLE_TYPES`, `FacetLayout`, `FacetPanel`, `facetReport`, `fillParentStyle`,
`FillStyle`, `fitLabel`, `fontString`, `Frame`, `FrameDensity`, `FrameInput`,
`FUNCTION_NAMES`, `getDevicePixelRatio`, `HachureSegment`, `hashString`,
`HistogramBinDatum`, `HistogramModel`, `Hover`, `inheritInto`, `Inspector`,
`InspectorOptions`, `InteractionController`, `InteractionModel`, `interpolateArray`,
`interpolateNumber`, `interpolateNumberArray`, `interpolateObject`, `isBrowser`,
`isFaceted`, `isNumberFormat`, `isSlicerType`, `keyFields`, `labelBox`, `LabelLedger`,
`LabelRecord`, `LabelRole`, `labelsOverlap`, `LegendHitRegion`, `LegendItem`,
`legendSwatchWidth`, `LegendSymbol`, `line`, `linear`, `LineOptions`, `MarkOptions`,
`MAX_BACKING_STORE_AREA`, `MAX_BACKING_STORE_SIDE`, `measureContentSize`, `measureText`,
`mergeRenderEvidence`, `MIN_VIABLE_PLOT_SIZE`, `monotoneXTangents`, `mulberry32`,
`NO_PADDING`, `OverlayTextOpts`, `overlayTextToCanvasCmd`, `paintCanvasText`,
`paintLegendSwatch`, `parseNumberFormat`, `PathSink`, `placeViews`, `polygonHachureLines`,
`PositionedLegendItem`, `prefersReducedMotion`, `quadIn`, `quadInOut`, `quadOut`,
`recordCanvasLabel`, `recordDomLabels`, `recordLabel`, `relativeLuminance`, `RenderContext`,
`renderDebugView`, `repairReport`, `resolveCurve`, `resolveDashboardLayout`,
`resolveDashboardSections`, `ResolvedEntrance`, `ResolvedLayout`, `ResolvedSeries`,
`ResolvedSketch`, `resolveEmphasis`, `resolveEntrance`, `resolveFilterValues`,
`resolveInsightOptions`, `resolveSketch`, `resolveUpdate`, `Rng`, `rotatePoint`,
`RoughContext`, `RoughPen`, `RoughStyle`, `roundedRect`, `sampleArc`, `scopeViewDiagnostic`,
`SectionPlan`, `SelectConfig`, `serializeSpec`, `seriesColorDomain`, `setMeasureContext`,
`setStyle`, `SharedScales`, `sinInOut`, `SKETCH_FONT_FAMILY`, `SKETCH_FONT_NAME`,
`slicerParamName`, `SPEC_ATTR`, `specFields`, `SR_ONLY_STYLE`, `stripCellHeight`,
`stripData`, `summarizeChart`, `SuppressedLabel`, `Surface`, `TextMetricsLite`, `Tick`,
`TICK_SIZE`, `TitleInput`, `Tooltip`, `TooltipContent`, `tooltipEnabled`, `TooltipRow`,
`truncateTo`, `TYPE_ATTR`, `UpdateContext`, `WiredView`, `wireViews`, `XKind`, `XModel`,
`YModel`.

