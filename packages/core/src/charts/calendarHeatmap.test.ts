// @vitest-environment jsdom
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { CalendarHeatmapSpec, ChartSpec } from '../spec/types';
import type { Surface } from '../render/surface';
import { resolveTheme } from '../theme';
import { LabelLedger } from '../render/labelLedger';
import { buildCalendarGrid, drawCalendarHeatmap } from './calendarHeatmap';
import type { CellMark } from './cells';
import type { RenderContext } from './index';
import { morphFrameOf } from './morphFrame';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const rows = (count = 90, start = '2024-06-03') => {
  const out: { date: string; value: number }[] = [];
  const d = new Date(`${start}T00:00:00`);
  for (let i = 0; i < count; i++) {
    out.push({
      date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
      value: (i % 10) + 1,
    });
    d.setDate(d.getDate() + 1);
  }
  return out;
};

const calSpec = (over: Partial<CalendarHeatmapSpec> = {}): CalendarHeatmapSpec => ({
  type: 'calendarHeatmap',
  data: rows(),
  encoding: {
    date: { field: 'date', type: 'temporal' },
    color: { field: 'value', type: 'quantitative', title: 'Activity' },
  },
  title: 'Activity',
  ...over,
});

const errPaths = (spec: ChartSpec) => validateSpec(spec).errors.map((e) => e.path);

describe('validateSpec — calendarHeatmap', () => {
  it('accepts a basic calendar heatmap', () => {
    expect(validateSpec(calSpec()).errors).toEqual([]);
  });

  it('requires encoding.date', () => {
    const spec = { ...calSpec(), encoding: { color: { field: 'value' } } } as unknown as ChartSpec;
    expect(errPaths(spec)).toContain('encoding.date');
  });

  it('requires encoding.color', () => {
    const spec = { ...calSpec(), encoding: { date: { field: 'date' } } } as unknown as ChartSpec;
    expect(errPaths(spec)).toContain('encoding.color');
  });
});

describe('buildCalendarGrid', () => {
  it('builds week columns over the containing weeks and maps weekdays', () => {
    const days = new Map([
      ['2024-06-03', 1],
      ['2024-06-04', 2],
      ['2024-06-09', 3],
    ]);
    const grid = buildCalendarGrid(days);

    expect(grid.start.toDateString()).toBe(new Date(2024, 5, 2).toDateString());
    expect(grid.end.toDateString()).toBe(new Date(2024, 5, 15).toDateString());
    expect(grid.weeks).toBe(2);
    expect(grid.byIsoDate.get('2024-06-03')).toMatchObject({ week: 0, weekday: 1, present: true, value: 1 });
    expect(grid.byIsoDate.get('2024-06-09')).toMatchObject({ week: 1, weekday: 0, present: true, value: 3 });
    expect(grid.byIsoDate.get('2024-06-02')).toMatchObject({ week: 0, weekday: 0, present: false });
  });

  it('rejects invalid Date objects and nonfinite values without inventing calendar cells', () => {
    const grid = buildCalendarGrid([
      { isoDate: 'invalid', date: new Date(NaN), value: 1 },
      { isoDate: '2024-01-01', date: new Date(2024, 0, 1), value: Infinity },
    ]);
    expect(grid.weeks).toBe(0);
    expect(grid.cells).toEqual([]);
  });
});

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number; alphas: number[] } {
  const stub = createCanvasStub({ width: 600, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length,
    alphas: stub.alphas()
  };
}

describe('drawCalendarHeatmap — smoke', () => {
  it('renders labels and hit-tests a known day cell', () => {
    const { ctx, calls } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 600,
      height: 400,
    } as unknown as Surface;
    const spec = calSpec();
    const model = drawCalendarHeatmap(surface, spec, resolveTheme('light'), { width: 600, height: 400 });

    expect(calls()).toBeGreaterThan(0);
    expect(surface.overlay.textContent ?? '').toContain('Jun');
    expect(model).toBeTruthy();

    const grid = buildCalendarGrid(new Map(spec.data.map((d) => [d.date, d.value])));
    const target = grid.byIsoDate.get('2024-06-03');
    expect(target).toBeTruthy();
    const gap = 2;
    const cell = (model!.region.height - 6 * gap) / 7;
    const x = model!.region.x + target!.week * (cell + gap) + cell / 2;
    const y = model!.region.y + target!.weekday * (cell + gap) + cell / 2;
    const hover = model!.hitTest(x, y);

    expect(hover?.key).toBe('2024-06-03');
    expect(hover?.content.rows[0]).toMatchObject({ label: 'Activity', value: '1' });
    expect(model!.pick?.(x, y)).toEqual({ kind: 'point', fields: ['date'], tuples: [['2024-06-03']] });
  });

  it('publishes raw Date objects for Date-backed day cells', () => {
    const { ctx } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 600,
      height: 400,
    } as unknown as Surface;
    const rawDate = new Date(2024, 5, 3);
    const spec = calSpec({ data: [{ date: rawDate, value: 1 }] });
    const model = drawCalendarHeatmap(surface, spec, resolveTheme('light'), { width: 600, height: 400 })!;
    const gap = 2;
    const cell = (model.region.height - 6 * gap) / 7;
    const x = model.region.x + cell / 2;
    const y = model.region.y + rawDate.getDay() * (cell + gap) + cell / 2;

    expect(model.pick?.(x, y)).toEqual({ kind: 'point', fields: ['date'], tuples: [[rawDate]] });
  });

  it('dims non-matching day cells under emphasis', () => {
    const { ctx, alphas } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 600,
      height: 400,
    } as unknown as Surface;

    drawCalendarHeatmap(surface, calSpec(), resolveTheme('light'), { width: 600, height: 400 }, {
      emphasis: { match: (row) => row.date === '2024-06-03', dim: 0.3 },
    });

    expect(alphas).toContain(0.3);
    expect(alphas).toContain(1);
  });

  it('scales cells beyond the old fixed cap and fills a large width', () => {
    const { ctx } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 1400,
      height: 600,
    } as unknown as Surface;
    const spec = calSpec({ data: rows(366, '2024-01-01') });
    const model = drawCalendarHeatmap(surface, spec, resolveTheme('light'), { width: 1400, height: 600 });

    expect(model).toBeTruthy();
    const grid = buildCalendarGrid(new Map(spec.data.map((d) => [d.date, d.value])));
    expect(grid.weeks).toBe(53);
    const stepX = (model!.region.width + 2) / grid.weeks;
    const cellW = stepX - 2;
    const cellH = (model!.region.height - 6 * 2) / 7;

    expect(cellW).toBeGreaterThan(16);
    expect(cellH).toBeGreaterThan(16);
    expect(model!.region.width).toBeGreaterThan(1300);
  });
});

