/**
 * Pure tool handlers — the generate → validate → repair → render → critique loop
 * exposed as plain functions so they can be unit-tested without a transport. Each
 * returns MCP-shaped content (`text` and/or `image` blocks). `createServer` wires
 * these into the `McpServer`.
 *
 * The handlers wrap `graphein`'s self-validating / self-repairing / self-explaining
 * core (`validateSpec`, `repairSpec`, `summarize`) and `@graphein/node`'s headless
 * `renderChart`, so an agent gets the chart **plus** a vision-free critique in one
 * call — and a one-step repair when its spec is slightly wrong.
 */
import * as graphein from 'graphein';
import {
  applyTransforms,
  draft,
  listChartTypes,
  profileData,
  recommendChart,
  recommendDashboard,
  repairSpec,
  summarize,
  toPointer,
  validateSpec,
  type AnyRenderReport,
  type AnySpec,
  type AppliedRepair,
  type JsonPatchOp,
  type QualityOptions,
  type QualityResult,
  type RecommendOptions,
  type RepairOptions,
  type ThemeInput,
  type Transform,
} from 'graphein';
import { NodeRenderError, renderChart, validateRenderImageOptions, type RenderImageOptions } from '@graphein/node';
import { chartSchema, schemaNames } from './chartSchema.js';
import { resolveFileAccess, resolveOutputFile, saveFile, type FileAccess } from './files.js';
import { DataLoader, type DataArgs } from './loader.js';
import { briefProfile, dateText, failure, json, reply, text, tidyError, type McpContent, type ToolResult } from './reply.js';

export type { McpContent, ToolResult } from './reply.js';

/** A spec whose rows may live in a file. */
export interface SpecArgs {
  spec: unknown;
  /** A .json, .csv or .tsv file that supplies `spec.data`. */
  path?: string;
}

/** Options accepted by {@link critiqueChartHandler}. */
export interface CritiqueArgs extends SpecArgs {
  /** Defaults to `spec.dimensions.width`, else 800, or 1200 for a dashboard. */
  width?: number;
  /** Defaults to `spec.dimensions.height`, else 500, or what a dashboard's views need. */
  height?: number;
  dpr?: number;
  /** Auto-apply safe repairs before rendering. Default true. */
  repair?: boolean;
  /** Independent structural/data repair policy; defaults to safe. */
  repairLevel?: RepairOptions['level'];
  /** Opt-in presentation-default improvement, capped at three whole-visual renders. */
  quality?: boolean | QualityOptions;
}

/** Options accepted by {@link renderChartHandler}. */
export interface RenderArgs extends CritiqueArgs {
  /** Defaults to the extension of `output_path`, else `png`. */
  format?: ImageFormat;
  /** Also save the image to this .png or .svg file. */
  output_path?: string;
}

export type ImageFormat = 'png' | 'svg';

/** Options accepted by {@link recommendChartHandler}. */
export interface RecommendChartArgs extends DataArgs {
  intent?: string;
  maxResults?: number;
  /** Layout guidance only; never filters/groups the supplied rows to fit. */
  targetSize?: RecommendOptions['targetSize'];
}

/** Options accepted by {@link recommendDashboardHandler}. */
export interface RecommendDashboardArgs extends DataArgs {
  title?: string;
  theme?: string;
  /** Whether the page ends with a table of the rows. Default true. */
  table?: boolean;
}

/** Options accepted by {@link repairChartHandler}. */
export interface RepairChartArgs extends SpecArgs {
  /** Repair level: safe fixes by default, or data-aware inference from inline rows. */
  level?: RepairOptions['level'];
}

/** Options accepted by {@link transformDataHandler}. */
export interface TransformDataArgs extends DataArgs {
  /** The `transform` array of a chart spec, checked before it runs. */
  transform: unknown;
  /** Rows to preview. Default 20. */
  limit?: number;
}

/** Options accepted by {@link listChartTypesHandler}. */
export interface ListChartTypesArgs {
  /** Include each type's field roles, requirements and cardinality guidance. */
  details?: boolean;
}

function specType(spec: unknown): string {
  return typeof spec === 'object' && spec !== null && 'type' in spec
    ? String((spec as { type: unknown }).type)
    : '(missing)';
}

const INTENTS = ['trend', 'comparison', 'distribution', 'relationship', 'composition'] as const;

