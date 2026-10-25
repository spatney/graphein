# AGENTS.md

Instructions for AI/coding agents working with **Graphein** — an agent-first data
visualization library. Graphein is designed so you can produce great charts by emitting
a single JSON object. This file is the quick orientation; the deep reference lives in
[`docs/agent-guide.md`](./docs/agent-guide.md) and [`docs/spec-reference.md`](./docs/spec-reference.md).

## Using Graphein to build a chart

**The one rule:** emit a single JSON-serializable `ChartSpec` with a `type`, a flat
`data` array, and (for cartesian charts) an `encoding` mapping columns to channels.

```ts
import { render, validateSpec } from 'graphein';

const spec = {
  type: 'line',
  data: [
    { month: '2024-01', users: 4200 },
    { month: '2024-02', users: 4650 },
    { month: '2024-03', users: 5010 },
  ],
  encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'users' } },
  title: 'Monthly active users',
};

const { valid, errors } = validateSpec(spec); // check BEFORE rendering
const chart = render('#app', spec);
// chart.update(next) · chart.resize() · chart.destroy()
// chart.report() → machine-readable diagnostics to verify the render looks right
```

### Workflow

**The short version: call `draft()`.** It runs the whole loop — repair → validate →
render → report → summarize — and hands back everything you need for the next
iteration, in the browser or headless:

```ts
import { draft } from 'graphein';

const { spec, valid, errors, repairs, report, summary } = draft(mySpec, {
  container: '#app',        // or `target` for a headless 2D canvas — omit both to skip rendering
  repairLevel: 'data',      // let repair infer fixes from the spec's own data
});
if (!valid) fix(errors);    // rendering is skipped while errors remain
if (!report?.ok) adjust(report.diagnostics);
```

Rendering stays **single-pass by default**. Opt in with `quality: true` (an option
to `draft`, **not** a spec field) to try eligible presentation defaults within
**three total whole-visual render attempts**, including the initial render and any
rollback. It never changes data, aggregation, encodings, scales, explicit palettes,
or other caller settings. Structural/data repair remains the separate `repair` /
`repairLevel` policy above; use `repair: false` for no authoring repairs.

Read the returned `spec` and `report` as a pair: they describe the selected final
frame. `quality` contains `renderPasses`, `selectedPass`, `iterations`, retained
`applied` actions, `rejected` actions with reasons, and `stopReason`. A candidate
that loses measured content, weakens coverage, adds problems, or makes no measured
progress is restored within that same budget. Warnings are never hidden. Without a
target, `quality.evaluated` is false and `stopReason` is `'no-target'`. Browser
charts return `instance`; dashboards return `dashboardInstance`; destroy whichever
you mount. Node `renderChart(spec, { quality: true })` and MCP
`render_chart` / `critique_chart` reuse this controller and expose the same history.

The steps, when you want them individually:

1. **Shape data as a tidy table** — one row per observation, one column per variable.
   Don't pre-pivot; add a `series` channel to split groups.
2. **Pick the type.** `listChartTypes()` returns every chart/slicer type with its purpose, required
   channels and a runnable example; `starterSpec(type)` gives you a minimal *valid*
   spec to fill in. From data alone, `recommendChart(rows)` ranks the types that fit.
   Use `profileData(rows)` for missing/invalid counts, finite numeric/date evidence,
   cardinality and ambiguity. `recommendChart(rows, { detailed:true, intent:'comparison',
   targetSize:{width:640,height:400} })` additionally returns `profile`, `findings`,
   and `status` (`ready`, `needs-decision`, `no-candidate`). A valid candidate can
   still require a decision; never infer aggregation, date meaning, missing values,
   or geometry from a score alone. `listChartTypes()[i].capabilities` describes
   field roles, requirements, cardinality caveats and actual aggregation behavior.
   Dashboards compose these visuals rather than appearing as a standalone catalog entry.
3. **`validateSpec(spec)`** and fix every `error` (warnings are advisory). Validation
   is pure and dependency-free — always run it on generated specs. Errors with an
   unambiguous correction carry a `fix` (JSON Patch) and/or `suggestion`; call
   **`repairSpec(spec)`** to auto-apply the safe ones and re-validate in one step.
   `repairSpec(spec, { level: 'data' })` goes further and uses the spec's own `data`
   to fix a typo'd `field`, scaffold a missing `encoding`, or infer a missing `type` —
   only when the inference is unambiguous, and every change comes back in
   `appliedDetails` with a rationale, so nothing is silent.
