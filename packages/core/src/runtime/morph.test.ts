import { describe, expect, it } from 'vitest';
import { buildCartesianModel, type CartesianChartSpec } from './cartesian';
import { planGeometryMorph, MORPH_LIMITS } from './morph';
import { layoutBars, type BarGeometry, type BarMark } from '../charts/bar';
import { layoutLine, type LineGeometry } from '../charts/line';
import { layoutArea, type AreaGeometry } from '../charts/area';
import { layoutScatter, type ScatterGeometry } from '../charts/scatter';
import { layoutBoxes, type BoxGeometry } from '../charts/box';
import { layoutViolins, type ViolinGeometry } from '../charts/violin';
import { resolveTheme } from '../theme';
import type { AreaSpec, BarSpec, BoxSpec, LineSpec, ScatterSpec, ViolinSpec } from '../spec/types';
import type { Datum } from '../types';

const tokens = resolveTheme('light');
const model = (spec: CartesianChartSpec) => buildCartesianModel(spec, tokens, { width: 640, height: 400 });

const bars = (data: Datum[], over: Partial<BarSpec> = {}): BarGeometry =>
  layoutBars(model({ type: 'bar', data, encoding: { x: { field: 'q' }, y: { field: 'v' }, series: { field: 's' } }, ...over }))!;

const rows = (values: Record<string, number[]>, categories = ['Q1', 'Q2', 'Q3']): Datum[] =>
  Object.entries(values).flatMap(([s, vs]) => vs.map((v, i) => ({ q: categories[i], s, v })));

const byKey = (marks: readonly BarMark[]) => new Map(marks.map((mark) => [mark.key, mark]));

describe('planGeometryMorph — bars', () => {
  const from = bars(rows({ A: [10, 20, 30], B: [5, 5, 5] }));
  const to = bars(rows({ A: [30, 10, 20], B: [15, 5, 25] }));

  it('starts exactly on the outgoing marks and ends on the incoming geometry', () => {
    const morph = planGeometryMorph(from, to)!;
    const start = byKey((morph.at(0) as BarGeometry).marks);
    for (const mark of from.marks) expect(start.get(mark.key)).toMatchObject({ base: mark.base, end: mark.end, catStart: mark.catStart });
    expect(morph.at(1)).toBe(to);
  });

  it('interpolates value ends monotonically between the frames', () => {
    const morph = planGeometryMorph(from, to)!;
    const key = from.marks[0].key;
    const a = byKey(from.marks).get(key)!.end;
    const b = byKey(to.marks).get(key)!.end;
    const mid = byKey((morph.at(0.5) as BarGeometry).marks).get(key)!.end;
    expect(mid).toBeCloseTo((a + b) / 2, 6);
  });

  it('grows entering grouped bars from their own base and shrinks exiting ones onto theirs', () => {
    const fewer = bars(rows({ A: [10, 20, 30] }));
    const grow = planGeometryMorph(fewer, from)!.at(0) as BarGeometry;
    const entering = grow.marks.filter((mark) => mark.seriesKey === 'B');
    expect(entering).toHaveLength(3);
    for (const mark of entering) expect(mark.end).toBe(mark.base);
    const shrink = planGeometryMorph(from, fewer)!.at(0.999) as BarGeometry;
    const exiting = shrink.marks.filter((mark) => mark.seriesKey === 'B');
    expect(exiting).toHaveLength(3);
    for (const mark of exiting) expect(Math.abs(mark.end - mark.base)).toBeLessThan(0.1);
  });

  it('collapses an exiting stacked segment onto the persisting segment beneath it', () => {
    const stacked = bars(rows({ A: [10, 20, 30], B: [5, 5, 5], C: [7, 7, 7] }), { stack: true });
    const withoutB = bars(rows({ A: [10, 20, 30], C: [7, 7, 7] }), { stack: true });
    const morph = planGeometryMorph(stacked, withoutB)!;
    const end = morph.at(0.999) as BarGeometry;
    const target = byKey(withoutB.marks);
    for (const mark of end.marks.filter((m) => m.seriesKey === 'B')) {
      const below = target.get(`A\u0001${mark.category}`)!;
      expect(mark.base).toBeCloseTo(below.end, 1);
      expect(mark.end).toBeCloseTo(below.end, 1);
    }
  });

  it('sequences grouped ↔ stacked toggles as two moves over a longer duration', () => {
    const grouped = bars(rows({ A: [10, 20, 30], B: [5, 5, 5] }));
    const stacked = bars(rows({ A: [10, 20, 30], B: [5, 5, 5] }), { stack: true });
    const morph = planGeometryMorph(grouped, stacked)!;
    expect(morph.durationScale).toBeGreaterThan(1);
    // Stacking lifts first: early on the bars keep their grouped width.
    const early = byKey((morph.at(0.3) as BarGeometry).marks);
    for (const mark of grouped.marks) expect(early.get(mark.key)!.catThick).toBeCloseTo(mark.catThick, 0);
    expect(planGeometryMorph(grouped, bars(rows({ A: [1, 2, 3], B: [4, 5, 6] })))!.durationScale).toBeUndefined();
  });

  it('declines orientation flips and oversized frames', () => {
    const horizontal = bars(rows({ A: [10, 20, 30] }), { orientation: 'horizontal' });
    expect(planGeometryMorph(from, horizontal)).toBeNull();
    const huge: BarGeometry = { ...from, marks: Array.from({ length: MORPH_LIMITS.bars + 1 }, (_, i) => ({ ...from.marks[0], key: `k${i}` })) };
    expect(planGeometryMorph(huge, to)).toBeNull();
  });
});