function isRecommendIntent(value: string | undefined): value is RecommendOptions['intent'] {
  return value === undefined || (INTENTS as readonly string[]).includes(value);
}

const dataNotes = ({ notes }: DataLoader): { dataNotes?: string[] } => (notes.length ? { dataNotes: notes } : {});

/** Whether a repair replaced a whole chart, which only the translation of a spec for another library does. */
const isTranslation = ({ op, path }: JsonPatchOp): boolean => op === 'replace' && /^(?:\/views\/\d+\/spec)?$/.test(path);

/** Repairs for a reply that has the final spec already, so that a translated one isn't in it three times. */
const briefRepairs = (repairs: readonly AppliedRepair[]) => repairs.map(({ op, rationale }) => ({ op: isTranslation(op) ? { op: op.op, path: op.path } : op, rationale }));

function authoringMetadata(spec: AnySpec) {
  const types = listChartTypes();
  const capabilities = (type: AnySpec['type']) => types.find((t) => t.type === type)?.capabilities;
  if (spec.type !== 'dashboard') {
    return { profile: briefProfile(profileData(spec.data ?? [])), capabilities: capabilities(spec.type) };
  }
  return {
    ...(spec.data ? { profile: briefProfile(profileData(spec.data)) } : {}),
    capabilities: capabilities(spec.type),
    views: spec.views.map((view) => ({
      id: view.id,
      capabilities: capabilities(view.spec.type),
      ...(view.spec.data
        ? { profile: briefProfile(profileData(view.spec.data)) }
        : { inheritsSharedData: true }),
    })),
  };
}

/** Present once the installed core can draw SVG; looked up so older versions still load. */
const renderToSVG = (graphein as unknown as {
  renderToSVG?: (spec: AnySpec, options: { width: number; height: number }) => { svg: string; report: AnyRenderReport };
}).renderToSVG;

function imageFormat({ format, output_path: path }: RenderArgs): ImageFormat {
  const extension = path === undefined ? undefined : /\.(png|svg)$/i.exec(path)?.[1].toLowerCase();
  if (path !== undefined && !extension) throw new Error('`output_path` must end in .png or .svg.');
  if (format && extension && format !== extension) throw new Error(`\`output_path\` ends in .${extension} but \`format\` is "${format}".`);
  const resolved = format ?? (extension as ImageFormat | undefined) ?? 'png';
  if (resolved === 'svg' && !renderToSVG) throw new Error('SVG output is not available in the installed graphein version; use format "png".');
  return resolved;
}

interface RenderedImage {
  content: Buffer | string;
  report: AnyRenderReport;
  spec: AnySpec;
  width: number;
  height: number;
  quality?: QualityResult;
}

function renderImage(spec: AnySpec, format: ImageFormat, options: RenderImageOptions): RenderedImage {
  if (format === 'png' || !renderToSVG) {
    const { png, ...rendered } = renderChart(spec, options);
    return { content: png, ...rendered };
  }
  // The quality loop judges painted frames, so it picks the spec before the vector pass.
  const selected = options.quality ? renderChart(spec, { ...options, dpr: 1 }) : undefined;
  const effective = selected?.spec ?? spec;
  const { width, height } = validateRenderImageOptions(options, effective);
  const { svg, report } = renderToSVG(effective, { width, height });
  return { content: svg, report, spec: effective, width, height, quality: selected?.quality };
}

/**
 * **The flagship.** Validate a spec, auto-repair it if it's safely fixable, render
 * it to a PNG headless, and return the image alongside a machine-readable critique
 * (the render report + lint warnings + any repairs applied). When the spec can't be
 * made valid, returns the structured errors and JSON-Patch fixes instead of an image
 * so the agent corrects in one step rather than regenerating.
 */
export function renderChartHandler(args: RenderArgs, files: FileAccess = resolveFileAccess()): ToolResult {
  return renderOrCritique(args, true, files);
}

/**
 * Validate, optionally repair, render, and return only the machine-readable
 * render report + summary. This avoids sending a base64 PNG when an agent only
 * needs diagnostics.
 */
export function critiqueChartHandler(args: CritiqueArgs, files: FileAccess = resolveFileAccess()): ToolResult {
  return renderOrCritique(args, false, files);
}

