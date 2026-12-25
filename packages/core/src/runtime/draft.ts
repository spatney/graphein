/**
 * One-call agent drafting loop: validate → repair → render/report → summarize.
 *
 * `draft()` is the dependency-free core version of the MCP render loop. It can
 * run without a DOM (validation/repair/summary only), paint into a caller-owned
 * headless canvas target, or mount into a browser container when one is supplied.
 */

import { summarize } from '../analyze/summarize';
import type { AnySpec, DashboardSpec } from '../spec/dashboard';
import type { ChartSpec } from '../spec/types';
import { repairSpec, type AppliedRepair } from '../spec/repair';
import { validateSpec, type ValidationError } from '../spec/validate';
import type { JsonPatchOp } from '../spec/jsonpatch';
import { render, type ChartInstance, type RenderOptions } from './render';
import { renderToContext, type HeadlessTarget } from './headless';
import { renderDashboard, type DashboardInstance } from './dashboard';
import { renderDashboardToContext } from './dashboardHeadless';
import type { AnyRenderReport, DashboardRenderReport, RenderReport } from './report';
import { qualityResult, runQualityLoop, type QualityOptions, type QualityResult } from './quality';
import { createQualityTarget, type QualityTargetReplay } from './qualityTarget';

export type { QualityAction, QualityIteration, QualityOptions, QualityResult, QualityStopReason } from './quality';
export { renderDashboardToContext } from './dashboardHeadless';

/** Options for {@link draft}. */
export interface DraftOptions {
  /**
   * Auto-apply safe JSON Patch repairs before returning. Defaults to true.
   * Disable when you need a read-only validation/lint pass over the original
   * input.
   */
  repair?: boolean;
  /**
   * How hard repair may try. `'safe'` (the default) applies only the fixes
   * validation itself proposes; `'data'` additionally infers unambiguous
   * corrections from the spec's own `data` — a typo'd field name, a missing
   * `encoding`, a missing `type`. Every inferred change is reported in
   * {@link DraftResult.repairs} with its rationale, so nothing is silent.
   */
  repairLevel?: 'safe' | 'data';
  /**
   * Opt in to presentation-default improvement, with at most three whole-visual
   * render passes including initial and rollback passes. Never changes data or
   * explicit settings. Omit (or false) to retain the single-render behavior.
   */
  quality?: boolean | QualityOptions;
  /**
   * Optional headless 2D canvas target. When provided and the repaired spec is
   * valid, `draft()` paints the chart or dashboard and returns its corresponding
   * {@link AnyRenderReport}. This path needs no DOM.
   */
  target?: HeadlessTarget;
  /**
   * Optional browser container or selector. When provided and `target` is
   * omitted, `draft()` mounts the chart or dashboard and returns its report and
   * the corresponding instance for lifecycle management.
   */
  container?: HTMLElement | string;
  /** Browser render options forwarded when `container` is used. */
  renderOptions?: RenderOptions;
}

/** Result of a {@link draft} validation/repair/render pass. */
export interface DraftResult<R extends AnyRenderReport = AnyRenderReport> {
  /** Selected effective spec after optional authoring repairs and presentation defaults. */
  spec: unknown;
  /** True when structural validation passed after optional repair. */
  valid: boolean;
  /** True when a final rendered frame and matching report are available. */
  rendered: boolean;
  /** JSON Patch operations applied by repair, in order. */
  patches: JsonPatchOp[];
  /** The same operations paired with a human-readable rationale for each. */
  repairs: AppliedRepair[];
  /** Structural validation errors remaining after optional repair. */
  errors: ValidationError[];
  /** Advisory validation/lint findings for the returned spec. */
  warnings: ValidationError[];
  /** Vision-free render diagnostics, present only when rendering happened. */
  report?: R;
  /** Browser chart instance, present only when `container` rendering happened. */
  instance?: ChartInstance;
  /** Browser dashboard instance; separate from `instance` to retain its chart-specific type. */
  dashboardInstance?: DashboardInstance;
  /** Bounded presentation decisions and pass history; present only when opted in. */
  quality?: QualityResult;
  /** Opt-in rendering failure, when no matching final frame/report could be returned. */
  renderError?: string;
  /** Deterministic alt-text style summary, when the valid spec is summarizable. */
  summary?: string;
}

/**
 * Validate a chart spec, apply safe repairs, optionally render it, and return
 * everything an agent needs for the next iteration. Rendering is skipped when
 * validation still has errors after repair so invalid specs never reach the
 * renderer.
 */
