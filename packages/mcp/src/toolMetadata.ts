export interface McpToolMetadata {
  readonly name: string;
  readonly title: string;
  readonly description: string;
}

export const MCP_TOOL_METADATA = Object.freeze([
  {
    name: 'render_chart',
    title: 'Render a Graphein chart',
    description: 'The one-call loop: validate a ChartSpec, auto-repair safe mistakes, render it to a PNG, and return the image plus a vision-free critique (render report, lint warnings, repairs applied). If the spec cannot be made valid, returns structured errors with JSON-Patch fixes instead of an image. Every type rasterizes headlessly — kpi, table, matrix, slicers and dashboard render static canvas snapshots.',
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
    description: 'Profile tidy rows and return ranked ChartSpecs with rationale, profile evidence, alternatives, and explicit needs-decision/no-candidate findings. Use this before guessing a chart type or encoding; no supplied data is changed.',
  },
  {
    name: 'repair_chart',
    title: 'Repair a Graphein chart spec',
    description: 'Apply Graphein repairs and return the corrected spec, JSON Patch ops, per-patch rationales, and whether it is now valid. The default safe level applies validator-provided fixes; level "data" may infer missing encodings and field-name typo fixes from the spec\'s own data.',
  },
  {
    name: 'list_chart_types',
    title: 'List Graphein chart types',
    description: 'Return every supported chart type with purpose, required channels/properties, field roles, aggregation semantics, cardinality guidance, supported features, and a minimal runnable starter. Use this before reading the full schema.',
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