4. `render(container, spec)` (or `<Chart spec={…} />` from `@graphein/react`).
5. **Verify with `chart.report()`** — a vision-free `RenderReport` (mark count, clipped
   or colliding labels, legend overflow, low-contrast colors, degenerate/clipped axes).
   If `report.ok` is false, adjust the spec and re-render. Closes the agent critique loop.

### Chart types at a glance

| Goal | `type` | Key channels |
| --- | --- | --- |
| Trend over time | `line` (`area:true` to fill) | `x` temporal, `y`, `series?` |
| Part-to-whole over time | `area` + `stack:true` | `x`, `y`, `series` |
| Compare categories | `bar` (`stack:true` to stack) | `x`, `y`, `series?` |
| Correlation / distribution | `scatter` | `x`, `y`, `size?`, `color?` |
| Two measures / different units | `combo` (bar + line) | shared `x`, `layers[]` (`mark`, `y`, `axis?`) |
| Distribution of one measure | `histogram` (auto-bins) | `x` quantitative (+ `bin`, `density?`) |
| Composition of a total | `pie` / donut | `theta`, `color` |
| Density across two categories | `heatmap` | `x`, `y`, `color` |
| Spread / distribution by group | `box` | `x` category, `y` observations, `series?` |
| Conversion through stages | `funnel` | `stage`, `value` |
| Flows between nodes | `sankey` | `source`, `target`, `value` |
| Values over map regions | `choropleth` | `key`, `color` (+ top-level `geo`) |
| Hierarchical part-to-whole | `treemap` | `category`, `value` (+ `group?`, `color?`) |
| Single value vs. a scale | `gauge` | `value`, `max` (+ `target?`, `compare?`, `bands?`, `legend?`) |
| KPI vs. target (compact) | `bullet` | `value` (+ `target?`, `ranges?`) |
| Daily values over a year | `calendarHeatmap` | `date`, `color` |
| Running total / bridge | `waterfall` | `stage`, `value` (signed deltas) |
| Before / after across series | `slope` | `x`, `y`, `series` |
| Gap between two groups | `dumbbell` | `category`, `value`, `group` |
| Profile across several measures | `radar` | `category` (spokes), `value`, `series?` (+ `max?`) |
| Schedule / timeline | `gantt` | `task`, `start`, `end` (+ `group?`, `progress?`) |
| Nested part-to-whole in rings | `sunburst` | `value` (+ top-level `levels`) |
| Price action (OHLC) | `candlestick` | `x`, `open`, `high`, `low`, `close` |
| Sized points by coordinates | `bubbleMap` | `longitude`, `latitude` (+ `size?`, `color?`, `geo?`) |
| Progress rings / polar area | `radialBar` | `category`, `value` (+ `max?`, `layout?`) |
| Single number → headline scorecard | `kpi` | `value` (+ `label`, `delta`, `sparkline`, `comparisons`) |
| Tabular detail | `table` | `columns` (+ optional totals, groups, conditional bars/icons/rules) |
| Pivot / cross-tab | `matrix` | `rows`, `columns`, `values` (+ optional `showAs` percentages) |
| Slice/filter a field | `dropdown` · `list` · `search` · `range` · `dateRange` | `field` (+ `param?`) |
| Cross-filtered page | `dashboard` | `views`, `interactions` |

### Interactivity & dashboards

Visuals can publish and consume **selections** (plain JSON — no callbacks). A
selection is *data*; other visuals consume it as a **highlight** (emphasize matches,
dim the rest) or a **filter** (subset rows). Three optional `BaseSpec` fields wire it:

- `params` — named selections a visual publishes (a chart click, a slicer change).
- `highlight: { param }` — emphasize rows matching a param; dim the rest.
- `filter: [{ param } | literal]` — subset rows to those matching every clause.

