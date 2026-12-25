import { enumRepair, isObject, type Reporter } from './common';

const FORMAT_TYPES = ['colorScale', 'bar', 'icon', 'rules'];

/** What table and matrix conditional formats need beyond their types: a kind to tell them apart by, and complete rules. */
export function validateConditionalFormat(path: string, format: unknown, err: Reporter): void {
  if (!isObject(format)) return;
  const { type, rules } = format;
  if (!FORMAT_TYPES.includes(type as string)) {
    err(`${path}.type`, 'Expected "colorScale", "bar", "icon", or "rules".', enumRepair(`${path}.type`, type, FORMAT_TYPES));
    return;
  }
  if (type === 'rules' && !(Array.isArray(rules) && rules.length)) err(`${path}.rules`, '"rules" conditional formatting requires a non-empty "rules" array.');
  if (!Array.isArray(rules)) return;
  rules.forEach((rule, i) => {
    if (isObject(rule)) validateRule(`${path}.rules[${i}]`, rule, err);
  });
}

function validateRule(path: string, { when, value, to }: Record<string, unknown>, err: Reporter): void {
  if (when === undefined) err(`${path}.when`, 'A rule needs "when", one of: gt, gte, lt, lte, eq, ne, between.');
  const equality = when === 'eq' || when === 'ne';
  if (value === undefined || (!equality && typeof value !== 'number')) {
    err(`${path}.value`, equality ? 'A rule needs a "value" to compare with.' : '"value" must be a finite number.');
  }
  if (when === 'between' && to === undefined) err(`${path}.to`, '"between" rules require a finite numeric "to".');
}