/** Draw on a recording surface and return the laid-out days, the labels, and the interaction model. */
function draw(spec: CalendarHeatmapSpec, width = 820, height = 460, context?: RenderContext) {
  const { ctx } = createCanvasStub({ width, height, measure: (text) => String(text).length * 6 });
  const labels = new LabelLedger();
  const surface = { marks: { ctx }, overlay: document.createElement('div'), labels, width, height } as unknown as Surface;
  const model = drawCalendarHeatmap(surface, spec, resolveTheme('light'), { width, height }, context)!;
  const cells = morphFrameOf<CellMark[]>(surface, 'calendarHeatmap')!;
  const day = (isoDate: string) => cells.find((cell) => cell.key === isoDate)!;
  const center = ({ rect }: CellMark) => [rect.x + rect.width / 2, rect.y + rect.height / 2] as const;
  return { model, cells, day, center, texts: labels.byRole('axis-label').map((label) => label.fullText) };
}

describe('drawCalendarHeatmap — several years', () => {
  it('stacks one named block per calendar year', () => {
    const { day, texts } = draw(calSpec({ data: rows(900, '2022-03-01') }));
    expect(texts.filter((text) => /^\d{4}$/.test(text))).toEqual(['2022', '2023', '2024']);
    // A new year starts below the old one, back in the first week column.
    expect(day('2023-01-01').rect.y).toBeGreaterThan(day('2022-12-31').rect.y);
    expect(day('2023-01-01').rect.x).toBe(day('2022-01-01').rect.x);
  });

  it('keeps every day inside the canvas, however long the range', () => {
    for (const [width, height] of [[820, 460], [380, 260], [120, 90]]) {
      for (const years of [1, 2, 5, 12, 40]) {
        const count = Math.round(years * 365.25);
        const { cells } = draw(calSpec({ data: rows(count, '1980-01-01') }), width, height);
        expect(cells.filter((cell) => !cell.empty)).toHaveLength(count);
        const outside = cells.filter(({ rect }) =>
          rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 || rect.x + rect.width > width + 1e-6 || rect.y + rect.height > height + 1e-6);
        expect(outside.map((cell) => cell.key), `${years} years at ${width}×${height}`).toEqual([]);
      }
    }
  });

  it('shows a quiet year but skips the empty centuries around a stray date', () => {
    const quiet = draw(calSpec({ data: [...rows(3, '2020-05-01'), ...rows(3, '2022-05-01')] }));
    expect(quiet.texts).toContain('2021');
    const stray = draw(calSpec({ data: [{ date: '1900-01-01', value: 1 }, ...rows(400, '2023-06-01'), { date: '9999-12-31', value: 1 }] }));
    expect(stray.texts.filter((text) => /^\d{4}$/.test(text))).toEqual(['1900', '2023', '2024', '9999']);
    expect(stray.cells).toHaveLength(365 + 365 + 366 + 365);
  });
});

describe('drawCalendarHeatmap — days with several rows', () => {
  const visits = [
    { date: '2024-06-03T08:15', site: 'north', value: 2 },
    { date: '2024-06-03T17:40', site: 'south', value: 3 },
    { date: '2024-06-03T17:40', site: 'north', value: 5 },
    { date: '2024-06-04T09:00', site: 'north', value: 1 },
  ];

  it('selects every timestamp the clicked day sums up', () => {
    const { model, day, center } = draw(calSpec({ data: visits }));
    const at = center(day('2024-06-03'));
    expect(model.hitTest(...at)!.content.rows[0].value).toBe('10');
    expect(model.pick!(...at)).toEqual({ kind: 'point', fields: ['date'], tuples: [['2024-06-03T08:15'], ['2024-06-03T17:40']] });
  });

  it('keeps a day lit when any of its rows is highlighted', () => {
    const { day } = draw(calSpec({ data: visits }), 820, 460, { emphasis: { dim: 0.2, match: (row) => row.site === 'south' } });
    expect([day('2024-06-03').emph, day('2024-06-04').emph]).toEqual([1, 0.2]);
  });
});
