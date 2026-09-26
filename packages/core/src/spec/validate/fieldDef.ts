import { parseColor } from '../../color/parse';
import { toPointer } from '../jsonpatch';
import { AGG_OPS, enumRepair, isObject, warnUnknownKeys, type FieldChecker, type Reporter } from './common';

const FIELD_TYPES = ['quantitative', 'temporal', 'ordinal', 'nominal'];
const SCALE_TYPES = ['linear', 'log', 'time', 'band', 'point'];
const FIELD_DEF_KEYS = ['field', 'type', 'aggregate', 'title', 'format', 'scale'];
const SCALE_KEYS = ['type', 'domain', 'nice', 'zero', 'clamp', 'padding', 'base', 'reverse'];

/** Validate an explicit categorical palette without normalizing or repairing it. */
export function validatePalette(palette: unknown, path: string, err: Reporter): void {
  if (palette === undefined || typeof palette === 'string') return;
  if (!Array.isArray(palette)) {
    err(path, '"palette" must be a palette name or a non-empty array of colors.');
    return;
  }
  if (palette.length === 0) {
    err(path, 'A categorical palette must contain at least one color. Choose colors, a named palette, or omit "palette" to use the theme.', { requiresDecision: true });
    return;
  }
  palette.forEach((value, i) => {
    const color = typeof value === 'string' ? parseColor(value) : null;
    if (!color || ![color.r, color.g, color.b, color.a].every(Number.isFinite)) {
      err(`${path}[${i}]`, 'Palette entries must be supported color strings.', { requiresDecision: true });
    }
  });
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

/** Validate a per-channel scale override against the public ScaleConfig shape. */
export function validateScale(path: string, scale: unknown, err: Reporter, warn: Reporter): void {
  if (scale === undefined) return;
  if (!isObject(scale)) {
    err(path, '"scale" must be an object.');
    return;
  }
  warnUnknownKeys(path, scale, SCALE_KEYS, warn);
  if (scale.type !== undefined && !SCALE_TYPES.includes(scale.type as string)) {
    err(`${path}.type`, `Expected "type" to be one of: ${SCALE_TYPES.join(', ')}.`, enumRepair(`${path}.type`, scale.type, SCALE_TYPES));
  }
  validateScaleDomain(path, scale, err, warn);
  for (const key of ['nice', 'zero', 'clamp', 'reverse'] as const) {
    if (scale[key] !== undefined && typeof scale[key] !== 'boolean') err(`${path}.${key}`, `"${key}" must be a boolean.`);
  }
  if (scale.padding !== undefined && (typeof scale.padding !== 'number' || !Number.isFinite(scale.padding) || scale.padding < 0 || scale.padding > 1)) {
    err(`${path}.padding`, '"padding" must be a finite number between 0 and 1.');
  }
  if (scale.base !== undefined && (typeof scale.base !== 'number' || !Number.isFinite(scale.base) || scale.base <= 0 || scale.base === 1)) {
    err(`${path}.base`, '"base" must be a finite positive number other than 1.');
  }
}

function validateScaleDomain(path: string, scale: Record<string, unknown>, err: Reporter, warn: Reporter): void {
  const domain = scale.domain;
  if (domain === undefined) return;
  if (!Array.isArray(domain) || domain.length !== 2) {
    err(`${path}.domain`, '"domain" must be a [min, max] pair or two category values.');
    return;
  }
  const allNumbers = domain.every((v) => typeof v === 'number' && Number.isFinite(v));
  const allStrings = domain.every((v) => typeof v === 'string');
  if (!allNumbers && !allStrings) {
    err(`${path}.domain`, '"domain" must contain either two finite numbers or two strings.');
  } else if (allNumbers && (domain[0] as number) >= (domain[1] as number)) {
    err(`${path}.domain`, '"domain" min must be less than max.');
  } else if (scale.type === 'log' && allNumbers && domain.some((v) => (v as number) <= 0)) {
    // A "log" scale needs a strictly positive domain — zero and negatives have
    // no logarithm. Keep this compatibility warning repairable by dropping the
    // explicit domain so the runtime can derive a positive one from data.
    warn(`${path}.domain`, 'A "log" scale needs a strictly positive domain; values <= 0 have no logarithm. The domain will be clamped to the positive data range.', {
      rule: 'log-scale-nonpositive-domain', severity: 'warning', fix: [{ op: 'remove', path: toPointer(`${path}.domain`) }],
    });
  }
}

/** Validate a FieldDef: field identity, enum-like options, and scale overrides. */
export function validateFieldDef(path: string, def: unknown, checkField: FieldChecker, err: Reporter, warn: Reporter): void {
  if (!isObject(def)) {
    err(path, 'Encoding channels must be field definition objects.');
    return;
  }
  warnUnknownKeys(path, def, FIELD_DEF_KEYS, warn);
  checkField(`${path}.field`, def.field);
  if (def.type !== undefined && !FIELD_TYPES.includes(def.type as string)) {
    err(`${path}.type`, `Expected "type" to be one of: ${FIELD_TYPES.join(', ')}.`, enumRepair(`${path}.type`, def.type, FIELD_TYPES));
  }
  if (def.aggregate !== undefined && !AGG_OPS.includes(def.aggregate as string)) {
    err(`${path}.aggregate`, `Expected "aggregate" to be one of: ${AGG_OPS.join(', ')}.`, enumRepair(`${path}.aggregate`, def.aggregate, AGG_OPS));
  }
  for (const key of ['title', 'format'] as const) {
    if (def[key] !== undefined && typeof def[key] !== 'string') err(`${path}.${key}`, `"${key}" must be a string.`);
  }
  validateScale(`${path}.scale`, def.scale, err, warn);
}

/** A ValueRef is a literal number or { field, aggregate? } (kpi/gauge/bullet). */
export function validateValueRef(path: string, ref: unknown, label: string, required: boolean, checkField: FieldChecker, err: Reporter): void {
  if (ref === undefined) {
    if (required) err(path, `"${label}" requires a "${path}" (a number or { field, aggregate? }).`);
    return;
  }
  if (isObject(ref)) {
    checkField(`${path}.field`, ref.field);
    if (ref.aggregate !== undefined && !AGG_OPS.includes(ref.aggregate as string)) {
      err(`${path}.aggregate`, `Expected "aggregate" to be one of: ${AGG_OPS.join(', ')}.`, enumRepair(`${path}.aggregate`, ref.aggregate, AGG_OPS));
    }
  } else if (typeof ref !== 'number') {
    err(path, `"${path}" must be a number or an object with a "field".`);
  } else if (!Number.isFinite(ref)) {
    err(path, `"${path}" must be a finite number.`);
  }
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
