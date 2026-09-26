import { isObject, type Reporter, type ValidationError, type ValidationResult } from './common';
import { validateThemePalette } from './fieldDef';
import { validateInteraction } from './interaction';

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
  if (spec.data !== undefined && !Array.isArray(spec.data)) err('data', '"data" must be an array of records.');
  const ids = validateViews(spec, validateChild, err, warn);
  validateInteraction(spec, err, warn);
  validateDashboardInteractions(spec.interactions, ids, err);
  if (spec.subtitle !== undefined && typeof spec.subtitle !== 'string') err('subtitle', '"subtitle" must be a string.');
  validateLayout(spec.layout, ids, err);
  return { valid: errors.length === 0, errors, warnings };
}

/** Validate dashboard cards and collect the valid ids used by later references. */
function validateViews(spec: Record<string, unknown>, validateChild: ChildValidator, err: Reporter, warn: Reporter): Set<string> {
  const ids = new Set<string>();
  const views = spec.views;
  if (!Array.isArray(views) || views.length === 0) {
    err('views', '"dashboard" requires a non-empty "views" array.');
    return ids;
  }
  views.forEach((v, i) => validateView(`views[${i}]`, v, i, spec, ids, validateChild, err, warn));
  return ids;
}

function validateView(path: string, v: unknown, index: number, root: Record<string, unknown>, ids: Set<string>, validateChild: ChildValidator, err: Reporter, warn: Reporter): void {
  if (!isObject(v)) {
    err(path, 'Each view must be an object { id, spec }.');
    return;
  }
  validateViewIdentity(path, v, ids, err);
  validateViewFrame(path, v, err);
  validateResponsive(`${path}.responsive`, v.responsive, err);
  if (!isObject(v.spec)) {
    err(`${path}.spec`, 'A view needs a "spec" (a chart or slicer).');
    return;
  }
  const childSpec = v.spec.data === undefined && Array.isArray(root.data) ? { ...v.spec, data: root.data } : v.spec;
  const res = validateChild(childSpec);
  const prefix = (p: string) => (p ? `views[${index}].spec.${p}` : `views[${index}].spec`);
  // Keep descriptive evidence without applying child-relative patches at the
  // dashboard root.
  for (const { path: childPath, message, fix: _fix, ...detail } of res.errors) err(prefix(childPath), message, detail);
  for (const { path: childPath, message, fix: _fix, ...detail } of res.warnings) warn(prefix(childPath), message, detail);
}

function validateViewIdentity(path: string, v: Record<string, unknown>, ids: Set<string>, err: Reporter): void {
  if (typeof v.id !== 'string' || v.id === '') err(`${path}.id`, 'A view needs a non-empty "id".');
  else if (ids.has(v.id)) err(`${path}.id`, `Duplicate view id "${v.id}".`);
  else ids.add(v.id);
}

function validateViewFrame(path: string, v: Record<string, unknown>, err: Reporter): void {
  for (const k of ['x', 'y', 'w', 'h'] as const) {
    const n = v[k];
    if (n !== undefined && (typeof n !== 'number' || !Number.isFinite(n) || n < 1)) err(`${path}.${k}`, `"${k}" must be a positive number.`);
  }
  for (const k of ['title', 'subtitle', 'background', 'accent'] as const) {
    if (v[k] !== undefined && typeof v[k] !== 'string') err(`${path}.${k}`, `"${k}" must be a string.`);
  }
  if (v.frame !== undefined && typeof v.frame !== 'boolean') err(`${path}.frame`, '"frame" must be a boolean.');
  if (v.padding !== undefined && v.padding !== 'none' && v.padding !== 'standard') err(`${path}.padding`, 'Expected "none" or "standard".');
}

function validateResponsive(path: string, responsive: unknown, err: Reporter): void {
  if (responsive === undefined) return;
  if (!Array.isArray(responsive)) {
    err(path, '"responsive" must be an array of { maxWidth, w?, h?, hidden? }.');
    return;
  }
  responsive.forEach((rule, j) => validateResponsiveRule(`${path}[${j}]`, rule, err));
}

function validateResponsiveRule(path: string, rule: unknown, err: Reporter): void {
  if (!isObject(rule)) {
    err(path, 'Each responsive rule must be an object { maxWidth, w?, h?, hidden? }.');
    return;
  }
  const maxWidth = rule.maxWidth;
  if (typeof maxWidth !== 'number' || !Number.isFinite(maxWidth) || maxWidth < 1) err(`${path}.maxWidth`, '"maxWidth" must be a positive number.');
  for (const k of ['w', 'h'] as const) {
    const n = rule[k];
    if (n !== undefined && (typeof n !== 'number' || !Number.isFinite(n) || n < 1)) err(`${path}.${k}`, `"${k}" must be a positive number.`);
  }
  if (rule.hidden !== undefined && typeof rule.hidden !== 'boolean') err(`${path}.hidden`, '"hidden" must be a boolean.');
}