function renderOrCritique(args: RenderArgs, includeImage: boolean, files: FileAccess): ToolResult {
  const { width, height, dpr, repair = true, repairLevel, quality } = args;
  const refuse = (stage: string, error: unknown): ToolResult => failure(stage, error, {
    rendered: false,
    ...(quality ? { quality: draft(undefined, { repair: false, quality }).quality } : {}),
  });
  const loader = new DataLoader(files);
  let format: ImageFormat = 'png';
  let outputFile: string | undefined;
  try {
    validateRenderImageOptions({ width, height, dpr });
    if (includeImage) {
      format = imageFormat(args);
      if (args.output_path !== undefined) outputFile = resolveOutputFile(args.output_path, files);
    }
  } catch (e) {
    return refuse('options', e);
  }
  let working: unknown;
  try {
    working = loader.spec(args.spec, args.path);
  } catch (e) {
    return refuse('parse-data', e);
  }
  const prepared = draft(working, { repair, repairLevel, quality });
  const type = specType(prepared.spec);
  const effective = (spec: unknown): Record<string, unknown> => {
    const { spec: effectiveSpec, dataOmitted } = loader.echo(spec);
    return { effectiveSpec, ...(dataOmitted ? { dataOmitted } : {}) };
  };
  const repairDetails = briefRepairs(prepared.repairs);
  const repairs = {
    repairsApplied: repairDetails.map(({ op }) => op), repairDetails,
    // The next edit starts from the translation, not from the spec that was sent.
    ...(prepared.patches.some(isTranslation) ? effective(prepared.spec) : {}),
  };
  if (!prepared.valid) {
    return reply({
      ok: false, rendered: false, stage: 'validate', type,
      errors: prepared.errors.map(tidyError),
      lint: prepared.warnings.map(tidyError),
      ...repairs,
      ...dataNotes(loader),
      ...(quality ? { ...effective(prepared.spec), quality: prepared.quality } : {}),
      hint: `Apply each error.fix JSON Patch (or the repair_chart tool), then call ${includeImage ? 'render_chart' : 'critique_chart'} again. get_chart_schema gives the exact fields of a type.`,
    }, { isError: true });
  }

  let rendered: RenderedImage;
  try {
    rendered = renderImage(prepared.spec as AnySpec, format, { width, height, dpr, quality });
  } catch (e) {
    const failed = e instanceof NodeRenderError ? e.result : undefined;
    return failure('render', e, {
      rendered: false, type,
      summary: prepared.summary,
      ...repairs,
      ...(quality ? {
        ...effective(failed?.spec ?? prepared.spec),
        quality: failed?.quality ?? { ...prepared.quality, stopReason: 'render-failed' },
      } : {}),
    });
  }

  const { report, content } = rendered;
  const media: McpContent[] = [];
  if (includeImage && typeof content !== 'string') media.push({ type: 'image', data: content.toString('base64'), mimeType: 'image/png' });
  if (typeof content === 'string' && !outputFile) media.push({ type: 'resource', resource: { uri: 'graphein://chart.svg', mimeType: 'image/svg+xml', text: content } });
  let saved: Record<string, unknown> = {};
  if (outputFile) {
    try {
      saveFile(outputFile, content);
      saved = { savedTo: outputFile };
    } catch (e) {
      saved = { saveError: e instanceof Error ? e.message : String(e) };
    }
  }
  return reply({
    ok: report.ok && !saved.saveError, rendered: true, type,
    pixelSize: { width: rendered.width, height: rendered.height },
    ...saved,
    summary: report.summary,
    ...(includeImage ? {
      marks: report.markCount, series: report.seriesCount, colors: report.colorCount,
      diagnostics: report.diagnostics,
    } : {}),
    report,
    lint: (quality ? validateSpec(rendered.spec).warnings : prepared.warnings).map(tidyError),
    ...repairs,
    ...dataNotes(loader),
    ...(quality ? {
      ...effective(rendered.spec), quality: rendered.quality,
      authoring: authoringMetadata(rendered.spec),
    } : {}),
  }, { media, isError: saved.saveError !== undefined });
}

/**
 * Validate a spec without rendering — fast structural + best-practice feedback.
 * Returns errors (each with a JSON-Patch `fix` when unambiguous and "did you mean"
 * suggestions) and lint `warnings`.
 */
