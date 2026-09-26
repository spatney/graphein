import { describe, expect, it } from 'vitest';
import { repairSpec } from './repair';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

describe('repairSpec hardening', () => {
  it('does not mutate a deeply frozen input', () => {
    const spec = deepFreeze({
      type: 'baar',
      data: [{ category: 'A', value: 1 }],
      encoding: { x: { field: 'category' }, y: { field: 'value' } },
    });
    const repaired = repairSpec(spec);
    expect((repaired.spec as { type: string }).type).toBe('bar');
    expect(spec.type).toBe('baar');
  });

  it('is idempotent after applying safe fixes', () => {
    const first = repairSpec({
      type: 'kpi',
      data: [{ value: 1 }],
      value: { field: 'value', aggregate: 'summ' },
    });
    const second = repairSpec(first.spec);
    expect(second.applied).toEqual([]);
    expect(second.remaining).toEqual([]);
  });
});
