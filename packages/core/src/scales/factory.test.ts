import { describe, expect, it } from 'vitest';
import { continuousScale } from './index';

const range: [number, number] = [0, 100];

describe('continuousScale', () => {
  it('spaces values by their root, power and signed log', () => {
    expect(continuousScale({ type: 'sqrt', domain: [0, 100], range }).map(25)).toBeCloseTo(50);
    expect(continuousScale({ type: 'pow', exponent: 2, domain: [0, 10], range }).map(5)).toBeCloseTo(25);
    const symlog = continuousScale({ type: 'symlog', domain: [-1000, 1000], range });
    expect(symlog.map(0)).toBeCloseTo(50);
    expect(symlog.map(10) - symlog.map(0)).toBeGreaterThan(symlog.map(1000) - symlog.map(990));
  });

  it.each(['linear', 'log', 'sqrt', 'pow', 'symlog'] as const)('inverts %s back to the data value', (type) => {
    const scale = continuousScale({ type, exponent: 3, domain: [1, 1000], range });
    for (const value of [1, 7, 250, 1000]) expect(scale.invert(scale.map(value))).toBeCloseTo(value, 6);
  });

  it('keeps negative values on the far side of zero for roots', () => {
    const scale = continuousScale({ type: 'sqrt', domain: [-100, 100], range });
    expect(scale.map(-25)).toBeCloseTo(100 - scale.map(25));
  });

  it('draws high to low when reversed, without changing the ticks', () => {
    const scale = continuousScale({ domain: [0, 100], range, reverse: true });
    expect([scale.map(0), scale.map(100)]).toEqual([100, 0]);
    expect(scale.ticks(5)).toEqual(continuousScale({ domain: [0, 100], range }).ticks(5));
  });

  it('labels symlog ticks at zero and powers of ten on both sides', () => {
    expect(continuousScale({ type: 'symlog', domain: [-1000, 1000], range }).ticks()).toEqual(expect.arrayContaining([-1000, -10, 0, 10, 1000]));
  });
});
