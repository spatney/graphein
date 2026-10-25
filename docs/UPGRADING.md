# Upgrading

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

