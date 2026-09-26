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
import {
  validateSpec,
  draft,
  repairSpec,
  recommendChart,
  profileData,
  listChartTypes,
  summarize,
  type AnySpec,
  type QualityOptions,
  type RecommendOptions,
  type RepairOptions,
  type ValidationError,
} from 'graphein';
import { NodeRenderError, renderChart, validateRenderImageOptions } from '@graphein/node';
import { parseInlineData, parseTabularText } from './tabular.js';

/** A subset of MCP content blocks the handlers emit. */
export type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

/**
 * The shape every handler returns — assignable to the SDK's `CallToolResult`
 * (which is an open/passthrough type, hence the index signature).
 */
export interface ToolResult {
  content: McpContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  [key: string]: unknown;
}

/** Options accepted by {@link renderChartHandler}. */
export interface RenderArgs {
  spec: unknown;
  width?: number;
  height?: number;
  dpr?: number;
  /** Auto-apply safe repairs before rendering when the spec is invalid. Default true. */
  repair?: boolean;
  /** Independent structural/data repair policy; defaults to safe. */
  repairLevel?: RepairOptions['level'];
  /** Opt-in presentation-default improvement, capped at three whole-visual renders. */
  quality?: boolean | QualityOptions;
}

/** Options accepted by {@link critiqueChartHandler}. */
export type CritiqueArgs = RenderArgs;

export interface RecommendChartArgs {
  data: Record<string, unknown>[] | string;
  intent?: string;
  maxResults?: number;
  /** Layout guidance only; never filters/groups the supplied rows to fit. */
  targetSize?: RecommendOptions['targetSize'];
}

/** Options accepted by {@link repairChartHandler}. */
export interface RepairChartArgs {
  spec: unknown;
  /** Repair level: safe fixes by default, or data-aware inference from inline rows. */
  level?: RepairOptions['level'];
}

function text(value: string): McpContent {
  return { type: 'text', text: value };
}

function json(value: unknown): McpContent {
  return text(JSON.stringify(value, null, 2));
}

function specType(spec: unknown): string {
  return typeof spec === 'object' && spec !== null && 'type' in spec
    ? String((spec as { type: unknown }).type)
    : '(missing)';
}

function isRecommendIntent(value: string | undefined): value is RecommendOptions['intent'] {
  return (
    value === undefined ||
    value === 'trend' ||
    value === 'comparison' ||
    value === 'distribution' ||
    value === 'relationship' ||
    value === 'composition'
  );
}

function parseErrorResult(e: unknown, quality?: RenderArgs['quality']): ToolResult {
  const payload = {
    ok: false,
    stage: 'parse-data',
    message: e instanceof Error ? e.message : String(e),
    ...(quality ? {
      rendered: false,
      quality: draft(undefined, { repair: false, quality }).quality,
    } : {}),
  };
  return {
    isError: true, content: [json(payload)], structuredContent: payload,
  };
}

function optionErrorResult(e: unknown, quality?: RenderArgs['quality']): ToolResult {
  const payload = {
    ok: false,
    rendered: false,
    stage: 'options',
    message: e instanceof Error ? e.message : String(e),
    ...(quality ? {
      quality: draft(undefined, { repair: false, quality }).quality,
    } : {}),
  };
  return {
    isError: true, content: [json(payload)], structuredContent: payload,
  };
}

function specWithParsedData(spec: unknown): unknown {
  return parseInlineData(spec);
}

function rowsWithParsedData(data: RecommendChartArgs['data']): Record<string, unknown>[] {
  return (typeof data === 'string' ? parseTabularText(data) : data) as Record<string, unknown>[];
}

/** Slim a validation error for an agent payload (drops nothing useful). */
function tidyError(e: ValidationError) {
  const out: Record<string, unknown> = { path: e.path, message: e.message };
  if (e.rule) out.rule = e.rule;
  if (e.severity) out.severity = e.severity;
  if (e.fix) out.fix = e.fix;
  if (e.suggestion) out.suggestion = e.suggestion;
  if (e.evidence) out.evidence = e.evidence;
  if (e.requiresDecision !== undefined) out.requiresDecision = e.requiresDecision;
  return out;
}

