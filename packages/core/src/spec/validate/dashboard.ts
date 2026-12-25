import type { ChartType } from '../types';
import type { Datum } from '../../types';
import { dataFields } from '../../util/profile';
import { isSelectable, isSlicerType } from '../selectionFields';
import { readOnPage } from '../textValues';
import { applyTransforms, type Transform } from '../transform';
import { checkNumber, isObject, type Reporter, type ValidationError, type ValidationResult } from './common';
import { validateThemePalette } from './fieldDef';
import { validateFieldList, validateInteraction } from './interaction';
import { validateLocale } from './locale';
import { validateShape } from './shape';
import { validateTransform } from './transform';

export type ChildValidator = (spec: unknown) => ValidationResult;

/**
 * Validate a DashboardSpec: view-id uniqueness, grid placement, child specs,
 * cross-interaction links, and layout sections. The public wrapper supplies the
 * recursive child validator so this module stays independent of the facade.
 */
export function validateDashboardCore(spec: Record<string, unknown>, validateChild: ChildValidator): ValidationResult {
  const errors: ValidationError[] = [];
  const warnings: ValidationError[] = [];
  const err = (path: string, message: string, extra?: Partial<ValidationError>) => errors.push({ path, message, ...extra });
  const warn = (path: string, message: string, extra?: Partial<ValidationError>) => warnings.push({ path, message, ...extra });
  validateThemePalette(spec.theme, warn);
  validateLocale(spec.locale, err, warn);
  if (spec.data !== undefined && !Array.isArray(spec.data)) err('data', '"data" must be an array of records.');
  const ids = validateViews(spec, sharedRows(spec, errors, err, warn), validateChild, err, warn);
  validateInteraction(spec, err, warn);
  validateDashboardInteractions(spec, ids, err, warn);
  validateLayout(spec.layout, ids, err);
  validateShape('dashboard', spec, errors, warnings);
  return { valid: errors.length === 0, errors, warnings };
}

/** The rows views inherit: the page's data after its own `transform`, or undefined without any. */
function sharedRows(spec: Record<string, unknown>, errors: readonly ValidationError[], err: Reporter, warn: Reporter): unknown[] | undefined {
  const rows = Array.isArray(spec.data) ? spec.data as Datum[] : undefined;
  if (spec.transform === undefined) return rows;
  const errorsBefore = errors.length;
  validateTransform(spec.transform, rows?.length ? new Set(dataFields(rows)) : null, err, warn);
  if (errors.length > errorsBefore || !rows) return rows;
  try {
    return applyTransforms(spec.transform as Transform[], rows);
  } catch {
    // Malformed rows, which every view that reads them reports.
    return rows;
  }
}

/** Validate dashboard cards and collect the valid ids used by later references. */
function validateViews(spec: Record<string, unknown>, rows: unknown[] | undefined, validateChild: ChildValidator, err: Reporter, warn: Reporter): Set<string> {
  const ids = new Set<string>();
  const views = spec.views;
  if (!Array.isArray(views) || views.length === 0) {
    err('views', '"dashboard" requires a non-empty "views" array.');
    return ids;
  }
  views.forEach((v, i) => validateView(`views[${i}]`, v, i, spec, rows, ids, validateChild, err, warn));
  return ids;
}

function validateView(path: string, v: unknown, index: number, page: Record<string, unknown>, rows: unknown[] | undefined, ids: Set<string>, validateChild: ChildValidator, err: Reporter, warn: Reporter): void {
  if (!isObject(v)) return;
  validateViewIdentity(path, v, ids, err);
  validateViewFrame(path, v, err);
  if (!isObject(v.spec)) {
    err(`${path}.spec`, 'A view needs a "spec" (a chart or slicer).');
    return;
  }
  const inherits = v.spec.data === undefined && rows !== undefined;
  const res = validateChild(inherits ? { ...v.spec, data: rows } : v.spec);
  const prefix = (p: string) => (p ? `views[${index}].spec.${p}` : `views[${index}].spec`);
  const relocate = (finding: ValidationError): ValidationError => {
    if (!finding.fix) return finding;
    const { shared, own } = inherits ? readOnPage(finding, page) : { shared: [], own: finding.fix };
    return { ...finding, fix: [...shared, ...own.map((op) => ({ ...op, path: `/views/${index}/spec${op.path}` }))] };
  };
  for (const { path: childPath, message, ...detail } of res.errors.map(relocate)) err(prefix(childPath), message, detail);
  for (const { path: childPath, message, ...detail } of res.warnings.map(relocate)) warn(prefix(childPath), message, detail);
}

function validateViewIdentity(path: string, v: Record<string, unknown>, ids: Set<string>, err: Reporter): void {
  if (typeof v.id !== 'string' || v.id === '') err(`${path}.id`, 'A view needs a non-empty "id".');
  else if (ids.has(v.id)) err(`${path}.id`, `Duplicate view id "${v.id}".`);
  else ids.add(v.id);
}

