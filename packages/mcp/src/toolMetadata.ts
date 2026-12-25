export interface McpToolMetadata {
  readonly name: string;
  readonly title: string;
  readonly description: string;
}

export const MCP_TOOL_METADATA = Object.freeze([
  {
    name: 'render_chart',
    title: 'Render a Graphein chart',
    description: 'The one-call loop: validate a ChartSpec, auto-repair safe mistakes, render it, and return the PNG (or SVG) plus a vision-free critique (render report, lint warnings, repairs applied). `path` reads the rows from a data file; `output_path` saves the image. If the spec cannot be made valid, returns structured errors with JSON-Patch fixes instead of an image. Every type renders, including kpi, table, matrix, slicers and dashboard (as static snapshots). Vega-Lite, Chart.js, Plotly, ECharts and Highcharts specs are translated first.',
  },
  {
    name: 'critique_chart',
    title: 'Critique a Graphein chart without an image',
    description: 'Validate a ChartSpec, auto-repair safe mistakes, render it headlessly, and return only the RenderReport, deterministic summary, lint warnings, and repairs applied — no base64 PNG. Use this when you need diagnostics but not an image.',
  },
  {
    name: 'validate_chart',
    title: 'Validate a Graphein chart spec',
    description: 'Validate a ChartSpec without rendering. Returns structural errors (each with a JSON-Patch fix when unambiguous, plus did-you-mean suggestions) and best-practice lint warnings. Fast feedback before rendering.',
  },
  {
    name: 'recommend_chart',
    title: 'Recommend Graphein chart specs',
    description: 'Profile tidy rows, CSV/TSV text or a data file, and return its columns (types, gaps, ranges) with ranked ChartSpecs, rationale, alternatives, and explicit needs-decision/no-candidate findings. Use this before guessing a chart type or encoding; no supplied data is changed.',
  },
  {
    name: 'recommend_dashboard',
    title: 'Compose a Graphein dashboard from data',
    description: 'Turn tidy rows, CSV/TSV text or a data file into a complete DashboardSpec: filters, headline figures, trends, breakdowns and a table that filter each other. Reads text numbers and dates and unfolds a column per period on its own. Returns the spec with the choices to confirm; render or edit it like any other.',
  },
  {
    name: 'transform_data',
    title: 'Preview a Graphein data transform',
    description: 'Run a chart `transform` pipeline (parse, aggregate, filter, calculate, timeUnit, bin, fold, sort, limit, top, window, pivot, lookup, impute, density) and preview the resulting rows and columns. Use it to check a grouping or calculation, then put the same `transform` array in the ChartSpec.',
  },
  {
    name: 'repair_chart',
    title: 'Repair a Graphein chart spec',
    description: 'Apply Graphein repairs and return the corrected spec, JSON Patch ops, per-patch rationales, and whether it is now valid. The default safe level applies validator-provided fixes; level "data" may infer missing encodings and field-name typo fixes from the spec\'s own data. Also translates Vega-Lite, Chart.js, Plotly, ECharts and Highcharts specs, naming the settings that could not be carried over.',
  },
  {
    name: 'list_chart_types',
    title: 'List Graphein chart types',
    description: 'Return every supported chart type with its purpose, required and optional channels, how it treats repeated rows, and a minimal runnable starter. Set `details` for field roles, requirements and cardinality guidance.',
  },
  {
    name: 'get_chart_schema',
    title: 'Get the schema of one Graphein chart type',
    description: 'Return the exact fields of one chart type (or "dashboard") as JSON Schema, with its requirements and a starter spec. Parts every chart shares, such as transform and theme, are named there and returned when asked for by name. Much smaller than the full graphein://schema resource.',
  },
  {
    name: 'summarize_chart',
    title: 'Summarize a Graphein chart',
    description: 'Return a deterministic, plain-English description of what the chart\'s data shows (e.g. "Users grew 46% over six months, peaking in June"). Doubles as alt-text; needs no LLM.',
  },
] satisfies readonly McpToolMetadata[]);

export function mcpToolMetadata(name: string): McpToolMetadata {
  const tool = MCP_TOOL_METADATA.find((item) => item.name === name);
  if (!tool) throw new Error(`Unknown Graphein MCP tool: ${name}`);
  return tool;
}