function authoringMetadata(spec: AnySpec) {
  const types = listChartTypes();
  const capabilities = (type: AnySpec['type']) => types.find((t) => t.type === type)?.capabilities;
  if (spec.type !== 'dashboard') {
    return { profile: profileData(spec.data ?? []), capabilities: capabilities(spec.type) };
  }
  return {
    ...(spec.data ? { profile: profileData(spec.data) } : {}),
    capabilities: capabilities(spec.type),
    views: spec.views.map((view) => ({
      id: view.id,
      capabilities: capabilities(view.spec.type),
      ...(view.spec.data
        ? { profile: profileData(view.spec.data) }
        : { inheritsSharedData: true }),
    })),
  };
}

/**
 * **The flagship.** Validate a spec, auto-repair it if it's safely fixable, render
 * it to a PNG headless, and return the image alongside a machine-readable critique
 * (the render report + lint warnings + any repairs applied). When the spec can't be
 * made valid, returns the structured errors and JSON-Patch fixes instead of an image
 * so the agent corrects in one step rather than regenerating.
 */
export function renderChartHandler(args: RenderArgs): ToolResult {
  return renderOrCritique(args, true);
}

/**
 * Validate, optionally repair, render, and return only the machine-readable
 * render report + summary. This avoids sending a base64 PNG when an agent only
 * needs diagnostics.
 */
export function critiqueChartHandler(args: CritiqueArgs): ToolResult {
  return renderOrCritique(args, false);
}

function renderOrCritique(args: RenderArgs, includeImage: boolean): ToolResult {
  const { spec, width, height, dpr, repair = true, repairLevel, quality } = args;
  try {
    validateRenderImageOptions({ width, height, dpr });
  } catch (e) {
    return optionErrorResult(e, quality);
  }
  let working: unknown;
  try {
    working = specWithParsedData(spec);
  } catch (e) {
    return parseErrorResult(e, quality);
  }
  const prepared = draft(working, { repair, repairLevel, quality });
  const type = specType(prepared.spec);
  if (!prepared.valid) {
    const payload = {
      ok: false, rendered: false, stage: 'validate', type,
      errors: prepared.errors.map(tidyError),
      lint: prepared.warnings.map(tidyError),
      repairsApplied: prepared.patches,
      repairDetails: prepared.repairs,
      ...(quality ? { effectiveSpec: prepared.spec, quality: prepared.quality } : {}),
      hint: `Apply each error.fix JSON Patch (or the repair_chart tool), then call ${includeImage ? 'render_chart' : 'critique_chart'} again. See the graphein://agent-guide and graphein://schema resources.`,
    };
    return {
      isError: true, content: [json(payload)], structuredContent: payload,
    };
  }

  try {
    const rendered = renderChart(prepared.spec as AnySpec, { width, height, dpr, quality });
    const { report } = rendered;
    const payload = {
      ok: report.ok, rendered: true, type,
      pixelSize: { width: rendered.width, height: rendered.height },
      summary: report.summary,
      ...(includeImage ? {
        marks: report.markCount, series: report.seriesCount, colors: report.colorCount,
        diagnostics: report.diagnostics,
      } : {}),
      report,
      lint: validateSpec(rendered.spec).warnings.map(tidyError),
      repairsApplied: prepared.patches,
      repairDetails: prepared.repairs,
      ...(quality ? {
        effectiveSpec: rendered.spec, quality: rendered.quality,
        authoring: authoringMetadata(rendered.spec),
      } : {}),
    };
    return {
      isError: false,
      content: [
        ...(includeImage ? [{ type: 'image' as const, data: rendered.png.toString('base64'), mimeType: 'image/png' }] : []),
        json(payload),
      ],
      structuredContent: payload,
    };
  } catch (e) {
    const failed = e instanceof NodeRenderError ? e.result : undefined;
    const payload = {
      ok: false, rendered: false, stage: 'render', type,
      message: e instanceof Error ? e.message : String(e),
      summary: prepared.summary,
      repairsApplied: prepared.patches,
      repairDetails: prepared.repairs,
      ...(quality ? {
        effectiveSpec: failed?.spec ?? prepared.spec,
        quality: failed?.quality ?? { ...prepared.quality, stopReason: 'render-failed' },
      } : {}),
    };
    return {
      isError: true, content: [json(payload)], structuredContent: payload,
    };
  }
}