const lineSpec = (data: Datum[]): LineSpec => ({
  type: 'line',
  data,
  encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' }, series: { field: 's' } },
});

describe('planGeometryMorph — lines', () => {
  it('moves matching vertices and grows new ones out of the outgoing polyline', () => {
    const from = layoutLine(model(lineSpec([{ x: 0, y: 0, s: 'a' }, { x: 10, y: 10, s: 'a' }])));
    const to = layoutLine(model(lineSpec([{ x: 0, y: 0, s: 'a' }, { x: 5, y: 9, s: 'a' }, { x: 10, y: 10, s: 'a' }])));
    const morph = planGeometryMorph(from, to)!;
    const start = (morph.at(0) as LineGeometry).series[0].points;
    expect(start).toHaveLength(3);
    // The inserted vertex starts on the old straight segment (collinear with its ends).
    const [p0, mid, p1] = start;
    const expectedY = p0.y + ((mid.x - p0.x) / (p1.x - p0.x)) * (p1.y - p0.y);
    expect(mid.y).toBeCloseTo(expectedY, 4);
    expect(morph.at(1)).toBe(to);
  });

  it('flattens dropped vertices onto the incoming polyline before removing them', () => {
    const from = layoutLine(model(lineSpec([{ x: 0, y: 0, s: 'a' }, { x: 5, y: 9, s: 'a' }, { x: 10, y: 10, s: 'a' }])));
    const to = layoutLine(model(lineSpec([{ x: 0, y: 0, s: 'a' }, { x: 10, y: 10, s: 'a' }])));
    const nearEnd = (planGeometryMorph(from, to)!.at(0.9999) as LineGeometry).series[0].points;
    expect(nearEnd).toHaveLength(3);
    const [p0, mid, p1] = nearEnd;
    expect(mid.y).toBeCloseTo(p0.y + ((mid.x - p0.x) / (p1.x - p0.x)) * (p1.y - p0.y), 1);
  });

  it('fades whole series in and out', () => {
    const one = layoutLine(model(lineSpec([{ x: 0, y: 1, s: 'a' }, { x: 1, y: 2, s: 'a' }])));
    const two = layoutLine(model(lineSpec([{ x: 0, y: 1, s: 'a' }, { x: 1, y: 2, s: 'a' }, { x: 0, y: 3, s: 'b' }, { x: 1, y: 1, s: 'b' }])));
    const entering = (planGeometryMorph(one, two)!.at(0.25) as LineGeometry).series.find((s) => s.series.key === 'b')!;
    expect(entering.alpha).toBeCloseTo(0.25, 6);
    const exiting = (planGeometryMorph(two, one)!.at(0.25) as LineGeometry).series.find((s) => s.series.key === 'b')!;
    expect(exiting.alpha).toBeCloseTo(0.75, 6);
  });

  it('fades in a series that previously drew nothing instead of snapping to its shape', () => {
    const blank = layoutLine(model(lineSpec([{ x: 0, y: 1, s: 'a' }, { x: 1, y: 2, s: 'a' }, { x: 0, y: null, s: 'b' }, { x: 1, y: null, s: 'b' }])));
    expect(blank.series.find((s) => s.series.key === 'b')?.points.some((p) => Number.isFinite(p.y)) ?? false).toBe(false);
    const two = layoutLine(model(lineSpec([{ x: 0, y: 1, s: 'a' }, { x: 1, y: 2, s: 'a' }, { x: 0, y: 3, s: 'b' }, { x: 1, y: 1, s: 'b' }])));
    const entering = (planGeometryMorph(blank, two)!.at(0.25) as LineGeometry).series.find((s) => s.series.key === 'b')!;
    expect(entering.alpha).toBeCloseTo(0.25, 6);
    const leaving = (planGeometryMorph(two, blank)!.at(0.25) as LineGeometry).series.find((s) => s.series.key === 'b')!;
    expect(leaving.alpha).toBeCloseTo(0.75, 6);
  });
});

