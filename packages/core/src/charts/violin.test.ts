// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Surface } from '../render/surface';
import { buildCartesianModel } from '../runtime/cartesian';
import type { ViolinSpec } from '../spec/types';
import { validateSpec } from '../spec/validate';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import { resolveTheme } from '../theme';
import type { Datum } from '../types';
import { buildViolinInteraction, drawViolin, layoutViolins, type ViolinMark } from './violin';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

/** `count` evenly spread quantiles of a bell curve, so shapes are exact rather than random. */
const bell = (mean: number, deviation: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => {
    const p = (i + 0.5) / count;
    return mean + deviation * Math.log(p / (1 - p)) * 0.5513;
  });
const sample = (group: unknown, values: number[]): Datum[] => values.map((value) => ({ group, value }));

const violinSpec = (data: Datum[], over: Partial<ViolinSpec> = {}): ViolinSpec => ({
  type: 'violin',
  data,
  encoding: { x: { field: 'group' }, y: { field: 'value' } },
  ...over,
});
const build = (spec: ViolinSpec) => buildCartesianModel(spec, resolveTheme('light'), { width: 640, height: 400 });
const marksOf = (spec: ViolinSpec): ViolinMark[] => layoutViolins(build(spec))!.marks;
const areaOf = ({ profile, top, bottom }: ViolinMark): number =>
  ((bottom - top) / (profile.length - 1)) * (profile.reduce((sum, w) => sum + w, 0) - (profile[0] + profile[profile.length - 1]) / 2);
/** Local maxima of an outline: the peaks a reader would count. */
const peaks = ({ profile }: ViolinMark): number =>
  profile.filter((w, i) => i > 0 && i < profile.length - 1 && w > profile[i - 1] && w >= profile[i + 1]).length;

describe('validateSpec — violin', () => {
  it('accepts a basic violin and names each bad option', () => {
    expect(validateSpec(violinSpec(sample('A', [1, 2, 3]))).errors).toEqual([]);
    const bad = violinSpec(sample('A', [1, 2, 3]), { inner: 'lines', points: 'yes', bandwidth: 0 } as never);
    expect(validateSpec(bad).errors.map((error) => error.path).sort()).toEqual(['bandwidth', 'inner', 'points']);
  });
});

describe('layoutViolins', () => {
  it('encloses the same area whatever the group\'s size or spread', () => {
    const [wide, narrow] = marksOf(violinSpec([...sample('wide', bell(50, 15, 900)), ...sample('narrow', bell(50, 3, 60))]));
    expect(areaOf(narrow) / areaOf(wide)).toBeCloseTo(1, 1);
    expect(Math.max(...narrow.profile)).toBeGreaterThan(Math.max(...wide.profile) * 2);
  });

  it('shows two peaks where the data has two, until the bandwidth smooths them away', () => {
    const data = sample('A', [...bell(20, 3, 200), ...bell(60, 3, 200)]);
    expect(peaks(marksOf(violinSpec(data))[0])).toBe(2);
    expect(peaks(marksOf(violinSpec(data, { bandwidth: 30 }))[0])).toBe(1);
  });

  it('ends exactly at the smallest and largest observations', () => {
    const model = build(violinSpec(sample('A', bell(50, 10, 80))));
    const [mark] = layoutViolins(model)!.marks;
    const values = bell(50, 10, 80);
    expect(mark.bottom).toBeCloseTo(model.y.pixel(values[0]), 9);
    expect(mark.top).toBeCloseTo(model.y.pixel(values[79]), 9);
  });

  it('draws a group without spread as a level line instead of an infinite spike', () => {
    const [flat, shaped] = marksOf(violinSpec([...sample('flat', [40, 40, 40]), ...sample('shaped', bell(50, 10, 50))]));
    expect(flat.profile).toHaveLength(2);
    expect(shaped.profile.every(Number.isFinite)).toBe(true);
    expect(Math.max(...shaped.profile)).toBeGreaterThan(10);
  });

  it('leaves values a log axis cannot place out of the estimate', () => {
    const [mark] = marksOf(violinSpec(sample('A', [-5, 0, ...bell(100, 20, 60)]), {
      encoding: { x: { field: 'group' }, y: { field: 'value', scale: { type: 'log' } } },
    }));
    expect(mark.count).toBe(60);
    expect([mark.top, mark.bottom, ...mark.profile].every(Number.isFinite)).toBe(true);
  });

  it('dots a bounded number of observations, all inside the outline', () => {
    const [mark] = marksOf(violinSpec(sample('A', bell(50, 10, 5000)), { points: true }));
    expect(mark.points).toHaveLength(1000);
    const half = Math.max(...mark.profile);
    expect(mark.points.every(({ dx, y }) => Math.abs(dx) <= half && y >= mark.top && y <= mark.bottom)).toBe(true);
  });
});

describe('drawViolin', () => {
  it('draws the quartile box, quartile lines, or neither', () => {
    const calls = (inner?: ViolinSpec['inner']) => {
      const { ctx, methodCalls } = createCanvasStub({ width: 640, height: 400 });
      drawViolin({ marks: { ctx }, width: 640, height: 400 } as unknown as Surface, build(violinSpec(sample('A', bell(50, 10, 60)), { inner })));
      return { fills: methodCalls('fill'), strokes: methodCalls('stroke') };
    };
    expect(calls('none')).toEqual({ fills: 1, strokes: 1 });
    expect(calls()).toEqual({ fills: 3, strokes: 2 });
    expect(calls('quartiles')).toEqual({ fills: 1, strokes: 4 });
  });
});

describe('buildViolinInteraction', () => {
  it('reads out the quartiles and range, and selects the hovered category and series', () => {
    const day = new Date(2024, 0, 1);
    const data = ['a', 'b'].flatMap((series) => sample(day, [1, 2, 3, 4, 100]).map((row) => ({ ...row, series })));
    const model = build(violinSpec(data, {
      encoding: { x: { field: 'group', type: 'nominal', format: '%b %Y' }, y: { field: 'value' }, series: { field: 'series' } },
    }));
    const second = layoutViolins(model)!.marks[1];
    const interaction = buildViolinInteraction(model)!;
    const { content } = interaction.hitTest(second.cx, second.yMed)!;
    expect(content.title).toBe('Jan 2024 · b');
    expect(content.rows.map((row) => [row.label, row.value])).toEqual([
      ['Max', '100'], ['Q3', '4'], ['Median', '3'], ['Q1', '2'], ['Min', '1'], ['n', '5'],
    ]);
    expect(interaction.pick!(second.cx, second.yMed)).toEqual({ kind: 'point', fields: ['group', 'series'], tuples: [[day, 'b']] });
    expect(interaction.hitTest(second.cx, second.top - 40)).toBeNull();
  });
});