export function validateChartHandler(args: SpecArgs, files: FileAccess = resolveFileAccess()): ToolResult {
  const loader = new DataLoader(files);
  let spec: unknown;
  try {
    spec = loader.spec(args.spec, args.path);
  } catch (e) {
    return failure('parse-data', e);
  }
  const result = validateSpec(spec);
  const translations = result.valid ? [] : repairSpec(spec).appliedDetails.filter(({ op }) => isTranslation(op));
  let dataOmitted: string | undefined;
  return {
    isError: false,
    content: [
      json({
        valid: result.valid,
        type: specType(spec),
        errors: result.errors.map((error) => {
          const translation = translations.find(({ op }) => op.path === toPointer(error.path));
          if (!translation) return tidyError(error);
          const { spec: value, ...omitted } = loader.echo('value' in translation.op ? translation.op.value : undefined);
          dataOmitted = omitted.dataOmitted;
          return { ...tidyError(error), message: `Not a Graphein spec; the fix replaces it with one. ${translation.rationale}`, fix: [{ op: 'replace', path: translation.op.path, value }] };
        }),
        warnings: result.warnings.map(tidyError),
        ...(dataOmitted ? { dataOmitted } : {}),
        ...dataNotes(loader),
      }),
    ],
  };
}

/** Recommend ready-to-render ChartSpecs from tidy rows and an optional intent. */
export function recommendChartHandler(args: RecommendChartArgs, files: FileAccess = resolveFileAccess()): ToolResult {
  if (!isRecommendIntent(args.intent)) return failure('options', `Unsupported intent. Expected one of ${INTENTS.join(', ')}.`);
  const loader = new DataLoader(files);
  let data: Record<string, unknown>[];
  try {
    data = loader.table(args);
  } catch (e) {
    return failure('parse-data', e);
  }
  const { recommendations, profile, ...rest } = recommendChart(data, {
    intent: args.intent, maxResults: args.maxResults, targetSize: args.targetSize, detailed: true,
  });
  let dataOmitted: string | undefined;
  return reply({
    ok: true,
    ...rest,
    profile: briefProfile(profile),
    recommendations: recommendations.map((recommendation) => {
      const echoed = loader.echo(recommendation.spec);
      dataOmitted = echoed.dataOmitted;
      // The profile above already describes these columns.
      const { columns: _columns, ...evidence } = recommendation.evidence ?? {};
      return { ...recommendation, spec: echoed.spec, evidence };
    }),
    ...(dataOmitted ? { dataOmitted } : {}),
    ...dataNotes(loader),
  });
}

/** Compose a whole cross-filtering page from rows alone. */
export function recommendDashboardHandler({ title, theme, table, ...source }: RecommendDashboardArgs, files: FileAccess = resolveFileAccess()): ToolResult {
  const loader = new DataLoader(files);
  let data: Record<string, unknown>[];
  try {
    data = loader.table(source);
  } catch (e) {
    return failure('parse-data', e);
  }
  const page = recommendDashboard(data, { title, theme: theme as ThemeInput, table });
  if (!page) return failure('recommend', 'Nothing in these rows can be grouped or measured, so there is no page to make of them.');
  return reply({ ok: true, ...loader.echo(page.spec), findings: page.findings, ...dataNotes(loader) });
}

/**
 * List every supported chart family with its purpose, channels, and a minimal
 * runnable starter spec.
 */
export function listChartTypesHandler({ details = false }: ListChartTypesArgs = {}): ToolResult {
  const chartTypes = listChartTypes();
  return reply({
    ok: true,
    chartTypes: details ? chartTypes : chartTypes.map(({ capabilities, ...info }) => {
      // A second channel that splits into series only repeats the first under another name.
      const split = capabilities.fieldRoles.find((role) => role.role === 'series');
      const optional = capabilities.fieldRoles.filter((role) => !role.required && role.path.startsWith('encoding.') && (role.role !== 'series' || role === split));
      return {
        ...info,
        ...(optional.length ? { optionalChannels: optional.map((role) => role.path.slice('encoding.'.length)) } : {}),
        aggregation: capabilities.aggregation.mode,
      };
    }),
  });
}

