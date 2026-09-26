/**
 * graphein — public entry point.
 *
 * Keep this barrel deliberately curated: user-facing authoring, validation,
 * analysis, rendering, formatting, scale, color, theme, and selection APIs live
 * here. Renderer plumbing is available from the unstable `graphein/internal`
 * subpath for packages that need it.
 */
export const VERSION = '0.19.0';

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
  RecommendationResult,
  RecommendedChart,
} from './analyze/recommend';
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
} from './runtime/report';
export type {
  DraftOptions,
  DraftResult,
  QualityAction,
  QualityIteration,
  QualityOptions,
  QualityResult,
  QualityStopReason,
} from './runtime/draft';
export type {
  SelectionStore,
  SelectionListener,
} from './interaction/store';
export type {
  BandScale,
  PointScale,
  ContinuousScale,
} from './scales/types';
export type { NumberFormatSpec } from './format/number';
export type { Interpolator } from './color/interpolate';
export type { ColorScale } from './color/scales';

export {
  validateSpec,
  validateDashboard,
  assertValidSpec,
} from './spec/validate';
export { lintSpec } from './spec/lint';
export { repairSpec } from './spec/repair';
export { applyPatch, toPointer } from './spec/jsonpatch';
export {
  inferFieldType as inferSpecFieldType,
  inferFieldTypes as inferSpecFieldTypes,
  inferValueType as inferSpecValueType,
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
  dataFields,
  isMissingValue,
  profileColumns,
  profileData,
  profileEncoding,
} from './util/profile';
export {
  inferFieldType,
  inferFieldTypes,
  inferValueType,
} from './util/infer';
export {
  getField,
  hasField,
  accessor,
  toNumber,
  toDate,
  toKey,
  extent,
  extentOf,
  uniqueValues,
  uniqueStrings,
  groupBySeries,
  inferType,
  looksTemporal,
  sumField,
} from './util/data';
export {
  addLocalDays,
  addLocalMonths,
  addLocalYears,
  dateOnlyPeriod,
  dayOfYear,
  formatLocalISODate,
  isTemporalValue,
  looksTemporalString,
  parseDate,
  startOfLocalDay,
  temporalInstant,
  temporalRangeBound,
} from './util/calendar';

export {
  summarize,
  analyzeChart,
  computeSeriesInsights,
  linearRegression,
  recommendChart,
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
  draft,
} from './runtime';

export {
  formatNumber,
  formatValue,
  formatCountUp,
  formatDate,
  prettyDate,
  smartDate,
} from './format';
export {
  bandScale,
  pointScale,
  linearScale,
  logScale,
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
