import { isObject, type Reporter } from './common';

const DEBUG_SECTIONS = ['preview', 'spec', 'data', 'validation', 'report', 'summary'];

/** Validate shared visual chrome that every chart type may carry. */
export function validateSpecChrome(spec: Record<string, unknown>, err: Reporter): void {
  validateSketch(spec.sketch, err);
  validateDebug(spec.debug, err);
}

function validateSketch(sketch: unknown, err: Reporter): void {
  if (sketch === undefined || typeof sketch === 'boolean') return;
  if (!isObject(sketch)) {
    err('sketch', '"sketch" must be a boolean or a SketchConfig object.');
    return;
  }
  const fillStyle = sketch.fillStyle;
  if (fillStyle !== undefined && !['hachure', 'solid', 'cross-hatch'].includes(fillStyle as string)) {
    err('sketch.fillStyle', 'Expected "hachure", "solid", or "cross-hatch".');
  }
  for (const key of ['roughness', 'bowing', 'hachureGap', 'hachureAngle', 'strokeWidth', 'seed'] as const) {
    const v = sketch[key];
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) err(`sketch.${key}`, `"${key}" must be a finite number.`);
  }
}

function validateDebug(debug: unknown, err: Reporter): void {
  if (debug === undefined || typeof debug === 'boolean') return;
  if (!isObject(debug)) {
    err('debug', '"debug" must be a boolean or a DebugConfig object.');
    return;
  }
  validateDebugSections(debug.sections, err);
  const rows = debug.rows;
  if (rows !== undefined && (typeof rows !== 'number' || !Number.isFinite(rows) || rows < 0)) err('debug.rows', '"rows" must be a non-negative number.');
}

function validateDebugSections(sections: unknown, err: Reporter): void {
  if (sections === undefined) return;
  if (!Array.isArray(sections)) {
    err('debug.sections', '"sections" must be an array of section names.');
    return;
  }
  for (const s of sections) {
    if (!DEBUG_SECTIONS.includes(s as string)) err('debug.sections', `Unknown debug section "${String(s)}". Expected one of: ${DEBUG_SECTIONS.join(', ')}.`);
  }
}
