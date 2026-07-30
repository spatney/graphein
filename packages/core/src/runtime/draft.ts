/**
 * One-call agent drafting loop: validate → repair → render/report → summarize.
 *
 * `draft()` is the dependency-free core version of the MCP render loop. It can
 * run without a DOM (validation/repair/summary only), paint into a caller-owned
 * headless canvas target, or mount into a browser container when one is supplied.
 */

import { summarize } from '../analyze/summarize';
import type { AnySpec } from '../spec/dashboard';
import type { ChartSpec } from '../spec/types';
import { repairSpec, type AppliedRepair } from '../spec/repair';
import { validateSpec, type ValidationError } from '../spec/validate';
import type { JsonPatchOp } from '../spec/jsonpatch';
import { render, type ChartInstance, type RenderOptions } from './render';
import { renderToContext, type HeadlessTarget } from './headless';
import type { RenderReport } from './report';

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
   * Optional headless 2D canvas target. When provided and the repaired spec is
   * valid, `draft()` paints to this target via {@link renderToContext} and
   * returns the resulting {@link RenderReport}. This path needs no DOM.
   */
  target?: HeadlessTarget;
  /**
   * Optional browser container or selector. When provided and `target` is
   * omitted, `draft()` mounts the chart with {@link render} and returns
   * `instance.report()` and the instance itself for lifecycle management.
   */
  container?: HTMLElement | string;
  /** Browser render options forwarded when `container` is used. */
  renderOptions?: RenderOptions;
}

/** Result of a {@link draft} validation/repair/render pass. */
export interface DraftResult {
  /** The original spec or its safely repaired replacement. */
  spec: unknown;
  /** True when structural validation passed after optional repair. */
  valid: boolean;
  /** True when an optional headless or browser render was attempted. */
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
  report?: RenderReport;
  /** Browser chart instance, present only when `container` rendering happened. */
  instance?: ChartInstance;
  /** Deterministic alt-text style summary, when the valid spec is summarizable. */
  summary?: string;
}

function isDashboard(spec: unknown): spec is AnySpec & { type: 'dashboard' } {
  return typeof spec === 'object' && spec !== null && (spec as { type?: unknown }).type === 'dashboard';
}

/**
 * Validate a chart spec, apply safe repairs, optionally render it, and return
 * everything an agent needs for the next iteration. Rendering is skipped when
 * validation still has errors after repair so invalid specs never reach the
 * renderer.
 */
export function draft(spec: ChartSpec | unknown, options: DraftOptions = {}): DraftResult {
  const shouldRepair = options.repair ?? true;
  const level = options.repairLevel ?? 'safe';
  let working: unknown = spec;
  let patches: JsonPatchOp[] = [];
  let repairs: AppliedRepair[] = [];
  let validation = validateSpec(working);

  if (shouldRepair && (!validation.valid || level === 'data')) {
    // Data-level repair also corrects things validation reports as *warnings*
    // (a typo'd field name still parses), so it must run even for a spec that
    // is already structurally valid.
    const repaired = repairSpec(working, { level });
    working = repaired.spec;
    patches = repaired.applied;
    repairs = repaired.appliedDetails;
    validation = validateSpec(working);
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
    };
  }

  const result: DraftResult = {
    spec: working,
    valid: true,
    rendered: false,
    patches,
    repairs,
    errors: [],
    warnings: validation.warnings,
    summary: isDashboard(working) ? undefined : summarize(working as ChartSpec) || undefined,
  };

  if (options.target) {
    result.report = renderToContext(options.target, working as ChartSpec);
    result.rendered = true;
    result.summary = result.report.summary ?? result.summary;
  } else if (options.container && !isDashboard(working)) {
    const instance = render(options.container, working as ChartSpec, options.renderOptions);
    result.instance = instance;
    result.report = instance.report();
    result.rendered = true;
    result.summary = result.report.summary ?? result.summary;
  }

  return result;
}