export function draft(spec: DashboardSpec, options?: DraftOptions): DraftResult<DashboardRenderReport>;
export function draft(spec: ChartSpec, options?: DraftOptions): DraftResult<RenderReport>;
export function draft(spec: unknown, options?: DraftOptions): DraftResult;
export function draft(spec: unknown, options: DraftOptions = {}): DraftResult {
  const shouldRepair = options.repair ?? true;
  const level = options.repairLevel ?? 'safe';
  let working: unknown = spec;
  let patches: JsonPatchOp[] = [];
  let repairs: AppliedRepair[] = [];
  let validation = validateSpec(working);
  // A valid spec can still carry warnings with a safe fix (a misspelled option is
  // ignored, not an error), and data-level repair also corrects field names.
  const fixable = [...validation.errors, ...validation.warnings].some((finding) => finding.fix && finding.fixLevel !== 'data');

  if (shouldRepair && (fixable || !validation.valid || level === 'data')) {
    const repaired = repairSpec(working, { level });
    working = repaired.spec;
    patches = repaired.applied;
    repairs = repaired.appliedDetails;
    validation = { ...validateSpec(working), errors: repaired.remaining };
  }

  if (!validation.valid) {
    return {
      spec: working,
      valid: false,
      rendered: false,
      patches,
      repairs,
      errors: validation.errors,
      warnings: validation.warnings,
      ...(options.quality ? { quality: qualityResult(options.quality, 'invalid-spec') } : {}),
    };
  }

  const validSpec = working as AnySpec;
  const result: DraftResult = {
    spec: working,
    valid: true,
    rendered: false,
    patches,
    repairs,
    errors: [],
    warnings: validation.warnings,
    summary: validSpec.type === 'dashboard' ? undefined : summarize(validSpec) || undefined,
  };

  if (!options.target && !options.container) {
    if (options.quality) result.quality = qualityResult(options.quality, 'no-target');
    return result;
  }

  let replay: QualityTargetReplay | undefined;
  let replayCleanupError: string | undefined;
  const cleanup = () => {
    result.instance?.destroy();
    result.dashboardInstance?.destroy();
    result.instance = undefined;
    result.dashboardInstance = undefined;
    try {
      replay?.restore();
    } catch (error) {
      replayCleanupError = `Target cleanup failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  };
  const paint = (candidate: AnySpec): AnyRenderReport => {
    if (options.target) {
      const draw = (target: HeadlessTarget): AnyRenderReport => candidate.type === 'dashboard'
        ? renderDashboardToContext(target, candidate)
        : renderToContext(target, candidate);
      if (!options.quality) return draw(options.target);
      replay ??= createQualityTarget(options.target);
      return replay.paint(draw);
    }
    const container = options.container;
    if (!container) throw new Error('Graphein: draft rendering requires a target or container.');
    const previousAnimation = globalThis.__GRAPHEIN_DISABLE_ANIM;
    const hadAnimationFlag = Object.prototype.hasOwnProperty.call(globalThis, '__GRAPHEIN_DISABLE_ANIM');
    const pauseAnimation = options.quality && previousAnimation !== true;
    // Quality evaluates completed frames, not entrance/tween intermediates. This
    // synchronous scope leaves the caller's spec and future instance updates intact.
    if (pauseAnimation) globalThis.__GRAPHEIN_DISABLE_ANIM = true;
    try {
      if (candidate.type === 'dashboard') {
        if (result.dashboardInstance) result.dashboardInstance.update(candidate);
        else result.dashboardInstance = renderDashboard(container, candidate, options.renderOptions);
        return result.dashboardInstance.report();
      }
      if (result.instance) result.instance.update(candidate);
      else result.instance = render(container, candidate, options.renderOptions);
      return result.instance.report();
    } finally {
      if (pauseAnimation) {
        if (hadAnimationFlag) globalThis.__GRAPHEIN_DISABLE_ANIM = previousAnimation;
        else delete globalThis.__GRAPHEIN_DISABLE_ANIM;
      }
    }
  };

  if (options.quality) {
    const selected = runQualityLoop(validSpec, paint, options.quality, cleanup, () => replay?.problem);
    result.spec = selected.spec;
    result.report = selected.report;
    result.quality = selected.quality;
    result.renderError = [selected.renderError, replayCleanupError].filter(Boolean).join('; ') || undefined;
    result.warnings = validateSpec(selected.spec).warnings;
  } else {
    result.report = paint(validSpec);
  }
  result.rendered = result.report !== undefined;
  result.summary = result.report?.summary ?? result.summary;
  return result;
}