describe('planGeometryMorph — stacked areas', () => {
  const areaSpec = (data: Datum[]): AreaSpec => ({
    type: 'area',
    data,
    stack: true,
    encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' }, series: { field: 's' } },
  });
  const data = (series: string[]) => series.flatMap((s, i) => [0, 1, 2].map((x) => ({ x, y: 10 + i, s })));

  it('opens an entering band at zero thickness on the band beneath it', () => {
    const from = layoutArea(model(areaSpec(data(['a', 'c']))));
    const to = layoutArea(model(areaSpec(data(['a', 'b', 'c']))));
    const start = planGeometryMorph(from, to)!.at(0) as AreaGeometry;
    const entering = start.bands.find((band) => band.series.key === 'b')!;
    const below = from.bands.find((band) => band.series.key === 'a')!;
    entering.points.forEach((p, i) => {
      expect(p.y0).toBeCloseTo(p.y1, 6);
      expect(p.y1).toBeCloseTo(below.points[i].y1, 6);
    });
  });

  it('declines stacked/overlapping flips', () => {
    const stacked = layoutArea(model(areaSpec(data(['a', 'b']))));
    const overlapping = layoutArea(model({ ...areaSpec(data(['a', 'b'])), stack: false }));
    expect(planGeometryMorph(stacked, overlapping)).toBeNull();
  });
});

describe('planGeometryMorph — scatter', () => {
  const scatterSpec = (data: Datum[]): ScatterSpec => ({
    type: 'scatter',
    data,
    encoding: { x: { field: 'x' }, y: { field: 'y' } },
  });

  it('pairs the same datum across frames and glides it', () => {
    const shared = { x: 1, y: 1, id: 'p' };
    const from = layoutScatter(model(scatterSpec([shared, { x: 9, y: 9, id: 'q' }])));
    const to = layoutScatter(model(scatterSpec([shared])));
    const start = planGeometryMorph(from, to)!.at(0) as ScatterGeometry;
    const exit = start.points.find((p) => p.row?.id === 'q')!;
    expect(exit.r).toBeGreaterThan(0);
    const end = planGeometryMorph(from, to)!.at(0.999) as ScatterGeometry;
    expect(end.points.find((p) => p.row?.id === 'q')!.r).toBeLessThan(0.05);
  });

  it('pairs fresh row objects by their non-positional columns', () => {
    const from = layoutScatter(model(scatterSpec([{ x: 1, y: 1, id: 'p' }, { x: 2, y: 2, id: 'q' }])));
    const to = layoutScatter(model(scatterSpec([{ x: 2, y: 8, id: 'q' }, { x: 1, y: 7, id: 'p' }])));
    const start = planGeometryMorph(from, to)!.at(0) as ScatterGeometry;
    // Two persisting points, no enter/exit pops: every point keeps its radius.
    expect(start.points).toHaveLength(2);
    const q = start.points.find((p) => p.row?.id === 'q')!;
    const fromQ = from.points.find((p) => p.row?.id === 'q')!;
    expect(q.x).toBeCloseTo(fromQ.x, 6);
    expect(q.y).toBeCloseTo(fromQ.y, 6);
  });
});

