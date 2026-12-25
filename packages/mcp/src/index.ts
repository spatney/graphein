/**
 * `graphein-mcp` — a Model Context Protocol server for Graphein.
 *
 * Exposes the agent feedback loop (validate → repair → render → critique) as MCP
 * tools and serves Graphein's schema + guides as resources, so a model that has
 * never seen Graphein's API can still produce correct charts at runtime. Run the
 * stdio server via the `graphein-mcp` bin, or embed it with {@link createServer}.
 */
export { createServer, VERSION, type ServerOptions } from './create-server.js';
export {
  critiqueChartHandler,
  getChartSchemaHandler,
  listChartTypesHandler,
  renderChartHandler,
  validateChartHandler,
  repairChartHandler,
  recommendChartHandler,
  recommendDashboardHandler,
  summarizeChartHandler,
  transformDataHandler,
  type ToolResult,
  type McpContent,
  type SpecArgs,
  type RenderArgs,
  type CritiqueArgs,
  type ImageFormat,
  type RepairChartArgs,
  type RecommendChartArgs,
  type RecommendDashboardArgs,
  type ListChartTypesArgs,
  type TransformDataArgs,
} from './handlers.js';
export { parseInlineData, parseTable, parseTabularText, TabularParseError, type ParsedTable, type TabularRow } from './tabular.js';
export { FileAccessError, resolveFileAccess, type FileAccess } from './files.js';
export {
  RESOURCES,
  readResourceFile,
  resourceByUri,
  type GrapheinResource,
} from './resources.js';
export type {
  ChartSpec,
  DashboardSpec,
  AnySpec,
  ValidationError,
  ValidationResult,
  JsonPatchOp,
  RenderReport,
  AnyRenderReport,
  DashboardRenderReport,
  QualityOptions,
  QualityResult,
  QualityIteration,
  QualityAction,
  QualityStopReason,
  DatasetProfile,
  RecommendationResult,
  RecommendedChart,
  ChartCapabilities,
} from './types.js';
