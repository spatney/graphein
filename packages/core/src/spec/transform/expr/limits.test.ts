import { describe, expect, it } from 'vitest';
import { checkExpression, compileExpression } from './index';

describe('calculate expression hardening', () => {
  it('reports excessive length and nesting without throwing', () => {
    expect(checkExpression('1'.repeat(10_001))?.message).toContain('length exceeds');
    const deep = `${'('.repeat(101)}1${')'.repeat(101)}`;
    expect(checkExpression(deep)?.message).toContain('nesting exceeds');
  });

  it('rejects unknown functions and invalid arity during validation', () => {
    expect(checkExpression('notAFunction(value)')?.message).toContain('Unknown function "notAFunction"');
    expect(checkExpression('pow(value)')?.message).toContain('expects 2 argument');
  });

  it('does not read inherited or prototype fields while evaluating', () => {
    const proto = { inherited: 10 };
    const row = Object.create(proto) as Record<string, unknown>;
    row.value = 2;
    expect(compileExpression('inherited')(row)).toBeUndefined();
    expect(compileExpression('datum["__proto__"]')(row)).toBeUndefined();
    expect(compileExpression('datum["constructor"]')(row)).toBeUndefined();
  });
});
