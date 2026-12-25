/**
 * Self-repairing validation. {@link repairSpec} applies the safe, unambiguous
 * JSON Patch fixes that {@link validateSpec} attaches to its findings, then
 * re-validates — turning common agent mistakes (a misspelled chart type or
 * option, a name borrowed from another library, a temporal field typed as a
 * category) into a one-step correction instead of a full regenerate. Specs written
 * for another chart library are translated first. Only fixes the validator deems
 * unambiguous are applied; when the right correction is unclear, the error is left
 * for the agent to resolve.
 */

import type { ValidationError } from './validate';
import { validateSpec } from './validate';
import { recommendChart } from '../analyze/recommend';
import { applyTransforms, type Transform } from './transform';
import { applyPatch, toPointer, type JsonPatchOp } from './jsonpatch';
import { closest } from './suggest';
import { translateSpec, type Translation } from './foreign';
import { foreignLibrary } from './foreign/detect';

/** How aggressively {@link repairSpec} may infer missing or misspelled parts. */
export interface RepairOptions {
  /**
   * Repair level. `'safe'` preserves the historical behavior and only applies
   * validator-provided fixes; `'data'` may additionally infer unambiguous fixes
   * from the spec's own data array.
   */
  level?: 'safe' | 'data';
}

/** A patch operation plus the human-readable reason it was considered safe. */
export interface AppliedRepair {
  /** The JSON Patch operation that was applied. */
  op: JsonPatchOp;
  /** Short explanation of why this repair was applied. */
  rationale: string;
}

/** Result returned by {@link repairSpec}. */
export interface RepairResult {
  /** The (possibly) corrected spec — a new object; the input is never mutated. */
  spec: unknown;
  /** Patch operations that were applied, in order. Empty when nothing changed. */
  applied: JsonPatchOp[];
  /** Applied patch operations paired with their repair rationales. */
  appliedDetails: AppliedRepair[];
  /**
   * Structural errors that remain after repair. `remaining.length === 0` means
   * the repaired spec is valid. Advisory lint warnings are not counted here.
   */
  remaining: ValidationError[];
}

const MAX_PASSES = 8;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pathValue(doc: unknown, path: string): unknown {
  if (path === '') return doc;
  let current = doc;
  for (const part of path.replace(/\[(\d+)\]/g, '.$1').split('.')) {
    if (part === '') continue;
    if (Array.isArray(current)) {
      current = current[Number(part)];
    } else if (isObject(current)) {
      current = current[part];
    } else {
      return undefined;
    }
  }
  return current;
}

function dataRows(spec: unknown): Record<string, unknown>[] | undefined {
  if (!isObject(spec) || !Array.isArray(spec.data) || spec.data.length === 0) return undefined;
  if (spec.data.some((row) => !isObject(row) || row instanceof Date)) return undefined;
  return spec.data as Record<string, unknown>[];
}

function rationaleForValidationFix(op: JsonPatchOp): string {
  return `validator-provided safe fix at "${op.path}"`;
}

/** The rows the spec's own transform makes of its data. */
function drawnRows(spec: unknown): Record<string, unknown>[] | undefined {
  const rows = dataRows(spec);
  if (!rows || !isObject(spec) || !Array.isArray(spec.transform)) return rows;
  try {
    return applyTransforms(spec.transform as Transform[], rows);
  } catch {
    return undefined;
  }
}

/** The chart the data plainly calls for, or the one way it fits `type`; undefined when that is debatable. */
function uniqueRecommendation(spec: unknown, type?: string): unknown | undefined {
  const rows = drawnRows(spec);
  if (!rows) return undefined;
  const settled = (recommendation: { status?: string }): boolean => recommendation.status !== 'needs-decision';
  if (type !== undefined) {
    const matches = recommendChart(rows, { maxResults: 20 }).filter((rec) => isObject(rec.spec) && rec.spec.type === type && settled(rec));
    return matches.length === 1 ? matches[0].spec : undefined;
  }
  const [top, runnerUp] = recommendChart(rows, { maxResults: 2 });
  if (!top || !settled(top) || (runnerUp && top.score - runnerUp.score < 0.1)) return undefined;
  return top.spec;
}

