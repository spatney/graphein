/**
 * `graphein-mcp` — a Model Context Protocol server for Graphein.
 *
 * Exposes the agent feedback loop (validate → repair → render → critique) as MCP
 * tools and serves Graphein's schema + guides as resources, so a model that has
 * never seen Graphein's API can still produce correct charts at runtime. Run the
 * stdio server via the `graphein-mcp` bin, or embed it with {@link createServer}.
 */
export { createServer, VERSION } from './create-server.js';
export {
  critiqueChartHandler,
  listChartTypesHandler,
  renderChartHandler,
  validateChartHandler,
  repairChartHandler,
  recommendChartHandler,
  summarizeChartHandler,
  type ToolResult,
  type McpContent,
  type RenderArgs,
  type CritiqueArgs,
  type RepairChartArgs,
  type RecommendChartArgs,
} from './handlers.js';
export { parseInlineData, parseTabularText, TabularParseError, type TabularRow } from './tabular.js';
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
