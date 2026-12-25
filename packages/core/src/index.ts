/**
 * graphein — public entry point.
 *
 * Keep this barrel deliberately curated: user-facing authoring, validation,
 * analysis, rendering, formatting, scale, color, theme, and selection APIs live
 * here. Renderer plumbing is available from the unstable `graphein/internal`
 * subpath for packages that need it.
 */
export const VERSION = '0.23.0';

export type * from './types';
export type * from './spec/types';
export type * from './spec/dashboard';
export type * from './spec/selection';
export type * from './spec/transform/types';
export type {
  ValidationError,
  ValidationResult,
} from './spec/validate';
export type {
  RepairOptions,
  RepairResult,
  AppliedRepair,
} from './spec/repair';
export type { Translation } from './spec/foreign';
export type { JsonPatchOp } from './spec/jsonpatch';
export type {
  ChartDefinition,
  ChartEntrance,
  ChartFamily,
  CategoryInsightDefinition,
  InsightFamily,
} from './spec/chartDefinitions';
export type {
  ChartTypeInfo,
  ChartCapabilities,
  FieldRoleInfo,
  DataRequirement,
  CardinalityGuidance,
  AggregationCapability,
} from './spec/templates';
export type {
  ColumnProfile,
  DataFinding,
  DatasetProfile,
  DetailedColumnProfile,
  EncodingProfile,
  NumericEvidence,
  ProfileEncoding,
  ProfileField,
  ProfileOptions,
  TemporalEvidence,
  TypeAmbiguity,
} from './util/profile';
export type {
  RecommendOptions,
  RecommendationEvidence,
  RecommendationResult,
  RecommendedChart,
} from './analyze/recommend';
export type { RecommendDashboardOptions, RecommendedDashboard } from './analyze/recommendDashboard';
export type {
  ChartInsights,
  CategoryInsights,
  PointRef,
  ScatterInsights,
  SeriesInsights,
  ValueInsights,
} from './analyze/insights';
export type {
  RegressionFit,
} from './analyze/regression';
export type * from './theme/tokens';
export type {
  AppendOptions,
  RenderOptions,
  ChartInstance,
  SelectionChangeListener,
} from './runtime/render';
export type {
  DashboardInstance,
  RenderDashboardOptions,
} from './runtime/dashboard';
export type {
  AnyRenderReport,
  DashboardRenderReport,
  RenderDiagnostic,
  RenderEvidence,
  RenderReport,
  ReportSeverity,
  ReportInput,
} from './runtime/report';
export type {
  BackingStoreEvidence,
  BinningEvidence,
  DataRepresentation,
  EvidenceCoverage,
  LogicalMarkCount,
  MarkBoundary,
  MarkKind,
  PaintEvidence,
} from './render/evidence';
export type {
  DraftOptions,
  DraftResult,
  QualityAction,
  QualityIteration,
  QualityOptions,
  QualityResult,
  QualityStopReason,
} from './runtime/draft';
export type { HeadlessTarget } from './runtime/headless';
export type { PngOptions, SvgOptions, SvgResult } from './runtime/export';
export type {
  DiagnosticCatalog,
  DiagnosticCatalogEntry,
  DiagnosticCode,
} from './runtime/diagnostics';
export type {
  SelectionStore,
  SelectionListener,
} from './interaction/store';
export type { SelectionInput } from './interaction/select';
export type {
  BandScale,
  PointScale,
  ContinuousScale,
} from './scales/types';
export type {
  BandScaleOptions,
  ContinuousScaleOptions,
  ContinuousScaleType,
  LinearScaleOptions,
  LogScaleOptions,
  PointScaleOptions,
  PowScaleOptions,
  SymlogScaleOptions,
  TimeScaleOptions,
} from './scales';
export type { NumberFormatSpec } from './format/number';
export type { BuiltInWord, LocaleConfig } from './format/locale';
export type { Interpolator } from './color/interpolate';
export type { ColorScale } from './color/scales';
export type { OKLab, OKLCH } from './color/convert';
export type {
  AggOp,
  GroupedMap,
  PivotCell,
  PivotFlatRow,
  PivotHeaderNode,
  PivotOptions,
  PivotResult,
  PivotValueDef,
} from './pivot';
export type { DecimateOptions } from './decimate';
export type { LintFinding } from './spec/lint';

export {
  validateSpec,
  validateDashboard,
  assertValidSpec,
} from './spec/validate';
export { lintSpec } from './spec/lint';
export { repairSpec } from './spec/repair';
export { translateSpec } from './spec/foreign';
export { applyPatch, toPointer } from './spec/jsonpatch';
export {
  inferFieldType,
  inferFieldTypes,
  inferValueType,
} from './spec/infer';
export {
  CHART_DEFINITIONS,
  chartDefinition,
  chartTypeLabel,
  chartTypesWhere,
} from './spec/chartDefinitions';
export { listChartTypes, starterSpec } from './spec/templates';
export {
  applyTransform,
  applyTransforms,
  applyFilter,
  applyAggregate,
  applyBin,
  applyFold,
  applyTimeUnit,
  applyCalculate,
} from './spec/transform';

export {
  profileColumns,
  profileData,
} from './util/profile';

export { parseTable, TabularParseError, type ParsedTable } from './util/parseTable';

export {
  summarize,
  analyzeChart,
  computeSeriesInsights,
  linearRegression,
  recommendChart,
  recommendDashboard,
} from './analyze';

export {
  createSelectionStore,
  matchesValue,
  makeMatcher,
  filterRows,
  isEmptyValue,
  literalToValue,
  isParamClause,
} from './interaction';

export {
  render,
  renderDashboard,
  renderToContext,
  renderDashboardToContext,
  renderToSVG,
  toCSV,
  draft,
  buildRenderReport,
} from './runtime';
export {
  describeDiagnostic,
  DIAGNOSTIC_CATALOG,
} from './runtime/diagnostics';

export {
  formatNumber,
  formatValue,
  formatCountUp,
  formatDate,
  prettyDate,
  smartDate,
  withLocale,
  BUILT_IN_WORDS,
} from './format';
export {
  bandScale,
  continuousScale,
  pointScale,
  linearScale,
  logScale,
  powScale,
  symlogScale,
  timeScale,
} from './scales';
export {
  ticks,
  niceDomain,
  tickIncrement,
  tickStep,
  timeTickFormat,
  timeTicks,
} from './ticks';
export {
  clamp255,
  parseColor,
  rgbaToCss,
  toHex,
  withAlpha,
  interpolateRgb,
  interpolateOklab,
  categorical,
  categoricalSchemes,
  sequential,
  sequentialSchemes,
  diverging,
  divergingSchemes,
  rampFromStops,
  adaptPaletteForDarkBackground,
  sequentialColorScale,
  divergingColorScale,
  ordinalColorScale,
  contrastRatio,
  composite,
  readableTextColor,
  srgbToLinear,
  linearToSrgb,
  rgbToOklab,
  oklabToRgb,
  oklabToOklch,
  oklchToOklab,
} from './color';
export {
  lightTheme,
  darkTheme,
  themes,
  resolveTheme,
  resolveThemeChecked,
  withSketchFont,
} from './theme';
export {
  aggregateValues,
  resolveValueRef,
  groupBy,
  pivot,
} from './pivot';
export {
  decimate,
  lttbRun,
} from './decimate';
export { ExpressionError } from './spec/transform';
