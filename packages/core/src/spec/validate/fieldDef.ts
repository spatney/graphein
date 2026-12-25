import { parseColor } from '../../color/parse';
import { toPointer } from '../jsonpatch';
import { checkNumber, isObject, type FieldChecker, type Reporter } from './common';

/** Validate an explicit categorical palette without normalizing or repairing it. */
export function validatePalette(palette: unknown, path: string, err: Reporter): void {
  if (palette === undefined || typeof palette === 'string') return;
  if (!Array.isArray(palette) && !isObject(palette)) {
    err(path, '"palette" must be a palette name, a non-empty array of colors, or a color per value.');
    return;
  }
  const entries = Array.isArray(palette) ? palette.map((value, i) => [`[${i}]`, value] as const) : Object.entries(palette).map(([name, value]) => [`.${name}`, value] as const);
  if (entries.length === 0) {
    err(path, 'A categorical palette must contain at least one color. Choose colors, a named palette, or omit "palette" to use the theme.', { requiresDecision: true });
    return;
  }
  for (const [at, value] of entries) {
    const color = typeof value === 'string' ? parseColor(value) : null;
    if (!color || ![color.r, color.g, color.b, color.a].every(Number.isFinite)) {
      err(`${path}${at}`, 'Palette entries must be supported color strings.', { requiresDecision: true });
    }
  }
}

/** Warn when a theme override opts into an empty palette fallback. */
export function validateThemePalette(theme: unknown, warn: Reporter): void {
  if (!isObject(theme) || !isObject(theme.color)) return;
  const palette = theme.color.palette;
  if (Array.isArray(palette) && palette.length === 0) {
    warn('theme.color.palette', 'An empty theme palette falls back to the base theme palette. Supply at least one color to keep an explicit palette.', {
      rule: 'empty-theme-palette', severity: 'warning', requiresDecision: true,
    });
  }
}

/** Validate a per-channel scale override. `fieldType` is the channel's declared type, if any. */
export function validateScale(path: string, scale: unknown, err: Reporter, warn: Reporter, fieldType?: unknown): void {
  if (!isObject(scale)) return;
  validateScaleDomain(path, scale, fieldType, err, warn);
  checkNumber(`${path}.padding`, scale.padding, { min: 0, max: 1 }, err);
  if (scale.base === 1) err(`${path}.base`, '"base" must be a finite positive number other than 1.');
  // Each shape parameter belongs to one scale type and does nothing on another.
  for (const [key, type] of [['base', 'log'], ['exponent', 'pow'], ['constant', 'symlog']] as const) {
    if (scale[key] === undefined) continue;
    checkNumber(`${path}.${key}`, scale[key], { above: 0 }, err);
    if (scale.type !== type) warn(`${path}.${key}`, `"${key}" only applies to a "${type}" scale and is ignored here.`);
  }
  if (scale.type === 'pow' && scale.exponent === undefined) {
    warn(`${path}.exponent`, 'A "pow" scale is linear until "exponent" is set (0.5 compresses large values, 2 spreads them).');
  }
}

function validateScaleDomain(path: string, scale: Record<string, unknown>, fieldType: unknown, err: Reporter, warn: Reporter): void {
  const domain = scale.domain;
  if (domain === undefined) return;
  if (!Array.isArray(domain) || domain.length === 0) {
    err(`${path}.domain`, '"domain" must be a [min, max] pair or a list of categories.');
    return;
  }
  const allNumbers = domain.every((v) => typeof v === 'number' && Number.isFinite(v));
  const allLabels = domain.every((v) => typeof v === 'string' || v instanceof Date);
  const categorical = fieldType === 'nominal' || fieldType === 'ordinal' || scale.type === 'band' || scale.type === 'point';
  if (!allNumbers && !allLabels) {
    err(`${path}.domain`, '"domain" must contain either finite numbers or strings, not a mix.');
  } else if (allNumbers && !categorical && domain.length !== 2) {
    err(`${path}.domain`, 'A continuous "domain" must be exactly [min, max].');
  } else if (allNumbers && !categorical && domain[0] === domain[1]) {
    err(`${path}.domain`, '"domain" ends must differ.');
  } else if (scale.type === 'log' && allNumbers && domain.some((v) => (v as number) <= 0)) {
    // A "log" scale needs a strictly positive domain — zero and negatives have
    // no logarithm. Keep this compatibility warning repairable by dropping the
    // explicit domain so the runtime can derive a positive one from data.
    warn(`${path}.domain`, 'A "log" scale needs a strictly positive domain; values <= 0 have no logarithm. The domain will be clamped to the positive data range.', {
      rule: 'log-scale-nonpositive-domain', severity: 'warning', fix: [{ op: 'remove', path: toPointer(`${path}.domain`) }],
    });
  }
}

/**
 * Other libraries count rows with a bare `{ aggregate: 'count' }`. Counting any
 * column that is always filled in gives the same number, so point it at one of the
 * chart's `others`. Returns the definition to validate further.
 */
export function nameCounted(path: string, def: unknown, others: readonly unknown[], err: Reporter): unknown {
  if (!isObject(def) || def.aggregate !== 'count' || def.field !== undefined) return def;
  const field = others.flatMap((other) => (isObject(other) && typeof other.field === 'string' && !other.aggregate ? [other.field] : []))[0];
  if (field === undefined) return def;
  err(`${path}.field`, `"count" needs a "field" too: any column that is always filled in, such as "${field}".`, {
    fix: [{ op: 'add', path: toPointer(`${path}.field`), value: field }],
  });
  return { ...def, field };
}

/** Validate a FieldDef: that its field exists, and its scale overrides. */
export function validateFieldDef(path: string, def: unknown, checkField: FieldChecker, err: Reporter, warn: Reporter): void {
  if (!isObject(def)) {
    err(path, 'Encoding channels must be field definition objects.');
    return;
  }
  checkField(`${path}.field`, def.field);
  validateScale(`${path}.scale`, def.scale, err, warn, def.type);
}

/** A ValueRef is a literal number or { field, aggregate? } (kpi/gauge/bullet). */
export function validateValueRef(path: string, ref: unknown, label: string, required: boolean, checkField: FieldChecker, err: Reporter): void {
  if (ref === undefined) {
    if (required) err(path, `"${label}" requires a "${path}" (a number or { field, aggregate? }).`);
    return;
  }
  if (isObject(ref)) checkField(`${path}.field`, ref.field);
}

/** Shared validation for histogram bins and the declarative bin transform. */
export function validateBinParams(path: string, bin: Record<string, unknown>, err: Reporter): void {
  if (bin.maxbins !== undefined && (typeof bin.maxbins !== 'number' || !Number.isInteger(bin.maxbins) || bin.maxbins < 1)) {
    err(`${path}.maxbins`, '"maxbins" must be a positive integer.');
  }
  if (bin.step !== undefined && (typeof bin.step !== 'number' || !Number.isFinite(bin.step) || bin.step <= 0)) {
    err(`${path}.step`, '"step" must be a finite positive number.');
  }
  if (bin.extent !== undefined) {
    const e = bin.extent as unknown;
    if (!Array.isArray(e) || e.length !== 2 || e.some((x) => typeof x !== 'number' || !Number.isFinite(x))) {
      err(`${path}.extent`, '"extent" must be a [min, max] pair of finite numbers.');
    } else if (e[0] >= e[1]) {
      err(`${path}.extent`, '"extent" min must be less than max.');
    }
  }
  if (bin.nice !== undefined && typeof bin.nice !== 'boolean') err(`${path}.nice`, '"nice" must be a boolean.');
}