/** Grid placement counts cells, from one. */
function validateViewFrame(path: string, v: Record<string, unknown>, err: Reporter): void {
  for (const key of ['x', 'y', 'w', 'h'] as const) checkNumber(`${path}.${key}`, v[key], { min: 1 }, err);
  if (!Array.isArray(v.responsive)) return;
  v.responsive.forEach((rule, i) => {
    if (!isObject(rule)) return;
    const at = `${path}.responsive[${i}]`;
    if (rule.maxWidth === undefined) err(`${at}.maxWidth`, 'A responsive rule needs a "maxWidth" in pixels.');
    for (const key of ['maxWidth', 'w', 'h'] as const) checkNumber(`${at}.${key}`, rule[key], { min: 1 }, err);
  });
}
function validateDashboardInteractions(spec: Record<string, unknown>, ids: Set<string>, err: Reporter, warn: Reporter): void {
  const { interactions, views } = spec;
  if (!Array.isArray(interactions)) return;
  const specs = new Map((Array.isArray(views) ? views : []).filter(isObject).map((view) => [view.id, view.spec]));
  interactions.forEach((link, i) => validateLink(`interactions[${i}]`, link, ids, specs, err, warn));
}

function validateLink(
  path: string, link: unknown, ids: Set<string>, specs: ReadonlyMap<unknown, unknown>, err: Reporter, warn: Reporter,
): void {
  if (!isObject(link)) {
    err(path, 'Each link must be an object { source, target }.');
    return;
  }
  if (typeof link.source !== 'string' || !ids.has(link.source)) err(`${path}.source`, 'Link "source" must reference a view id.');
  validateLinkTarget(`${path}.target`, link.target, ids, err);
  if (link.as !== undefined && !['highlight', 'filter', 'none'].includes(link.as as string)) err(`${path}.as`, 'Expected "highlight", "filter", or "none".');
  validateFieldList(`${path}.fields`, link.fields, err);
  warnDeadLink(path, link, specs, warn);
}

/** A link can be well-formed and still do nothing; say so rather than leave the page silently unlinked. */
function warnDeadLink(path: string, link: Record<string, unknown>, specs: ReadonlyMap<unknown, unknown>, warn: Reporter): void {
  const specOf = (id: unknown): { type?: ChartType; as?: unknown; cascade?: unknown } => (isObject(specs.get(id)) ? specs.get(id) as object : {});
  const source = specOf(link.source);
  if (!source.type || link.as === 'none') return;
  const slicer = isSlicerType(source.type);
  if (!slicer && !isSelectable({ type: source.type })) {
    warn(`${path}.source`, `A "${source.type}" chart has nothing to click, so this link never applies. Link from a slicer or a chart with clickable marks.`);
    return;
  }
  const filters = (link.as ?? (slicer ? source.as ?? 'filter' : 'highlight')) === 'filter';
  for (const target of Array.isArray(link.target) ? link.target : [link.target]) {
    const { type, cascade } = specOf(target);
    if (target === link.source && filters) warn(`${path}.target`, 'A view is never filtered by its own selection; use "as": "highlight" to emphasize it.');
    else if (type && isSlicerType(type) && !(filters && cascade === true)) {
      warn(`${path}.target`, `Slicer "${String(target)}" only follows other selections when it has "cascade": true and the link filters.`);
    }
  }
}

function validateLinkTarget(path: string, target: unknown, ids: Set<string>, err: Reporter): void {
  if (target === undefined) {
    err(path, 'Link needs a "target" (a view id, an array, or "*").');
  } else if (target !== '*') {
    const targets = Array.isArray(target) ? target : [target];
    targets.forEach((t, j) => {
      if (typeof t !== 'string' || !ids.has(t)) err(`${path}${Array.isArray(target) ? `[${j}]` : ''}`, 'Link "target" must reference a view id.');
    });
  }
}

/** Validate layout sizes, and that sections name each view once. */
function validateLayout(layout: unknown, ids: Set<string>, err: Reporter): void {
  if (!isObject(layout)) return;
  for (const key of ['cols', 'rowHeight', 'maxWidth'] as const) checkNumber(`layout.${key}`, layout[key], { min: 1 }, err);
  for (const key of ['gap', 'padding'] as const) checkNumber(`layout.${key}`, layout[key], { min: 0 }, err);
  if (Array.isArray(layout.breakpoints)) {
    layout.breakpoints.forEach((breakpoint, i) => {
      if (!isObject(breakpoint)) return;
      for (const key of ['maxWidth', 'cols'] as const) {
        const path = `layout.breakpoints[${i}].${key}`;
        if (breakpoint[key] === undefined) err(path, `A breakpoint needs "${key}".`);
        checkNumber(path, breakpoint[key], { min: 1 }, err);
      }
    });
  }
  if (!Array.isArray(layout.sections)) return;
  const placed = new Set<string>();
  layout.sections.forEach((section, i) => validateSection(`layout.sections[${i}]`, section, ids, placed, err));
}

function validateSection(path: string, section: unknown, ids: Set<string>, placed: Set<string>, err: Reporter): void {
  if (!isObject(section)) return;
  for (const key of ['cols', 'rowHeight'] as const) checkNumber(`${path}.${key}`, section[key], { min: 1 }, err);
  if (!Array.isArray(section.views)) err(`${path}.views`, '"views" must be an array of view ids.');
  else section.views.forEach((id, i) => validateSectionView(`${path}.views[${i}]`, id, ids, placed, err));
}

function validateSectionView(path: string, id: unknown, ids: Set<string>, placed: Set<string>, err: Reporter): void {
  if (typeof id !== 'string' || id === '') err(path, 'Section view references must be non-empty strings.');
  else if (!ids.has(id)) err(path, `Section view "${id}" must reference an existing view id.`);
  else if (placed.has(id)) err(path, `View "${id}" is already assigned to another section.`);
  else placed.add(id);
}