/**
 * Validate a spec without rendering — fast structural + best-practice feedback.
 * Returns errors (each with a JSON-Patch `fix` when unambiguous and "did you mean"
 * suggestions) and lint `warnings`.
 */
export function validateChartHandler(args: { spec: unknown }): ToolResult {
  let spec: unknown;
  try {
    spec = specWithParsedData(args.spec);
  } catch (e) {
    return parseErrorResult(e);
  }
  const result = validateSpec(spec);
  return {
    isError: false,
    content: [
      json({
        valid: result.valid,
        type: specType(spec),
        errors: result.errors.map(tidyError),
        warnings: result.warnings.map(tidyError),
      }),
    ],
  };
}

/** Recommend ready-to-render ChartSpecs from tidy rows and an optional intent. */
export function recommendChartHandler(args: RecommendChartArgs): ToolResult {
  if (!isRecommendIntent(args.intent)) {
    return {
      isError: true,
      content: [
        json({
          ok: false,
          message: 'Unsupported intent. Expected trend, comparison, distribution, relationship, or composition.',
        }),
      ],
    };
  }
  let data: Record<string, unknown>[];
  try {
    data = rowsWithParsedData(args.data);
  } catch (e) {
    return parseErrorResult(e);
  }
  const recommendations = recommendChart(data, {
    intent: args.intent, maxResults: args.maxResults, targetSize: args.targetSize, detailed: true,
  });
  const payload = { ok: true, ...recommendations };
  return { isError: false, content: [json(payload)], structuredContent: payload };
}

/**
 * List every supported chart family with its purpose, required channels, and a
 * minimal runnable starter spec.
 */
export function listChartTypesHandler(): ToolResult {
  const payload = { ok: true, chartTypes: listChartTypes() };
  return { isError: false, content: [json(payload)], structuredContent: payload };
}

/**
 * Apply every safe, unambiguous repair Graphein proposes and return the corrected
 * spec, the JSON Patch operations applied, and whether it is now valid.
 */
export function repairChartHandler(args: RepairChartArgs): ToolResult {
  let input: unknown;
  try {
    input = specWithParsedData(args.spec);
  } catch (e) {
    return parseErrorResult(e);
  }
  const { spec, applied, appliedDetails, remaining } = repairSpec(input, { level: args.level ?? 'safe' });
  return {
    isError: false,
    content: [
      json({
        valid: remaining.length === 0,
        level: args.level ?? 'safe',
        applied,
        appliedDetails,
        remaining: remaining.map(tidyError),
        spec,
      }),
    ],
  };
}

/**
 * Return a deterministic, plain-English summary of what the chart's data shows —
 * doubles as alt-text, needs no LLM.
 */
export function summarizeChartHandler(args: { spec: unknown }): ToolResult {
  let spec: unknown;
  try {
    spec = specWithParsedData(args.spec);
  } catch (e) {
    return parseErrorResult(e);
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
  const validSpec = spec as AnySpec;
  const summary = validSpec.type === 'dashboard' ? undefined : summarize(validSpec);
  return {
    isError: false,
    content: [
      text(summary || `(No narrative summary is available for a '${specType(args.spec)}' chart.)`),
    ],
  };
}
