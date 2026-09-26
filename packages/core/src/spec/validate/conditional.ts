import { AGG_OPS, enumRepair, isObject, type Reporter } from './common';

/** Validate table/matrix conditional formatting options recursively. */
export function validateConditionalFormat(path: string, cf: unknown, err: Reporter): void {
  if (!isObject(cf)) {
    err(path, '"conditionalFormat" must be an object with a "type".');
    return;
  }
  if (!['colorScale', 'bar', 'icon', 'rules'].includes(cf.type as string)) {
    err(`${path}.type`, 'Expected "colorScale", "bar", "icon", or "rules".', enumRepair(`${path}.type`, cf.type, ['colorScale', 'bar', 'icon', 'rules']));
    return;
  }
  validateDomain(`${path}.domain`, cf.domain, err);
  if (cf.type === 'colorScale') validateColorScale(path, cf, err);
  else if (cf.type === 'bar') validateBarFormat(path, cf, err);
  else if (cf.type === 'icon') validateIconFormat(path, cf, err);
  else if (!Array.isArray(cf.rules) || cf.rules.length === 0) {
    err(`${path}.rules`, '"rules" conditional formatting requires a non-empty "rules" array.');
  } else {
    validateRules(`${path}.rules`, cf.rules, err, false);
  }
}

/** Validate a numeric [min, max] domain used by table/matrix formats. */
export function validateDomain(path: string, domain: unknown, err: Reporter): void {
  if (domain === undefined) return;
  if (!Array.isArray(domain) || domain.length !== 2 || domain.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
    err(path, '"domain" must be a [min, max] pair of finite numbers.');
  }
}

/** Validate an aggregate op or `false` in table totals. */
export function validateTotalOp(path: string, value: unknown, err: Reporter): void {
  if (value !== undefined && value !== false && (typeof value !== 'string' || !AGG_OPS.includes(value))) {
    err(path, `Expected false or one of: ${AGG_OPS.join(', ')}.`);
  }
}

function validateColorScale(path: string, cf: Record<string, unknown>, err: Reporter): void {
  if (cf.midpoint !== undefined && (typeof cf.midpoint !== 'number' || !Number.isFinite(cf.midpoint))) {
    err(`${path}.midpoint`, '"midpoint" must be a finite number.');
  }
  if (cf.diverging !== undefined && typeof cf.diverging !== 'boolean') err(`${path}.diverging`, '"diverging" must be a boolean.');
  if (cf.target !== undefined && cf.target !== 'background' && cf.target !== 'text') err(`${path}.target`, 'Expected "background" or "text".');
}

function validateBarFormat(path: string, cf: Record<string, unknown>, err: Reporter): void {
  if (cf.baseline !== undefined && cf.baseline !== 'zero' && cf.baseline !== 'min') err(`${path}.baseline`, 'Expected "zero" or "min".');
  if (cf.showValue !== undefined && typeof cf.showValue !== 'boolean') err(`${path}.showValue`, '"showValue" must be a boolean.');
  for (const key of ['color', 'negativeColor'] as const) {
    if (cf[key] !== undefined && typeof cf[key] !== 'string') err(`${path}.${key}`, `"${key}" must be a color string.`);
  }
}

function validateIconFormat(path: string, cf: Record<string, unknown>, err: Reporter): void {
  if (cf.set !== undefined && !['arrows', 'triangles', 'dots', 'trafficLights'].includes(cf.set as string)) {
    err(`${path}.set`, 'Expected "arrows", "triangles", "dots", or "trafficLights".', enumRepair(`${path}.set`, cf.set, ['arrows', 'triangles', 'dots', 'trafficLights']));
  }
  if (cf.position !== undefined && cf.position !== 'left' && cf.position !== 'right') err(`${path}.position`, 'Expected "left" or "right".');
  if (cf.rules !== undefined) validateRules(`${path}.rules`, cf.rules, err, true);
}

function validateRules(path: string, rules: unknown, err: Reporter, iconRules: boolean): void {
  if (!Array.isArray(rules)) {
    err(path, '"rules" must be an array.');
    return;
  }
  rules.forEach((rule, index) => validateRule(`${path}[${index}]`, rule, err, iconRules));
}

function validateRule(rulePath: string, rule: unknown, err: Reporter, iconRules: boolean): void {
  if (!isObject(rule)) {
    err(rulePath, 'Each rule must be an object.');
    return;
  }
  if (!['gt', 'gte', 'lt', 'lte', 'eq', 'ne', 'between'].includes(rule.when as string)) {
    err(`${rulePath}.when`, 'Expected one of: gt, gte, lt, lte, eq, ne, between.', enumRepair(`${rulePath}.when`, rule.when, ['gt', 'gte', 'lt', 'lte', 'eq', 'ne', 'between']));
  }
  if (iconRules || !['eq', 'ne'].includes(rule.when as string)) {
    if (typeof rule.value !== 'number' || !Number.isFinite(rule.value)) err(`${rulePath}.value`, '"value" must be a finite number.');
  } else if (typeof rule.value !== 'number' && typeof rule.value !== 'string') {
    err(`${rulePath}.value`, '"value" must be a number or string.');
  }
  if (rule.when === 'between' && (typeof rule.to !== 'number' || !Number.isFinite(rule.to))) err(`${rulePath}.to`, '"between" rules require a finite numeric "to".');
  if (rule.to !== undefined && (typeof rule.to !== 'number' || !Number.isFinite(rule.to))) err(`${rulePath}.to`, '"to" must be a finite number.');
  validateRuleStyle(rulePath, rule, err, iconRules);
}

function validateRuleStyle(rulePath: string, rule: Record<string, unknown>, err: Reporter, iconRules: boolean): void {
  if (!iconRules && rule.weight !== undefined && rule.weight !== 'bold' && rule.weight !== 'normal') err(`${rulePath}.weight`, 'Expected "bold" or "normal".');
  const keys = iconRules ? (['icon', 'color'] as const) : (['background', 'color', 'icon'] as const);
  for (const key of keys) {
    if (rule[key] !== undefined && typeof rule[key] !== 'string') err(`${rulePath}.${key}`, `"${key}" must be a string.`);
  }
}