describe('planGeometryMorph — mixed kinds', () => {
  it('declines morphs between different mark kinds', () => {
    const bar = bars(rows({ A: [1, 2, 3] }));
    const line = layoutLine(model(lineSpec([{ x: 0, y: 1, s: 'a' }])));
    expect(planGeometryMorph(bar, line)).toBeNull();
  });
});

describe('planGeometryMorph — boxes', () => {
  const boxes = (data: Datum[]): BoxGeometry =>
    layoutBoxes(model({ type: 'box', data, encoding: { x: { field: 'g' }, y: { field: 'v' } } } as BoxSpec))!;
  const sample = (g: string, values: number[]): Datum[] => values.map((v) => ({ g, v }));
  const from = boxes([...sample('A', [10, 12, 14, 16, 18]), ...sample('B', [20, 22, 24, 26, 60])]);
  const to = boxes([...sample('A', [30, 32, 34, 36, 38]), ...sample('C', [5, 6, 7, 8, 9])]);

  it('glides shared boxes between their quartiles and ends on the incoming geometry', () => {
    const morph = planGeometryMorph(from, to)!;
    const a0 = from.marks.find((mark) => mark.key === 'A')!;
    const a1 = to.marks.find((mark) => mark.key === 'A')!;
    const mid = (morph.at(0.5) as BoxGeometry).marks.find((mark) => mark.key === 'A')!;
    expect(mid.yMed).toBeCloseTo((a0.yMed + a1.yMed) / 2, 6);
    expect(mid.yQ1).toBeCloseTo((a0.yQ1 + a1.yQ1) / 2, 6);
    expect(morph.at(1)).toBe(to);
  });

  it('unfolds entering boxes from their median and folds leaving ones flat', () => {
    const morph = planGeometryMorph(from, to)!;
    const start = (morph.at(0) as BoxGeometry).marks;
    const entering = start.find((mark) => mark.key === 'C')!;
    expect(entering.alpha).toBe(0);
    expect(entering.yQ1).toBe(entering.yMed);
    expect(entering.yHi).toBe(entering.yMed);
    const leaving = (morph.at(0.999) as BoxGeometry).marks.find((mark) => mark.key === 'B')!;
    expect(leaving.alpha).toBeLessThan(0.01);
    expect(Math.abs(leaving.yHi - leaving.yLo)).toBeLessThan(0.5);
  });

  it('slides outliers out of the nearer whisker', () => {
    const b = from.marks.find((mark) => mark.key === 'B')!;
    expect(b.outliers).toHaveLength(1);
    const calm = boxes([...sample('A', [10, 12, 14, 16, 18]), ...sample('B', [20, 22, 24, 26, 28])]);
    const start = (planGeometryMorph(calm, from)!.at(0) as BoxGeometry).marks.find((mark) => mark.key === 'B')!;
    expect(start.outliers[0]).toBe(start.yHi);
  });
});

describe('planGeometryMorph — violins', () => {
  const violins = (data: Datum[]): ViolinGeometry =>
    layoutViolins(model({ type: 'violin', data, encoding: { x: { field: 'g' }, y: { field: 'v' } } } as ViolinSpec))!;
  const spread = (g: string, from: number, to: number): Datum[] =>
    Array.from({ length: 40 }, (_, i) => ({ g, v: from + ((to - from) * i) / 39 }));

  it('reshapes shared violins though their spans differ, unfolding new ones from the spine', () => {
    const from = violins([...spread('A', 10, 20), ...spread('B', 30, 40)]);
    const to = violins([...spread('A', 10, 60), ...spread('C', 5, 15)]);
    const morph = planGeometryMorph(from, to)!;
    const mark = (t: number, key: string) => (morph.at(t) as ViolinGeometry).marks.find((m) => m.key === key)!;
    const [a0] = from.marks;
    const [a1] = to.marks;
    expect(a0.profile.length).not.toBe(a1.profile.length);
    expect(mark(0.5, 'A').top).toBeCloseTo((a0.top + a1.top) / 2, 6);
    expect(mark(0, 'A').profile[0]).toBeCloseTo(a0.profile[0], 6);
    expect(mark(0, 'C').alpha).toBe(0);
    expect(Math.max(...mark(0, 'C').profile)).toBe(0);
    expect(Math.max(...mark(0.999, 'B').profile)).toBeLessThan(0.5);
    expect(morph.at(1)).toBe(to);
  });
});