function collectDataFixes(spec: unknown, findings: ValidationError[]): AppliedRepair[] {
  if (!isObject(spec)) return [];
  const repairs: AppliedRepair[] = [];
  for (const finding of findings) {
    if (finding.fixLevel !== 'data' || !finding.fix) continue;
    repairs.push(...finding.fix.map((op) => ({ op, rationale: finding.message })));
  }
  for (const finding of findings) {
    if (finding.suggestion?.kind !== 'field') continue;
    const value = pathValue(spec, finding.path);
    if (typeof value !== 'string') continue;
    const best = closest(value, finding.suggestion.candidates);
    if (!best || best === value) continue;
    repairs.push({
      op: { op: 'replace', path: toPointer(finding.path), value: best },
      rationale: `field "${value}" → "${best}" (nearest column)`,
    });
  }

  if (pathValue(spec, 'type') === undefined) {
    const recommended = uniqueRecommendation(spec);
    if (isObject(recommended) && typeof recommended.type === 'string') {
      repairs.push({
        op: { op: 'add', path: '/type', value: recommended.type },
        rationale: `type "${recommended.type}" inferred from data shape`,
      });
    }
  }

  const type = pathValue(spec, 'type');
  const encoding = pathValue(spec, 'encoding');
  // Ranking every chart costs a full look at the data, so only do it for an incomplete encoding.
  const incomplete = findings.some((finding) => /^encoding(?:\.[^.]+)?$/.test(finding.path));
  if (typeof type === 'string' && incomplete) {
    const recommended = uniqueRecommendation(spec, type);
    const recommendedEncoding = isObject(recommended) ? recommended.encoding : undefined;
    // Channels the spec has set refer to the columns as they are, so only a whole new encoding may reshape them.
    const steps = isObject(recommended) && Array.isArray(recommended.transform) ? recommended.transform : [];
    if (isObject(recommendedEncoding) && (steps.length === 0 || !isObject(encoding))) {
      repairs.push(...steps.map((step, i): AppliedRepair => ({
        op: i === 0 && !Array.isArray(spec.transform) ? { op: 'add', path: '/transform', value: [step] } : { op: 'add', path: '/transform/-', value: step },
        rationale: `step that brings the data into the shape "${type}" reads`,
      })));
      if (!isObject(encoding) && findings.some((finding) => finding.path === 'encoding')) {
        repairs.push({
          op: { op: 'add', path: '/encoding', value: recommendedEncoding },
          rationale: `encoding inferred from data shape for "${type}"`,
        });
      } else if (isObject(encoding)) {
        for (const finding of findings) {
          const match = /^encoding\.([^.]+)$/.exec(finding.path);
          if (!match) continue;
          const channel = match[1];
          if (encoding[channel] !== undefined || recommendedEncoding[channel] === undefined) continue;
          repairs.push({
            op: { op: 'add', path: toPointer(finding.path), value: recommendedEncoding[channel] },
            rationale: `channel "${channel}" inferred from data shape for "${type}"`,
          });
        }
      }
    }
  }

  return repairs;
}

/** Settings a rationale names before it only counts the rest. */
const MAX_LISTED = 12;

function translationRepair(path: string, { from, spec, dropped }: Translation): AppliedRepair {
  const listed = dropped.slice(0, MAX_LISTED).join(', ');
  const more = dropped.length > MAX_LISTED ? ` and ${dropped.length - MAX_LISTED} more` : '';
  return { op: { op: 'replace', path, value: spec }, rationale: `Translated from ${from}.${listed && ` Not carried over: ${listed}${more}.`}` };
}

/** A spec for another chart library as one of ours, or the views of a dashboard that are written for one. */
function translate(spec: unknown): AppliedRepair[] {
  const whole = translateSpec(spec);
  if (whole) return [translationRepair('', whole)];
  if (!isObject(spec) || spec.type !== 'dashboard' || !Array.isArray(spec.views)) return [];
  return spec.views.flatMap((view, i) => {
    const child = isObject(view) ? view.spec : undefined;
    if (!isObject(child) || !foreignLibrary(child)) return [];
    // Views without rows of their own show those of the dashboard.
    const translation = translateSpec(child.data === undefined ? { ...child, data: { values: spec.data } } : child);
    if (!translation) return [];
    const { data, ...rest } = translation.spec;
    return [translationRepair(`/views/${i}/spec`, data === spec.data ? { ...translation, spec: rest as Translation['spec'] } : translation)];
  });
}

/**
 * Apply every safe auto-fix `validateSpec` proposes, iterating until the spec is
 * valid or no further progress can be made (a fix may unlock another — e.g.
 * correcting the chart `type` changes which channels are required). A spec
 * written for another chart library is translated first (see `translateSpec`),
 * which is recorded as one `replace` of the whole document. Pure: the input is
 * never mutated, and parts no fix touches (the data) are shared with it.
 */
export function repairSpec(spec: unknown, options: RepairOptions = {}): RepairResult {
  const appliedDetails = translate(spec);
  let current: unknown = appliedDetails.length > 0 ? applyPatch(spec, appliedDetails.map((detail) => detail.op)) : spec;
  let result = validateSpec(current);
  const seen = new Set<string>();

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const findings = [...result.errors, ...result.warnings];
    let fixes = findings.flatMap((finding): AppliedRepair[] =>
      finding.fixLevel === 'data' ? [] : (finding.fix ?? []).map((op) => ({ op, rationale: rationaleForValidationFix(op) })));
    if (options.level === 'data' && fixes.length === 0) fixes = collectDataFixes(current, findings);
    if (fixes.length === 0) break;
    // Findings with one cause carry the same operation; inserting it twice would repeat a step.
    fixes = [...new Map(fixes.map((fix) => [JSON.stringify(fix.op), fix])).values()];

    // Guard against a set of fixes that keeps undoing itself.
    const signature = JSON.stringify(fixes.map((fix) => fix.op));
    if (seen.has(signature)) break;
    seen.add(signature);

    current = applyPatch(current, fixes.map((fix) => fix.op));
    appliedDetails.push(...fixes);
    result = validateSpec(current);
  }

  const library = foreignLibrary(current);
  const remaining = library ? [{ path: '', message: `This is a ${library} spec that has no equivalent here. Choose a chart type and write its Graphein spec: "type", rows in "data", and "encoding".` }] : result.errors;
  return { spec: current, applied: appliedDetails.map((detail) => detail.op), appliedDetails, remaining };
}
