/**
 * Self-repairing validation. {@link repairSpec} applies the safe, unambiguous
 * JSON Patch fixes that {@link validateSpec} attaches to its findings, then
 * re-validates — turning common agent mistakes (a misspelled chart type or enum,
 * a temporal field typed as a category) into a one-step correction instead of a
 * full regenerate. Only fixes the validator deems unambiguous are applied; when
 * the right correction is unclear, the error is left for the agent to resolve.
 */

import type { ValidationError } from './validate';
import { validateSpec } from './validate';
import { recommendChart } from '../analyze/recommend';
import { applyPatch, toPointer, type JsonPatchOp } from './jsonpatch';
import { closest } from './suggest';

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
  return spec.data.filter(isObject);
}

function dataColumns(spec: unknown): string[] {
  const rows = dataRows(spec);
  if (!rows || rows.length === 0) return [];
  return [...new Set(rows.flatMap((row) => Object.keys(row)))];
}

function rationaleForValidationFix(op: JsonPatchOp): string {
  return `validator-provided safe fix at "${op.path}"`;
}

function uniqueRecommendedSpec(spec: unknown): unknown | undefined {
  const rows = dataRows(spec);
  if (!rows) return undefined;
  const recommendations = recommendChart(rows, { maxResults: 20 });
  if (recommendations.length === 0) return undefined;
  const [top, runnerUp] = recommendations;
  if (runnerUp && runnerUp.score === top.score) return undefined;
  return top.spec;
}

function uniqueRecommendationForType(spec: unknown, type: string): unknown | undefined {
  const rows = dataRows(spec);
  if (!rows) return undefined;
  const matches = recommendChart(rows, { maxResults: 20 }).filter((rec) => {
    return isObject(rec.spec) && rec.spec.type === type;
  });
  return matches.length === 1 ? matches[0].spec : undefined;
}

function collectDataFixes(spec: unknown, findings: ValidationError[]): AppliedRepair[] {
  if (!isObject(spec)) return [];
  const repairs: AppliedRepair[] = [];
  const columns = dataColumns(spec);

  for (const finding of findings) {
    if (finding.suggestion?.kind !== 'field') continue;
    const value = pathValue(spec, finding.path);
    if (typeof value !== 'string') continue;
    const best = closest(value, columns);
    if (!best || best === value) continue;
    repairs.push({
      op: { op: 'replace', path: toPointer(finding.path), value: best },
      rationale: `field "${value}" → "${best}" (nearest column)`,
    });
  }

  if (pathValue(spec, 'type') === undefined) {
    const recommended = uniqueRecommendedSpec(spec);
    if (isObject(recommended) && typeof recommended.type === 'string') {
      repairs.push({
        op: { op: 'add', path: '/type', value: recommended.type },
        rationale: `type "${recommended.type}" inferred from data shape`,
      });
    }
  }

  const type = pathValue(spec, 'type');
  const encoding = pathValue(spec, 'encoding');
  if (typeof type === 'string') {
    const recommended = uniqueRecommendationForType(spec, type);
    const recommendedEncoding = isObject(recommended) ? recommended.encoding : undefined;
    if (isObject(recommendedEncoding)) {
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

/**
 * Apply every safe auto-fix `validateSpec` proposes, iterating until the spec is
 * valid or no further progress can be made (a fix may unlock another — e.g.
 * correcting the chart `type` changes which channels are required). Pure: the
 * input spec is deep-cloned before any patch is applied.
 */
export function repairSpec(spec: unknown, options: RepairOptions = {}): RepairResult {
  let current: unknown = spec;
  const applied: JsonPatchOp[] = [];
  const appliedDetails: AppliedRepair[] = [];
  let prevSignature = '';
  const level = options.level ?? 'safe';

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const { errors, warnings } = validateSpec(current);
    const fixes: AppliedRepair[] = [];
    for (const finding of [...errors, ...warnings]) {
      if (finding.fix && finding.fix.length > 0) {
        fixes.push(...finding.fix.map((op) => ({ op, rationale: rationaleForValidationFix(op) })));
      }
    }
    if (level === 'data' && fixes.length === 0) {
      fixes.push(...collectDataFixes(current, [...errors, ...warnings]));
    }
    if (fixes.length === 0) break;

    // Guard against a non-converging fix set repeating forever.
    const ops = fixes.map((fix) => fix.op);
    const signature = JSON.stringify(ops);
    if (signature === prevSignature) break;
    prevSignature = signature;

    current = applyPatch(current, ops);
    applied.push(...ops);
    appliedDetails.push(...fixes);
  }

  return { spec: current, applied, appliedDetails, remaining: validateSpec(current).errors };
}
