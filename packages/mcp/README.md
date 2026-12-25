# graphein-mcp

A [Model Context Protocol](https://modelcontextprotocol.io) server for
[**Graphein**](https://github.com/spatney/graphein) — the agent-first data-visualization
library. It wraps Graphein's whole agent feedback loop (**validate → repair → render →
critique**) into one tool call, and serves Graphein's **schema and guides as resources**,
so a model that has never seen the API can still build correct charts at runtime.

> Graphein's real moat isn't the charts — it's that the library is self-describing,
> self-validating, and self-correcting. This server delivers all of that to any MCP
> client, turning "the model doesn't know Graphein" from a dealbreaker into a non-issue.

## Run it

No install needed — point your MCP client at `npx graphein-mcp`:

```jsonc
{
  "mcpServers": {
    "graphein": { "command": "npx", "args": ["-y", "graphein-mcp"] }
  }
}
```

That's the standard shape for Claude Desktop, Copilot, Cursor, and friends. The server
speaks MCP over **stdio**.

Or install it:

```bash
npm install -g graphein-mcp   # then: graphein-mcp
```

To let it read data files and save charts, name the directory it may use (repeat
`--root` for more than one):

```jsonc
"args": ["-y", "graphein-mcp", "--root", "/home/me/reports"]
```

## Tools

| Tool | What it does |
| --- | --- |
| **`render_chart`** | The one-call loop. Validates a `ChartSpec`, auto-repairs safe mistakes, renders it, and returns the **image** (PNG or SVG) plus a **vision-free critique** (render report + lint warnings + repairs applied). `output_path` also saves the image. If the spec can't be made valid, returns structured errors with JSON-Patch fixes instead of an image. |
| **`critique_chart`** | Same validation/rendering policy, but report-only: no image block. |
| **`recommend_chart`** | Profile rows, CSV/TSV text or a file and return its columns, ranked specs with rationale, and unresolved data decisions. |
| **`recommend_dashboard`** | Turn rows, CSV/TSV text or a file into a complete dashboard spec: filters, headline figures, trends, breakdowns and a table that filter each other. |
| **`transform_data`** | Run a `transform` pipeline and preview the rows and columns a chart would receive. |
| **`list_chart_types`** | Every chart/slicer type with purpose, channels, and a runnable starter. `details: true` adds field roles, requirements and cardinality guidance. |
| **`get_chart_schema`** | The exact fields of one chart type (or `dashboard`) as JSON Schema: about 4k tokens instead of the 60k of the full schema. |
| **`validate_chart`** | Validate without rendering. Returns structural errors (each with a JSON-Patch `fix` when unambiguous, plus "did you mean" suggestions) and warnings, including options that have no effect. |
| **`repair_chart`** | Apply every safe, unambiguous fix and return the corrected spec, the patch ops applied, and whether it's now valid. |
| **`summarize_chart`** | Deterministic, plain-English description of what the data shows (doubles as alt-text; no LLM). |

The render, critique, validate and repair tools also take a Vega-Lite, Chart.js, Plotly,
ECharts or Highcharts spec. It is translated first, and the reply names what could not be
carried over.

`render_chart` and `critique_chart` accept `spec` plus optional `path`, `width`, `height`,
`dpr`, `repair` (default `true`), `repairLevel` (`'safe'` default; `'data'` explicitly
permits data-aware authoring inference), and `quality`. Every type renders — kpi, table,
matrix, slicers and dashboard as a static snapshot — so the whole catalog returns an
image + report. An omitted size comes from `spec.dimensions`, else 800 × 500.
`width`/`height` are limited to 1–8192 CSS pixels, `dpr` to 0.25–4, and the
rasterized canvas to 67,108,864 pixels; invalid sizes return a structured tool
error instead of allocating an unsafe canvas.

### Data: inline, as text, or from a file

Wherever a tool takes rows, it accepts any of:

- a JSON array of row objects;
- **text** with a header row — CSV, TSV, semicolon- or pipe-separated, or a Markdown
  table — or JSON text;
- a **file**: pass `path: "sales.csv"` beside the spec, or write
  `"data": { "path": "sales.csv" }` in it. The second form also works for dashboard views
  and `lookup` tables. Supported: `.csv`, `.tsv`, `.txt`, `.json`, `.jsonl`, `.ndjson`, up to 50 MB.

Prefer a file for more than a few dozen rows: the model then never has to write them.

Columns are typed as a whole. A column is numeric when every value present is a number,
in the forms spreadsheets write: `1,234.5`, `$1,200`, `(50)` for −50, `12%` (read as 0.12),
`1e5`. Blank cells, `NA`, `n/a`, `null` and `-` in such a column are `null`. Everything
else stays text, including identifiers with leading zeros or too many digits to be exact.
`dataNotes` in the reply names judgement calls, such as a column kept as text because of
one stray value.

**File access is confined** to the directories given with `--root` (or the
`GRAPHEIN_MCP_ROOT` environment variable, separated like `PATH`), else to the working
directory. Paths and symbolic links that lead outside are refused, only data files can be
read and only `.png`/`.svg` written, and `--no-files` turns access off. If the working
directory is the file-system root, access stays off until a root is named.

### Replies stay small

Replies are compact JSON. Specs in them name a file by its reference and carry inline
data of up to 200 values. Larger data is left out, never shortened: `dataOmitted` says how
many rows to put back, and where, before using that spec.

### Saving charts and SVG

`output_path: "charts/sales.png"` saves the image (creating the folder) and returns the
absolute path in `savedTo`. The format follows the extension, or set `format: "svg"`. SVG
comes back as an embedded `image/svg+xml` text resource, unless it was saved. It needs a
`graphein` version with SVG output; otherwise the tool says so.

### Opt-in presentation improvement

The default remains **one render**. Set `"quality":true` (or
`"quality":{"maxPasses":3}`) to reuse core's bounded controller:

- At most **three total whole-visual render attempts**, including initial and
  restoration passes. Never per diagnostic or dashboard child.
- Only absent, eligible presentation defaults can change. Explicit settings,
  palettes/domains, encodings, and data are protected; semantic decisions stay with
  the caller. `repair` / `repairLevel` remain separate authoring policies.
- Every candidate validates; no progress, regressions, repeated actions, or failures
  stop the loop. Mutable targets reserve a rollback pass, so `maxPasses:1` or `2`
  only evaluate the initial render.
- Opted-in results include **`effectiveSpec`** and **`quality`**
  (`renderPasses`, `selectedPass`, `iterations`, `applied`, `rejected`, `stopReason`).
  The PNG and full `report` match that selected spec. Remaining warnings and
  incomplete evidence are not hidden.
- **`authoring`** includes a brief input-row `profile` and selected-family
  `capabilities` when available. Dashboard `authoring.views` identifies own-data profiles and
  shared-data inheritance. This is supplied-input evidence before transforms,
  filters, or selection effects, distinct from the final report's effective-row/draw
  evidence. Differing counts or invalid-value findings are expected after explicit
  preparation; profiling does not execute that pipeline or invent an encoding.

Rendering/critique responses expose the same JSON in the text block and MCP
`structuredContent`; existing top-level counts/diagnostics on image results remain
available. Invalid specs return structured validation errors and
`quality.stopReason:'invalid-spec'` with zero render passes, not an image.

### Data-driven authoring

`recommend_chart` returns `recommendations` with the data's `profile`, `findings`, and
`status` (`ready`, `needs-decision`, `no-candidate`). The profile lists every column with
its type, cardinality, missing values and range. Candidates include evidence and
alternatives; a valid candidate may still require
a choice about duplicate positions, dates/identifiers, missing data, aggregation, or
geometry. Optional `targetSize:{width,height}` guides recommendations without
filtering/grouping rows. Neither `recommend_chart` nor `list_chart_types` rewrites data to
make a recommendation appear successful.
`recommend_dashboard` returns one `spec` and `findings` that say what it adds up and what it
averages. Pass the spec on to `render_chart`, with `path` in place of `data` for a file.
Validation/rendering/critique warning payloads preserve exact per-field
`evidence` counts and `requiresDecision`, so data-quality decisions are not lost
when the core findings are sent through MCP.

Charts plot rows as they are, so totals, rankings and running averages belong in the
spec's `transform`. `transform_data` shows the result first:

```json
{ "path": "sales.csv",
  "transform": [ { "top": 5, "field": "country", "by": "sales" } ] }
```

`get_chart_schema` takes a chart type, `"dashboard"`, or the name of a part that every
chart shares and its schema only mentions: `transform`, `theme`, `params`, `filter`,
`sketch`.

### Example result

Calling `render_chart` with a valid line spec returns an `image` block and a `text` block:

```json
{
  "ok": true,
  "rendered": true,
  "type": "line",
  "pixelSize": { "width": 800, "height": 500 },
  "summary": "Users rose 43% from 4200 to 6010 between 2024-01 and 2024-03.",
  "marks": 3, "series": 1, "colors": 1,
  "diagnostics": [],
  "lint": [],
  "repairsApplied": []
}
```

## Resources

The server delivers Graphein's API knowledge at runtime — read these instead of relying
on training data:

| URI | Contents |
| --- | --- |
| `graphein://agent-guide` | Task-oriented guide: the workflow, choosing a chart type, the loop, recipes. **Read this first.** |
| `graphein://schema` | The machine-readable JSON Schema for every `ChartSpec` / `DashboardSpec` field. |
| `graphein://spec-reference` | The exhaustive field-by-field reference. |

## Prompt

`create_chart` — primes the workflow from a `goal` (and optional `data`): read the
guide, shape tidy data, emit a spec, render, and apply fixes instead of regenerating.

## Embed it

The server is also a library, so you can mount it on any transport:

```ts
import { createServer } from 'graphein-mcp';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const server = createServer({ root: '/home/me/reports' }); // or root: false for no file access
await server.connect(new StdioServerTransport());
```

The individual tool handlers (`renderChartHandler`, `validateChartHandler`,
`repairChartHandler`, …) are exported as plain functions too. Those that read data take
a `FileAccess` from `resolveFileAccess(root)` as their second argument.

## How it works

`graphein-mcp` is a thin wrapper over [`graphein`](https://github.com/spatney/graphein)
(validation, repair, lint, deterministic summaries) and
[`@graphein/node`](https://github.com/spatney/graphein/tree/main/packages/node) (headless
PNG rendering via `@napi-rs/canvas`). The core engine stays dependency-free; this package
owns the MCP plumbing.

## License

MIT
