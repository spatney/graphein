import { describe, expect, it } from 'vitest';
import { applyPatch } from './jsonpatch';

describe('applyPatch security and RFC edge cases', () => {
  it('does not traverse or write prototype-polluting paths', () => {
    const out = applyPatch({}, [{ op: 'add', path: '/__proto__/polluted', value: 'yes' }]);
    expect(out).toEqual({});
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(applyPatch({ constructor: { prototype: {} } }, [{ op: 'add', path: '/constructor/prototype/polluted', value: true }])).toEqual({
      constructor: { prototype: {} },
    });
  });

  it('traverses only own properties', () => {
    const proto = { inherited: { value: 1 } };
    const doc = Object.create(proto) as { own: { value: number } };
    doc.own = { value: 1 };
    expect(applyPatch(doc, [{ op: 'replace', path: '/inherited/value', value: 2 }])).toEqual({ own: { value: 1 } });
  });

  it('skips invalid array indexes and only allows "-" for add', () => {
    const doc = { xs: [10, 20] };
    expect(applyPatch(doc, [{ op: 'add', path: '/xs/3', value: 30 }]).xs).toEqual([10, 20]);
    expect(applyPatch(doc, [{ op: 'add', path: '/xs/01', value: 30 }]).xs).toEqual([10, 20]);
    expect(applyPatch(doc, [{ op: 'replace', path: '/xs/-', value: 30 }]).xs).toEqual([10, 20]);
    expect(applyPatch(doc, [{ op: 'add', path: '/xs/-', value: 30 }]).xs).toEqual([10, 20, 30]);
  });
});