function validateDashboardInteractions(interactions: unknown, ids: Set<string>, err: Reporter): void {
  if (interactions === undefined || interactions === 'auto' || interactions === 'none') return;
  if (!Array.isArray(interactions)) {
    err('interactions', '"interactions" must be "auto", "none", or an array of links.');
    return;
  }
  interactions.forEach((link, i) => validateLink(`interactions[${i}]`, link, ids, err));
}

function validateLink(path: string, link: unknown, ids: Set<string>, err: Reporter): void {
  if (!isObject(link)) {
    err(path, 'Each link must be an object { source, target }.');
    return;
  }
  if (typeof link.source !== 'string' || !ids.has(link.source)) err(`${path}.source`, 'Link "source" must reference a view id.');
  validateLinkTarget(`${path}.target`, link.target, ids, err);
  if (link.as !== undefined && !['highlight', 'filter', 'none'].includes(link.as as string)) err(`${path}.as`, 'Expected "highlight", "filter", or "none".');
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

/** Validate page-level layout chrome and references to previously collected ids. */
function validateLayout(layout: unknown, ids: Set<string>, err: Reporter): void {
  if (layout === undefined) return;
  if (!isObject(layout)) {
    err('layout', '"layout" must be an object { cols?, rowHeight?, gap?, breakpoints?, navigators?, sections? }.');
    return;
  }
  validateLayoutScalars(layout, err);
  validateBreakpoints(layout.breakpoints, err);
  validateSections(layout.sections, ids, err);
}

function validateLayoutScalars(layout: Record<string, unknown>, err: Reporter): void {
  for (const k of ['cols', 'rowHeight', 'gap', 'maxWidth', 'padding'] as const) {
    const n = layout[k];
    if (n !== undefined && (typeof n !== 'number' || !Number.isFinite(n) || n < 0)) err(`layout.${k}`, `"${k}" must be a non-negative number.`);
  }
  if (layout.navigators !== undefined && layout.navigators !== 'top' && layout.navigators !== 'inline') err('layout.navigators', 'Expected "top" or "inline".');
  if (layout.preset !== undefined && !['auto', 'kpi-first', 'sidebar'].includes(layout.preset as string)) err('layout.preset', 'Expected "auto", "kpi-first", or "sidebar".');
  if (layout.density !== undefined && !['compact', 'standard', 'comfortable'].includes(layout.density as string)) err('layout.density', 'Expected "compact", "standard", or "comfortable".');
}

function validateBreakpoints(breakpoints: unknown, err: Reporter): void {
  if (breakpoints === undefined) return;
  if (!Array.isArray(breakpoints)) {
    err('layout.breakpoints', '"breakpoints" must be an array of { maxWidth, cols }.');
    return;
  }
  breakpoints.forEach((bp, i) => {
    if (!isObject(bp)) {
      err(`layout.breakpoints[${i}]`, 'Each breakpoint must be an object { maxWidth, cols }.');
      return;
    }
    for (const k of ['maxWidth', 'cols'] as const) {
      const n = bp[k];
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 1) err(`layout.breakpoints[${i}].${k}`, `"${k}" must be a positive number.`);
    }
  });
}

function validateSections(sections: unknown, ids: Set<string>, err: Reporter): void {
  if (sections === undefined) return;
  if (!Array.isArray(sections)) {
    err('layout.sections', '"sections" must be an array of dashboard sections.');
    return;
  }
  const sectionViewIds = new Set<string>();
  sections.forEach((section, i) => validateSection(`layout.sections[${i}]`, section, ids, sectionViewIds, err));
}

function validateSection(path: string, section: unknown, ids: Set<string>, sectionViewIds: Set<string>, err: Reporter): void {
  if (!isObject(section)) {
    err(path, 'Each section must be an object { views }.');
    return;
  }
  validateSectionScalars(path, section, err);
  if (!Array.isArray(section.views)) err(`${path}.views`, '"views" must be an array of view ids.');
  else section.views.forEach((id, j) => validateSectionView(`${path}.views[${j}]`, id, ids, sectionViewIds, err));
}

function validateSectionScalars(path: string, section: Record<string, unknown>, err: Reporter): void {
  for (const k of ['id', 'title', 'subtitle', 'background'] as const) {
    if (section[k] !== undefined && typeof section[k] !== 'string') err(`${path}.${k}`, `"${k}" must be a string.`);
  }
  for (const k of ['cols', 'rowHeight'] as const) {
    const n = section[k];
    if (n !== undefined && (typeof n !== 'number' || !Number.isFinite(n) || n < 1)) err(`${path}.${k}`, `"${k}" must be a positive number.`);
  }
  if (section.collapsed !== undefined && typeof section.collapsed !== 'boolean') err(`${path}.collapsed`, '"collapsed" must be a boolean.');
}

function validateSectionView(path: string, id: unknown, ids: Set<string>, sectionViewIds: Set<string>, err: Reporter): void {
  if (typeof id !== 'string' || id === '') err(path, 'Section view references must be non-empty strings.');
  else if (!ids.has(id)) err(path, `Section view "${id}" must reference an existing view id.`);
  else if (sectionViewIds.has(id)) err(path, `View "${id}" is already assigned to another section.`);
  else sectionViewIds.add(id);
}