/** The JSON Schema, requirements and starter spec of one chart type, or the schema of a part all charts share. */
export function getChartSchemaHandler({ type }: { type: string }): ToolResult {
  const schema = chartSchema(type);
  if (!schema) {
    const [suggestion] = validateSpec({ type }).errors.find((e) => e.path === 'type')?.suggestion?.candidates ?? [];
    return failure('options', `Unknown chart type "${type}".${suggestion ? ` Did you mean "${suggestion}"?` : ''}`, schemaNames());
  }
  return reply({ ok: true, type, ...listChartTypes().find((info) => info.type === type), schema });
}

/**
 * Run a `transform` pipeline and preview the rows a chart would receive, so an
 * agent can check a grouping or calculation before drawing it.
 */
export function transformDataHandler(args: TransformDataArgs, files: FileAccess = resolveFileAccess()): ToolResult {
  const loader = new DataLoader(files);
  let data: Record<string, unknown>[];
  let spec: unknown;
  try {
    data = loader.table(args);
    // A table accepts any columns, so whatever validation reports is about the pipeline.
    spec = loader.spec({ type: 'table', data, transform: args.transform });
  } catch (e) {
    return failure('parse-data', e);
  }
  const repaired = repairSpec(spec);
  const { transform } = repaired.spec as { transform: Transform[] };
  const repairs = repaired.applied.length ? { repairsApplied: repaired.applied, transform } : {};
  if (repaired.remaining.length) {
    return reply({ ok: false, stage: 'validate', errors: repaired.remaining.map(tidyError), ...repairs }, { isError: true });
  }
  let rows: Record<string, unknown>[];
  try {
    rows = applyTransforms(transform, data);
  } catch (e) {
    return failure('transform', e);
  }
  const { columns } = briefProfile(profileData(rows));
  return reply({
    ok: true,
    inputRows: data.length,
    rowCount: rows.length,
    columns,
    rows: rows.slice(0, args.limit ?? 20).map((row) =>
      Object.fromEntries(Object.entries(row).map(([field, value]) => [field, value instanceof Date ? dateText(value) : value]))),
    warnings: validateSpec(repaired.spec).warnings.map(tidyError),
    ...repairs,
    ...dataNotes(loader),
  });
}

/**
 * Apply every safe, unambiguous repair Graphein proposes and return the corrected
 * spec, the JSON Patch operations applied, and whether it is now valid.
 */
export function repairChartHandler(args: RepairChartArgs, files: FileAccess = resolveFileAccess()): ToolResult {
  const loader = new DataLoader(files);
  let input: unknown;
  try {
    input = loader.spec(args.spec, args.path);
  } catch (e) {
    return failure('parse-data', e);
  }
  const { level = 'safe' } = args;
  const { spec, appliedDetails: repairs, remaining } = repairSpec(input, { level });
  const appliedDetails = briefRepairs(repairs);
  return {
    isError: false,
    content: [
      json({
        valid: remaining.length === 0,
        level,
        applied: appliedDetails.map(({ op }) => op),
        appliedDetails,
        remaining: remaining.map(tidyError),
        ...dataNotes(loader),
        ...loader.echo(spec),
      }),
    ],
  };
}

/** Prose for a chart, or a line per view that has something to say. */
function describe(spec: AnySpec): string {
  if (spec.type !== 'dashboard') return summarize(spec);
  return spec.views.flatMap((view) => {
    const summary = summarize({ ...view.spec, data: view.spec.data ?? spec.data });
    return summary ? [`${view.title ?? view.id}: ${summary}`] : [];
  }).join('\n');
}

/**
 * Return a deterministic, plain-English summary of what the chart's data shows —
 * doubles as alt-text, needs no LLM.
 */
export function summarizeChartHandler(args: SpecArgs, files: FileAccess = resolveFileAccess()): ToolResult {
  let spec: unknown;
  try {
    spec = new DataLoader(files).spec(args.spec, args.path);
  } catch (e) {
    return failure('parse-data', e);
  }
  const result = validateSpec(spec);
  if (!result.valid) {
    return {
      isError: true,
      content: [
        json({
          summary: null,
          reason: 'Spec is invalid; fix it first (validate_chart / repair_chart).',
          errors: result.errors.map(tidyError),
        }),
      ],
    };
  }
  return {
    isError: false,
    content: [text(describe(spec as AnySpec) || `(No narrative summary is available for a '${specType(spec)}' chart.)`)],
  };
}