**Slicers** (`dropdown`, `list`, `search`, `range`, `dateRange`) are first-class
visuals that read one `field` and publish to a `param` (defaulting to the field name,
so a chart's `filter:[{param:'region'}]` auto-connects to a `field:'region'` slicer).

**Dashboards** compose it all in one JSON: a `dashboard` spec lays `views` out on a
grid, shares one dataset + selection store, and `interactions:'auto'` cross-wires the
page — a slicer filters every view whose data carries its field; clicking a chart
cross-filters the page while the clicked chart dims its own marks. Render with `renderDashboard(container, spec)`.

```ts
import { renderDashboard, validateSpec } from 'graphein';
const dash = {
  type: 'dashboard',
  data: rows,
  layout: { sections: [{ title: 'Overview', views: ['region', 'total'] }, { title: 'Trends', views: ['trend'] }] },
  views: [
    { id: 'region', title: 'Region filter', spec: { type: 'dropdown', field: 'region', multiple: true }, w: 3, h: 2 },
    { id: 'total', title: 'Total sales', accent: '#14b8a6', spec: { type: 'kpi', value: { field: 'sales', aggregate: 'sum' } }, w: 3, h: 2 },
    { id: 'trend', spec: { type: 'line', encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'sales' }, series: { field: 'region' } } }, w: 9, h: 3 },
  ],
  interactions: 'auto',
};
validateSpec(dash); // validates dashboards too
const d = renderDashboard('#app', dash); // d.getSelection() · d.setSelection() · d.on('selectionchange', fn)
```

Dashboard layout supports stacked `layout.sections`, per-view card chrome
(`title`, `subtitle`, `accent`, `frame`, `background`, `padding`), responsive view
spans, presets (`auto`, `kpi-first`, `sidebar`), and page chrome (`maxWidth`,
`density`, `padding`). Use these for polished BI pages while keeping specs plain JSON.

### Gotchas

- **Text fits itself; you don't have to pre-shorten labels.** Axis ticks, legend
  entries, titles and data labels ellipsize into the space actually available (the
  full string stays in the DOM `title` for hover and assistive tech). Axis gutters,
  rotated label bands and vertical legends are capped so one 60-character name can't
  swallow the plot, x labels rotate 0° → 45° → 90° only as far as they must, and a
  legend that can't show everything says so with a "+N more" chip rather than silently
  dropping series. The report tells you when any of that happened.
- **`report()` covers every chart type, not just cartesian ones.** Text diagnostics
  come from a ledger of what was actually drawn, so `text-clipped` (a label was
  shortened — `info`, or `warning` when it lost over half its text), `label-collision`
  (two labels overlap) and `text-occluded` (a label runs off the canvas) fire for pie
  callouts, sankey node names and treemap tiles exactly as they do for tick labels.
  Also new: `too-many-categories` and `truncated-baseline` (a bar axis cut above zero,
  which carries a `fix` to remove it).
- **Count observations and drawn marks separately.** Legacy `report.markCount`
  remains a bound-row count, not proof of visible drawing. Inspect
  `report.evidence.marks`, `evidence.data`, `evidence.labels`, and
  `evidence.coverage`; incomplete coverage is not a clean bill of health. Browser
  and headless dashboards expose child reports in `report.views`, with `viewId`
  and view-scoped diagnostic paths. A `fix` with `action.safety:'requires-review'`
  is a decision for the caller, not permission for automatic repair.
  Browser rows retained behind scrolling/windowing are `evidence.data.deferredRows`,
  not discarded observations; complete mark coverage does not imply complete row accounting.
- An explicit `palette:[]` is invalid and is never auto-replaced. An empty
  `theme.color.palette` retains the existing sanitizer fallback but warns with
  `empty-theme-palette` / `requiresDecision:true`; choose a palette explicitly.
- Dates may be `Date` objects **or** ISO strings (`"2024-01"`); both coerce for
  `temporal` fields. Bare strings are local time, `YYYY` means local Jan 1, strict
  calendars reject impossible dates, and date-only range bounds include the whole
  local period. Temporal selections match by instant, so a `Date` and equivalent
  ISO string compare equal.
- Type inference is numbers-first and shared across validate/render/lint/repair/profile/
  recommend/insights; `"2019"` is quantitative unless the spec says temporal, and
  quantitative/temporal inference needs at least 80% usable sampled values. Dot-path
  fields work in transforms and accessors; `countDistinct` ignores missing values and
  returns `null` when none remain.
- Default numeric formatting preserves tiny nonzero values and scientific exponent
  digits. Explicit numeric formats apply to numeric strings; unformatted strings
  (including leading-zero IDs) stay unchanged.
- Line runs break at unrepresentable log coordinates; isolated drawable area
  observations use point markers rather than disappearing.
- Categorical band/point axes can render `Date` values; log axes inside a single
  decade still get ticks; SI formatting promotes after rounding; invalid CSS colors
  are rejected and translucent contrast is alpha-composited.
- `ThemeInput` accepts typed nested partial overrides. Shared compact chart chrome
  tightens spacing without shrinking fonts.
- `sankey` needs `source`/`target`/`value`; `choropleth` needs a top-level `geo`
  FeatureCollection plus `key`/`color` and a `featureId` naming the join property.
- `sunburst` needs a top-level `levels` array (innermost ring first) plus `encoding.value`.
  `bubbleMap` takes degrees in `longitude`/`latitude` — nothing is geocoded — with an
  optional `geo` basemap and `projection` (`'albers'` suits the United States). `gantt`
  annotations use `axis:'x'` for dates (a "Today" rule) and `axis:'y'` for task lanes;
  `candlestick` uses `x` type `'ordinal'` for a gap-free trading-session axis.
- Everything is JSON-serializable — no functions in a spec (selections are data too).
- Cartesian channels plot rows as-is; `FieldDef.aggregate` is not a universal
  preparation step. **Pre-aggregate explicitly** (one row per bar), split with
  `series`, or use `matrix.values[].op`. `pie` honors `encoding.theta.aggregate`
  (sum by default); `funnel` sums each stage. KPI/gauge/bullet ValueRefs aggregate
  their values, defaulting to sum.
- Table/matrix conditional-format icons are Unicode glyphs; `matrix.values[].showAs`
  computes row/column/total denominators from leaf cells without requiring totals.
  DOM and headless table formatting match; browser sorting, scroll, and matrix
  expand/collapse persist across redraws, and windowed rows report `deferredRows`.
  Matrix rows are stepped (each group has its own row; `expandDepth`, `rowSort`,
  `subtotalPosition`); conditional formats apply to the visible detail level. Table
  values are never ellipsized — columns size to content, browsers scroll, static
  exports drop columns with a cue. Array cells render as `sparkline` columns.
- `pie`/donut `labels` accepts a `PieLabels` object — `placement:'auto'` (default)
  draws an **outside callout with a leader line** for any slice too thin to hold an
  inside label, so many small shares stay readable.
- Slicers + `dashboard` add cross-filter/cross-highlight; see "Interactivity" above.
  Slicers use native/ARIA controls with keyboard support, window large option sets,
  and filter text case/diacritic-insensitively. Dashboard auto interactions link
  views that actually use/share a field, not coincidental names in separate data.
- **The chart can explain itself.** `summarize(spec)` returns a deterministic NL one-liner
  (also on `render(...).report().summary` and the chart's `aria-description`) — alt-text
  with no LLM. Add `insights:true` to a `line`/`area`/`bar` to auto-mark the max ▲ and
  min ▼ (or `{ outliers:true }`) as labeled `point` annotations.
- **The chart publishes itself to the DOM.** `render`/`renderDashboard` set
  `data-graphein-spec` (the effective config, **minus all nested `data`**) and `data-graphein-type` on
  the root, so browser tools can find (`document.querySelectorAll('[data-graphein-spec]')`)
  and **live-edit** a chart: editing the attribute re-renders it, merging the edit with the
  chart's in-memory data (invalid edits are ignored). Opt out with
  `render(el, spec, { inspect:false })`.
- **Trendlines are derived, not hand-computed.** Set `trendline:true` on a `scatter`,
  `line`, or `area` for a linear line of best fit (one per `series`/`color` group; add
  `{ label:true }` for an R² readout). Needs a continuous/temporal x — a no-op warning on
  a categorical `bar`.
- **Faceting = small multiples from one field.** Set `facet:{field}` on a `line`, `area`,
  `bar`, or `scatter` to split it into a trellis grid of panels sharing identical scales
  (one shared y-domain, x categories, colors, legend). Don't pre-split the data or emit one
  chart per group — `facet:{field, columns?, sort?}` does it and stays comparable.
  Compact panels keep captions/marks; omitted default axes or auto legends are
  reported. Explicit columns and axes remain authoritative.
- A `waterfall` never treats an unknown delta as zero. Missing/non-finite deltas or
  cumulative overflow stop subsequent cumulative bars and the generated total,
  while retaining input/stage slots and reporting unrepresented rows. Repeated
  stage labels occupy separate slots.
- **The chart can debug itself.** Add `debug:true` to **any** spec to swap the chart for a
  diagnostic view — a live preview beside the resolved spec (JSON), a data sample (with
  inferred column types), validation errors/warnings, the render report, and the summary.
  The `type` is preserved, so clearing the flag restores the chart; `{ sections, rows }`
  narrows it. Browser/DOM only (headless gets a text fallback).
- Canvas backing stores are clamped by lowering effective DPR when a requested size
  would exceed safe limits. Reports include `evidence.backingStore` and an info
  diagnostic when clamped.
- Full field-by-field docs: [`docs/spec-reference.md`](./docs/spec-reference.md);
  machine-readable [`docs/chart-spec.schema.json`](./docs/chart-spec.schema.json)
  (generated from the TypeScript types — see Contributing); runnable specs in
  [`docs/examples/`](./docs/examples).

### Explore interactively

`npm run gallery` launches the React showcase. Open the **Playground** to edit a spec live
(validate → repair → render → report), browse every **chart** family as a copy-ready story,
and explore **Formatting**, **Interactivity** (a fully auto-wired cross-filtering dashboard
plus the five slicers), a **live** server-side-rendering page, a **live** **MCP** console,
and per-package guides — all from the sidebar.

## Contributing to this repo

- Monorepo via npm workspaces: `graphein` (engine, zero deps), `@graphein/react`
  (wrapper), `@graphein/node` (headless PNG rendering via `@napi-rs/canvas`),
  `graphein-mcp` (Model Context Protocol server — the loop + the API knowledge as
  one tool surface), `apps/gallery` (Vite harness), `tests/visual` (Playwright shots).
- `npm install` · `npm run build` · `npm test` · `npm run typecheck` · `npm run lint`.
- The core engine is **dependency-free** — do not add runtime dependencies to
  `graphein`. Keep exports explicit and tree-shakeable. (Native/runtime deps live in
  leaf packages like `@graphein/node`, never in core.)
- **The JSON Schema is generated, not hand-written.** `docs/chart-spec.schema.json`
  is projected from the TypeScript spec types (the single source of truth) by
  `npm run gen:schema`. After changing any spec type, run it and commit the result;
  a test (`schema-gen.test.ts`) fails CI if the committed schema drifts from the types.
  Edit the types' JSDoc, never the schema by hand.
- **Doc tables are generated too.** The chart-type and diagnostic tables in
  `docs/spec-reference.md` and the MCP tool table in `README.md` come from
  `spec/chartDefinitions.ts` + `spec/templates.ts`, the diagnostics catalog
  (`runtime/diagnostics.ts`) and `packages/mcp/src/toolMetadata.ts`. Every emitted
  report `code` must be in the catalog (`diagnostics.test.ts` scans the source). After
  changing any of them run `npm run gen:docs` (then `sync:resources`, below) and commit.
- **Contracts are tested, not assumed.** `runtime/contract.validateRender.test.ts`
  renders a corpus plus a seeded fuzzer (`GRAPHEIN_FUZZ_ITERATIONS` to run more):
  a spec that validates must render in the DOM and headlessly without throwing.
  `runtime/contract.parity.test.ts` compares DOM and headless reports per chart type.
- **Canonical gallery stories must render clean.** `npm run check:reports --workspace
  @graphein/gallery` renders every canonical story headlessly and fails on `!report.ok`.
- **Visual fidelity is gated by the stress matrix, not by eyeballing.**
  `packages/core/src/runtime/stress.test.ts` renders every chart type across hostile
  data (60-char labels, CJK text, 44 categories, a single row, all-equal, negative,
  mixed-sign, 1e9/1e-7 magnitudes) × four container sizes (240×160 → 980×300) ×
  light/dark, and judges each render by its own `RenderReport`. Rendering must never
  throw, never collapse the plot, never raise an `error`, and always draw marks.
  Remaining known gaps live in `stress.budget.ts` as a **ratchet**: a new
  `(chartType, diagnostic)` pair or a count above budget fails CI, and a budget that
  is no longer reached also fails so it gets lowered. After a genuine fidelity fix run
  `npm run stress:budget --workspace graphein` and commit the smaller numbers — never
  raise a budget without a stated reason.
- **The MCP server serves the docs as resources.** `graphein-mcp` ships committed
  copies of `docs/{chart-spec.schema.json,agent-guide.md,spec-reference.md}` under
  `packages/mcp/resources/` (a published package can't reach `../../docs`). After
  editing any of those docs, run `npm run sync:resources --workspace graphein-mcp`
  and commit; `resources-sync.test.ts` fails if a bundled copy drifts.
- Validate visual changes against the gallery/screenshot harness, not by assumption.
