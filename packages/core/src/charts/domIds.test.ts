import { describe, expect, it } from 'vitest';
import { nextDomId } from './domIds';

describe('nextDomId', () => {
  it('generates deterministic per-owner ids without Math.random', () => {
    const left = {};
    const right = {};
    expect(nextDomId('dropdown', left)).toBe('graphein-dropdown-1');
    expect(nextDomId('dropdown', left)).toBe('graphein-dropdown-2');
    expect(nextDomId('spark', left)).toBe('graphein-spark-1');
    expect(nextDomId('dropdown', right)).toBe('graphein-dropdown-1');
  });
});
