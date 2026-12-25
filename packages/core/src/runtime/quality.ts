import type { AnySpec } from '../spec/dashboard';
import type { ChartSpec } from '../spec/types';
import { applyPatch, type JsonPatchOp } from '../spec/jsonpatch';
import { validateSpec } from '../spec/validate';
import type { AnyRenderReport, EvidenceCoverage, RenderDiagnostic, RenderEvidence } from './report';

/** Opt-in presentation improvement. The budget includes initial and rollback renders. */
export interface QualityOptions {
  /** Hard whole-visual render ceiling; default 3. Mutable targets reserve one rollback pass. */
  maxPasses?: 1 | 2 | 3;
}

export type QualityStopReason =
  | 'no-target'
  | 'invalid-spec'
  | 'satisfied'
  | 'no-actions'
  | 'blocked'
  | 'no-progress'
  | 'repeated-spec'
  | 'pass-limit'
  | 'candidate-invalid'
  | 'candidate-failed'
  | 'candidate-regressed'
  | 'render-failed'
  | 'restore-failed';

/** A proposed presentation change and its disposition, never a data repair. */
export interface QualityAction {
  diagnostic: string;
  path?: string;
  viewId?: string;
  patches: JsonPatchOp[];
  reason: string;
}

export interface QualityIteration {
  /** One-based actual render attempt, including failed and restoration attempts. */
  pass: number;
  phase: 'initial' | 'candidate' | 'restore';
  outcome: 'selected' | 'rejected' | 'failed';
  /** Changes attempted in this pass; restoration reapplies the selected spec instead. */
  patches: JsonPatchOp[];
  report?: AnyRenderReport;
  error?: string;
}

/** Evidence and decisions from a bounded loop; no claim of visual perfection. */
export interface QualityResult {
  enabled: true;
  /** False for invalid input, a missing target, or a failed initial render. */
  evaluated: boolean;
  maxPasses: 1 | 2 | 3;
  renderPasses: number;
  /** The pass that produced the returned frame/report, absent if rendering failed. */
  selectedPass?: number;
  stopReason: QualityStopReason;
  iterations: QualityIteration[];
  /** Only actions retained in the selected effective spec. */
  applied: QualityAction[];
  /** Blocked, ineffective, invalid, failed, or rolled-back actions, with reasons. */
  rejected: QualityAction[];
}

export function qualityResult(
  options: true | QualityOptions,
  stopReason: QualityStopReason,
): QualityResult {
  const requested = options === true ? 3 : (options.maxPasses ?? 3);
  const maxPasses = requested <= 1 ? 1 : requested < 3 ? 2 : 3;
  return {
    enabled: true,
    evaluated: false,
    maxPasses,
    renderPasses: 0,
    stopReason,
    iterations: [],
    applied: [],
    rejected: [],
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function pointer(path: string): string[] | undefined {
  if (!path.startsWith('/')) return undefined;
  const parts = path.slice(1).split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (parts.some((p) => !p || p === '__proto__' || p === 'prototype' || p === 'constructor')) {
    return undefined;
  }
  return parts;
}

function at(value: unknown, parts: readonly string[]): { exists: boolean; value?: unknown } {
  let current = value;
  for (const part of parts) {
    if ((!record(current) && !Array.isArray(current)) ||
        !Object.prototype.hasOwnProperty.call(current, part)) {
      return { exists: false };
    }
    current = record(current) ? current[part] : current[Number(part)];
  }
  return { exists: true, value: current };
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Moving a legend or tilting labels costs some room; more than this share is a worse chart, not a better one. */
const MAX_PLOT_LOSS = 0.2;

/** Fingerprint only the presentation fields this controller is allowed to touch. */
function fingerprint(spec: AnySpec): string {
  if (spec.type === 'dashboard') {
    return JSON.stringify(spec.views.map((v) => [v.id, v.spec.axes, v.spec.legend, v.spec.palette]));
  }
  return JSON.stringify([spec.axes, spec.legend, spec.palette]);
}

function customPalette(spec: unknown): boolean {
  if (!record(spec)) return false;
  if (Object.prototype.hasOwnProperty.call(spec, 'palette')) return true;
  const theme = spec.theme;
  if (typeof theme === 'string') return theme !== 'light' && theme !== 'dark';
  return record(theme) && (
    (typeof theme.base === 'string' && theme.base !== 'light' && theme.base !== 'dark') ||
    (record(theme.color) && Object.prototype.hasOwnProperty.call(theme.color, 'palette'))
  );
}

function chartPath(spec: AnySpec, parts: string[]): { chart: unknown; path: string[] } | undefined {
  if (spec.type !== 'dashboard') return { chart: spec, path: parts };
  if (parts[0] !== 'views' || !/^(0|[1-9]\d*)$/.test(parts[1] ?? '') || parts[2] !== 'spec') {
    return undefined;
  }
  const view = spec.views[Number(parts[1])];
  return view ? { chart: view.spec, path: parts.slice(3) } : undefined;
}

function allowedDefault(spec: AnySpec, parts: string[], value: unknown): boolean {
  const scope = chartPath(spec, parts);
  if (!scope || !record(scope.chart)) return false;
  const { chart, path } = scope;
  const key = path.join('.');
  if (key === 'palette') {
    return value === 'colorblind' && !customPalette(chart) &&
      (spec.type !== 'dashboard' || !customPalette(spec));
  }
  if (key === 'legend.position') {
    const legend = chart.legend;
    return ['top', 'bottom', 'left', 'right'].includes(String(value)) &&
      (legend === undefined || (record(legend) && legend.show !== false));
  }
  if (key === 'axes.x.labelAngle') {
    const axes = chart.axes;
    const x = record(axes) ? axes.x : undefined;
    return (value === 0 || value === 45 || value === 90) &&
      (axes === undefined || record(axes)) &&
      (x === undefined || (record(x) && x.show !== false && x.labels !== false));
  }
  return false;
}

function allowedValue(spec: AnySpec, parts: string[], value: unknown): boolean {
  if (!record(value)) return allowedDefault(spec, parts, value);
  const entries = Object.entries(value);
  return entries.length > 0 && entries.every(([key, v]) => allowedValue(spec, [...parts, key], v));
}

function eligible(spec: AnySpec, current: AnySpec, patch: JsonPatchOp): string | undefined {
  const parts = pointer(patch.path);
  if (!parts) return 'The patch does not address a supported presentation default.';
  if (patch.op !== 'add') return 'Removing or replacing a setting requires an explicit caller decision.';
  if (!allowedValue(spec, parts, patch.value)) {
    return 'Only absent legend positions, x-label angles, and a default colorblind palette are eligible.';
  }
  if (at(spec, parts).exists) return 'The caller explicitly supplied this setting.';
  const existing = at(current, parts);
  if (existing.exists) {
    return same(existing.value, patch.value) ? 'Repeated or no-op action.' : 'Conflicts with an earlier action.';
  }
  const parent = at(current, parts.slice(0, -1));
  if (!parent.exists || !record(parent.value)) return 'The patch parent does not resolve to a presentation object.';
  return undefined;
}

/** Clone only the changed presentation branch, preserving data/geometry and untouched views by reference. */
function applyPresentationPatch(spec: AnySpec, patch: JsonPatchOp): AnySpec {
  const parts = pointer(patch.path);
  if (!parts) return spec;
  const update = (chart: ChartSpec, path: string[]): ChartSpec => {
    const key = path[0];
    if (key !== 'axes' && key !== 'legend' && key !== 'palette') return chart;
    const local = { ...patch, path: path.length === 1 ? '' : `/${path.slice(1).join('/')}` };
    return { ...chart, [key]: applyPatch(chart[key], [local]) };
  };
  if (spec.type !== 'dashboard') return update(spec, parts);
  const index = Number(parts[1]);
  return {
    ...spec,
    views: spec.views.map((view, i) => i === index
      ? { ...view, spec: update(view.spec, parts.slice(3)) }
      : view),
  };
}

function diagnosticKey(d: RenderDiagnostic): string {
  return JSON.stringify([d.code, d.axis, d.viewId ?? d.details?.viewId, d.details?.role, d.details?.reason]);
}

function problems(report: AnyRenderReport): Map<string, number> {
  const result = new Map<string, number>();
  const add = (key: string, value: number) => result.set(key, (result.get(key) ?? 0) + value);
  for (const d of report.diagnostics) {
    const key = diagnosticKey(d);
    add(`${key}:all`, 1);
    if (d.severity !== 'info') add(`${key}:warning`, 1);
    if (d.severity === 'error') add(`${key}:error`, 1);
    for (const metric of ['count', 'severe', 'collisions', 'clipped', 'clippedArtifacts']) {
      const value = d.details?.[metric];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) add(`${key}:${metric}`, value);
    }
    const total = d.details?.total;
    const shown = d.details?.shown ?? d.details?.drawn;
    if (typeof total === 'number' && typeof shown === 'number') add(`${key}:omitted`, Math.max(0, total - shown));
    const ratio = d.details?.ratio;
    const min = d.details?.min;
    if (typeof min === 'number' && Number.isFinite(min)) {
      const ratios: number[] = [];
      if (typeof ratio === 'number' && Number.isFinite(ratio)) ratios.push(ratio);
      const example = d.details?.example;
      if (record(example) && typeof example.ratio === 'number' && Number.isFinite(example.ratio)) {
        ratios.push(example.ratio);
      }
      const samples = d.details?.samples;
      if (Array.isArray(samples)) {
        for (const sample of samples) {
          if (record(sample) && typeof sample.ratio === 'number' && Number.isFinite(sample.ratio)) {
            ratios.push(sample.ratio);
          }
        }
      }
      if (ratios.length) add(`${key}:contrast`, Math.max(0, min - ratios.reduce((lo, r) => Math.min(lo, r), Infinity)));
    }
  }
  return result;
}

type Comparison = 'improved' | 'same' | 'worse';
const COVERAGE_RANK: Record<EvidenceCoverage, number> = { none: 0, partial: 1, complete: 2 };

function greaterKnownCount(a: number | undefined, b: number | undefined): boolean {
  return a !== undefined && b !== undefined && a > b;
}

function compareEvidence(before: RenderEvidence | undefined, after: RenderEvidence | undefined): Comparison {
  if (!before) return 'same';
  if (!after) return 'worse';
  for (const area of Object.keys(before.coverage) as Array<keyof RenderEvidence['coverage']>) {
    if (COVERAGE_RANK[after.coverage[area]] < COVERAGE_RANK[before.coverage[area]]) return 'worse';
  }
  if (before.data.inputRows !== after.data.inputRows ||
      before.data.representation !== after.data.representation ||
      after.marks.visible < before.marks.visible ||
      after.marks.drawn < before.marks.drawn ||
      after.marks.segments < before.marks.segments ||
      after.geometry.nonFinite > before.geometry.nonFinite ||
      after.geometry.clipped > before.geometry.clipped ||
      (!before.colors.truncated && after.colors.truncated)) return 'worse';
  for (const [kind, count] of Object.entries(before.marks.byKind)) {
    const next = after.marks.byKind[kind as keyof RenderEvidence['marks']['byKind']];
    if (!next || next.visible < count.visible || next.drawn < count.drawn) return 'worse';
  }
  for (const key of ['representedRows', 'omittedRows', 'reducedRows', 'deferredRows'] as const) {
    if (before.data[key] !== undefined && after.data[key] === undefined) return 'worse';
  }
  if (greaterKnownCount(before.data.representedRows, after.data.representedRows) ||
      greaterKnownCount(after.data.omittedRows, before.data.omittedRows) ||
      greaterKnownCount(after.data.reducedRows, before.data.reducedRows)) return 'worse';
  if (before.labels && (!after.labels ||
      after.labels.drawn < before.labels.drawn ||
      after.labels.suppressed > before.labels.suppressed ||
      after.labels.requiredSuppressed > before.labels.requiredSuppressed ||
      after.labels.contrastChecked < before.labels.contrastChecked)) return 'worse';
  return after.marks.visible > before.marks.visible ||
    after.geometry.nonFinite < before.geometry.nonFinite ||
    after.geometry.clipped < before.geometry.clipped ||
    greaterKnownCount(after.data.representedRows, before.data.representedRows) ||
    (after.labels && before.labels && (
      after.labels.drawn > before.labels.drawn ||
      after.labels.suppressed < before.labels.suppressed ||
      after.labels.requiredSuppressed < before.labels.requiredSuppressed
    )) ? 'improved' : 'same';
}

function hasInexactFindings(report: AnyRenderReport): boolean {
  return report.diagnostics.some((d) => d.details?.exact === false) ||
    report.views?.some((view) => hasInexactFindings(view.report)) === true;
}

function compare(before: AnyRenderReport, after: AnyRenderReport): Comparison {
  if (before.type !== after.type || before.size.width !== after.size.width ||
      before.size.height !== after.size.height ||
      after.markCount < before.markCount || after.seriesCount < before.seriesCount ||
      after.colorCount < before.colorCount) return 'worse';
  const inexact = hasInexactFindings(after);
  if (inexact && !hasInexactFindings(before)) return 'worse';
  if (before.plot && (!after.plot ||
      after.plot.width * after.plot.height < before.plot.width * before.plot.height * (1 - MAX_PLOT_LOSS))) return 'worse';
  const evidence = compareEvidence(before.evidence, after.evidence);
  if (evidence === 'worse') return 'worse';
  let improved = evidence === 'improved';
  if (before.views) {
    if (!after.views || after.views.length !== before.views.length) return 'worse';
    for (const view of before.views) {
      const next = after.views.find((v) => v.id === view.id && v.index === view.index);
      if (!next) return 'worse';
      const comparison = compare(view.report, next.report);
      if (comparison === 'worse') return 'worse';
      improved ||= comparison === 'improved';
    }
  }
  const oldProblems = problems(before);
  const newProblems = problems(after);
  for (const key of new Set([...oldProblems.keys(), ...newProblems.keys()])) {
    const oldValue = oldProblems.get(key) ?? 0;
    const newValue = newProblems.get(key) ?? 0;
    if (newValue > oldValue) return 'worse';
    if (newValue < oldValue) improved = true;
  }
  // A lower bound can shrink simply because a bounded scan inspected different
  // pairs. Retain it in the report, but never use it to certify an improvement.
  return improved && !inexact ? 'improved' : 'same';
}

interface QualityRun {
  spec: AnySpec;
  report?: AnyRenderReport;
  quality: QualityResult;
  renderError?: string;
}

interface QualityLoopState {
  quality: QualityResult;
  result: QualityRun;
  seenSpecs: Set<string>;
  seenPatches: Set<string>;
}

function makePaintPass(
  quality: QualityResult,
  paint: (spec: AnySpec) => AnyRenderReport,
): (candidate: AnySpec, phase: QualityIteration['phase'], patches?: JsonPatchOp[]) => QualityIteration {
  return (candidate, phase, patches = []) => {
    const iteration: QualityIteration = {
      pass: ++quality.renderPasses, phase, patches, outcome: 'selected',
    };
    quality.iterations.push(iteration);
    try {
      iteration.report = paint(candidate);
    } catch (error) {
      iteration.outcome = 'failed';
      iteration.error = error instanceof Error ? error.message : String(error);
    }
    return iteration;
  };
}

function collectQualityActions(
  spec: AnySpec,
  selectedSpec: AnySpec,
  selectedReport: AnyRenderReport,
  state: QualityLoopState,
): { candidate: AnySpec; proposed: QualityAction[]; deferred: QualityAction[]; hadFix: boolean; hadNoOp: boolean } {
  let candidate = selectedSpec;
  const proposed: QualityAction[] = [];
  const deferred: QualityAction[] = [];
  let urgent = false;
  let hadFix = false;
  let hadNoOp = false;
  const optionalLast = [...selectedReport.diagnostics].sort((a, b) => Number(a.severity === 'info') - Number(b.severity === 'info'));
  for (const diagnostic of optionalLast) {
    if (!diagnostic.fix) continue;
    hadFix = true;
    const action: QualityAction = {
      diagnostic: diagnostic.code, patches: diagnostic.fix,
      ...(diagnostic.path ? { path: diagnostic.path } : {}),
      ...(diagnostic.viewId ? { viewId: diagnostic.viewId } : {}),
      reason: 'Fills an unspecified presentation default.',
    };
    // The budget covers one candidate, so an optional tweak must not sink a fix for a real problem.
    if (urgent && diagnostic.severity === 'info') {
      deferred.push(action);
      continue;
    }
    const signature = JSON.stringify(action.patches);
    let reason = diagnostic.action &&
      (diagnostic.action.kind !== 'presentation' || diagnostic.action.safety !== 'default-only')
      ? 'The diagnostic requires an explicit caller decision.'
      : state.seenPatches.has(signature) ? 'Repeated or no-op action.' : undefined;
    let next = candidate;
    for (const patch of action.patches) {
      reason ??= eligible(spec, next, patch);
      if (reason) break;
      next = applyPresentationPatch(next, patch);
    }
    state.seenPatches.add(signature);
    if (!reason && fingerprint(next) === fingerprint(candidate)) reason = 'Repeated or no-op action.';
    if (reason) {
      hadNoOp ||= reason === 'Repeated or no-op action.';
      state.quality.rejected.push({ ...action, reason });
    } else {
      candidate = next;
      proposed.push(action);
      urgent ||= diagnostic.severity !== 'info';
    }
  }
  return { candidate, proposed, deferred, hadFix, hadNoOp };
}

function rejectActions(quality: QualityResult, actions: QualityAction[], reason: string): void {
  quality.rejected.push(...actions.map((a) => ({ ...a, reason })));
}

function validateCandidate(
  spec: AnySpec,
  candidate: AnySpec,
  actions: QualityAction[],
  state: QualityLoopState,
  replayProblem?: () => string | undefined,
): boolean {
  const validation = validateSpec(candidate);
  if (!validation.valid) {
    rejectActions(state.quality, actions, `Candidate failed validation: ${validation.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`);
    state.quality.stopReason = 'candidate-invalid';
    return false;
  }
  const candidateKey = fingerprint(candidate);
  if (state.seenSpecs.has(candidateKey)) {
    rejectActions(state.quality, actions, 'This effective presentation spec was already evaluated.');
    state.quality.stopReason = 'repeated-spec';
    return false;
  }
  if (state.quality.renderPasses + 2 > state.quality.maxPasses) {
    rejectActions(state.quality, actions, 'The remaining budget cannot cover both a candidate render and a possible restoration.');
    state.quality.stopReason = 'pass-limit';
    return false;
  }
  const blockedReplay = replayProblem?.();
  if (blockedReplay) {
    rejectActions(state.quality, actions, blockedReplay);
    state.quality.stopReason = 'blocked';
    return false;
  }
  state.seenSpecs.add(candidateKey);
  return fingerprint(spec) !== candidateKey || state.seenSpecs.has(candidateKey);
}

function handleRejectedCandidate(
  selectedSpec: AnySpec,
  selectedReport: AnyRenderReport,
  attempted: QualityIteration,
  proposed: QualityAction[],
  state: QualityLoopState,
  paintPass: (candidate: AnySpec, phase: QualityIteration['phase'], patches?: JsonPatchOp[]) => QualityIteration,
  cleanup: () => void,
): void {
  const comparison = attempted.report ? compare(selectedReport, attempted.report) : 'worse';
  if (attempted.report) attempted.outcome = 'rejected';
  state.quality.stopReason = !attempted.report ? 'candidate-failed'
    : comparison === 'worse' ? 'candidate-regressed' : 'no-progress';
  rejectActions(state.quality, proposed, attempted.error ?? (comparison === 'worse'
    ? 'Candidate regressed diagnostics or represented content/plot area; restored the selected spec.'
    : 'Candidate did not establish reliable improvement in the available diagnostics; restored the selected spec.'));
  const restored = paintPass(selectedSpec, 'restore');
  state.result.report = restored.report;
  state.quality.selectedPass = restored.report ? restored.pass : undefined;
  if (!restored.report) {
    state.quality.stopReason = 'restore-failed';
    state.result.renderError = restored.error;
    cleanup();
  }
}

/** Shared synchronous controller; adapters own surfaces and encode only its selected final frame. */
export function runQualityLoop(
  spec: AnySpec,
  paint: (spec: AnySpec) => AnyRenderReport,
  options: true | QualityOptions,
  cleanup: () => void,
  replayProblem?: () => string | undefined,
): QualityRun {
  const quality = qualityResult(options, 'no-actions');
  const result: QualityRun = { spec, quality };
  const paintPass = makePaintPass(quality, paint);
  const initial = paintPass(spec, 'initial');
  if (!initial.report) {
    quality.stopReason = 'render-failed';
    result.renderError = initial.error;
    cleanup();
    return result;
  }
  quality.evaluated = true;
  quality.selectedPass = initial.pass;
  result.report = initial.report;
  const state: QualityLoopState = {
    quality,
    result,
    seenSpecs: new Set([fingerprint(spec)]),
    seenPatches: new Set<string>(),
  };

  while (result.report) {
    const selectedReport = result.report;
    const selectedSpec = result.spec;
    if (selectedReport.ok && selectedReport.diagnostics.length === 0) {
      quality.stopReason = 'satisfied';
      break;
    }
    const { candidate, proposed, deferred, hadFix, hadNoOp } = collectQualityActions(spec, selectedSpec, selectedReport, state);
    if (!proposed.length) {
      quality.stopReason = hadNoOp ? 'no-progress' : hadFix ? 'blocked' : 'no-actions';
      break;
    }
    if (!validateCandidate(spec, candidate, proposed, state, replayProblem)) {
      rejectActions(quality, deferred, 'Set aside behind a more serious problem that could not be tried.');
      break;
    }
    const attempted = paintPass(candidate, 'candidate', proposed.flatMap((a) => a.patches));
    const comparison = attempted.report ? compare(selectedReport, attempted.report) : 'worse';
    if (attempted.report && comparison === 'improved') {
      result.spec = candidate;
      result.report = attempted.report;
      quality.selectedPass = attempted.pass;
      quality.applied.push(...proposed);
      continue;
    }
    handleRejectedCandidate(selectedSpec, selectedReport, attempted, proposed, state, paintPass, cleanup);
    rejectActions(quality, deferred, 'Set aside so a more serious problem could be judged on its own; no render pass remained to try it.');
    break;
  }
  return result;
}
