import { describe, expect, it } from 'vitest';
import { buildCartesianInteraction } from '../interaction/cartesian';
import { layoutArea } from '../charts/area';
import { layoutBars } from '../charts/bar';
import { resolveTheme } from '../theme';
import { validateSpec } from '../spec/validate';
import type { ChartSpec } from '../spec/types';
import { buildCartesianModel, type CartesianChartSpec } from './cartesian';
import { renderToSVG } from './export';

const build = (spec: object) => buildCartesianModel(spec as CartesianChartSpec, resolveTheme('light'), { width: 600, height: 400 });
const labels = (ticks: Array<{ label: string }>): string[] => ticks.map(({ label }) => label);

const rows = [
  { q: 'Q1', team: 'A', v: 30 }, { q: 'Q1', team: 'B', v: 90 },
  { q: 'Q2', team: 'A', v: 5 }, { q: 'Q2', team: 'B', v: 5 },
  { q: 'Q3', team: 'A', v: 0 }, { q: 'Q3', team: 'B', v: 0 },
];
const stacked = { data: rows, encoding: { x: { field: 'q' }, y: { field: 'v' }, series: { field: 'team' } } };

describe("stack: 'normalize'", () => {
  it.each(['bar', 'area'] as const)('gives every %s stack the full height', (type) => {
    const model = build({ type, ...stacked, stack: 'normalize' });
    expect(model.y.scale.domain).toEqual([0, 1]);
    expect(labels(model.yTicks)).toEqual(['0%', '20%', '40%', '60%', '80%', '100%']);
    const top = model.y.pixel(1);
    if (type === 'bar') {
      const ends = layoutBars(model)!.marks.filter((mark) => mark.rounded).map((mark) => mark.end);
      expect(ends).toHaveLength(2); // Q3 totals zero, so it has no share to draw.
      ends.forEach((end) => expect(end).toBeCloseTo(top, 6));
    } else {
      const band = layoutArea(model).bands[1].points;
      expect(band[0].y1).toBeCloseTo(top, 6);
      expect(band[1].y1).toBeCloseTo(top, 6);
    }
  });

  it('stacks negative shares below the line', () => {
    const data = [{ q: 'Q1', team: 'A', v: 30 }, { q: 'Q1', team: 'B', v: -10 }];
    const model = build({ type: 'bar', ...stacked, data, stack: 'normalize' });
    const ends = layoutBars(model)!.marks.map((mark) => mark.end);
    expect(ends[0]).toBeCloseTo(model.y.pixel(0.75), 6);
    expect(ends[1]).toBeCloseTo(model.y.pixel(-0.25), 6);
  });

  it('shows the value and its share on hover', () => {
    const model = build({ type: 'bar', ...stacked, stack: 'normalize' });
    model.geometry = layoutBars(model)!;
    const hover = buildCartesianInteraction(model)!.hitTest(model.x.pixel('Q1')!, 200)!;
    expect(hover.content.rows.map((row) => row.value)).toEqual(['30 (25%)', '90 (75%)']);
  });

  it('is not reported as clipped data', () => {
    const { report } = renderToSVG({ type: 'bar', ...stacked, stack: 'normalize' } as ChartSpec);
    expect(report.diagnostics.map((d) => d.code)).not.toContain('marks-clipped');
  });
});

describe('stacked areas whose series miss rows', () => {
  // B has no row at 2, and C starts there.
  const data = [
    { x: 1, s: 'A', v: 2 }, { x: 2, s: 'A', v: 2 }, { x: 3, s: 'A', v: 2 },
    { x: 1, s: 'B', v: 4 }, { x: 3, s: 'B', v: 4 },
    { x: 2, s: 'C', v: 1 }, { x: 3, s: 'C', v: 1 },
  ];
  const spec = { type: 'area', stack: true, data, encoding: { x: { field: 'x' }, y: { field: 'v' }, series: { field: 's' } } };

  it('leaves no gap between the bands', () => {
    const [a, b, c] = layoutArea(build(spec)).bands.map(({ points }) => points);
    expect(b.map(({ x }) => x)).toEqual(a.map(({ x }) => x));
    expect(b.map(({ y0 }) => y0)).toEqual(a.map(({ y1 }) => y1));
    expect(c.map(({ y0 }) => y0)).toEqual(b.map(({ y1 }) => y1));
    // Nothing is added where B has no row.
    expect(b[1].y1).toBe(b[1].y0);
  });

  it('counts and names only the rows there are', () => {
    const { report } = renderToSVG(spec as ChartSpec);
    expect(report.evidence!.data).toMatchObject({ inputRows: 7, representedRows: 7 });
    const model = build(spec);
    model.geometry = layoutArea(model);
    const hover = buildCartesianInteraction(model)!.hitTest(model.x.pixel(2)!, 200)!;
    expect(hover.content.rows.map(({ label }) => label)).toEqual(['A', 'C']);
  });

  it('still breaks a band where its value is missing', () => {
    const model = build({ ...spec, data: [...data, { x: 2, s: 'B', v: null }] });
    const b = layoutArea(model).bands[1].points;
    expect(b.filter(({ y1 }) => Number.isNaN(y1))).toHaveLength(1);
  });
});

describe('ranges (y2)', () => {
  const temps = { data: [{ city: 'Oslo', low: -6, high: 22 }, { city: 'Lima', low: 15, high: 28 }], encoding: { x: { field: 'city' }, y: { field: 'low' }, y2: { field: 'high' } } };

  it('floats bars between both values without forcing zero in', () => {
    const lima = { ...temps, data: temps.data.slice(1) };
    const model = build({ type: 'bar', ...lima });
    expect(model.y.scale.domain[0]).toBeGreaterThan(0);
    const [mark] = layoutBars(model)!.marks;
    expect([mark.base, mark.end]).toEqual([model.y.pixel(15), model.y.pixel(28)]);
  });

  it('fills an area between both values and breaks where one is missing', () => {
    const data = [{ x: 1, a: 1, b: 4 }, { x: 2, a: 2, b: 6 }, { x: 3, a: 3, b: null }, { x: 4, a: 2, b: 5 }];
    const model = build({ type: 'area', data, encoding: { x: { field: 'x' }, y: { field: 'a' }, y2: { field: 'b' } } });
    const { points } = layoutArea(model).bands[0];
    expect(points[1]).toMatchObject({ y0: model.y.pixel(6), y1: model.y.pixel(2) });
    expect(points[2].y1).toBeNaN();
  });

  it('keeps both edges of a long range', () => {
    const data = Array.from({ length: 5000 }, (_, i) => ({ x: i, a: i === 1234 ? -500 : 0, b: i === 3210 ? 900 : 100 }));
    const model = build({ type: 'area', data, encoding: { x: { field: 'x' }, y: { field: 'a' }, y2: { field: 'b' } } });
    const { points } = layoutArea(model).bands[0];
    expect(points.length).toBeLessThan(2500);
    expect(points.some((p) => p.y1 === model.y.pixel(-500))).toBe(true);
    expect(points.some((p) => p.y0 === model.y.pixel(900))).toBe(true);
  });

  it('states the range on hover', () => {
    const model = build({ type: 'bar', ...temps });
    const hover = buildCartesianInteraction(model)!.hitTest(model.x.pixel('Oslo')!, 200)!;
    expect(hover.content.rows[0].value).toBe('-6 \u2013 22');
  });
});

describe('uncertainty (yMin / yMax)', () => {
  const data = [{ x: 1, y: 10, lo: 4, hi: 16 }, { x: 2, y: 12, lo: 9, hi: 31 }];
  const encoding = { x: { field: 'x' }, y: { field: 'y' }, yMin: { field: 'lo' }, yMax: { field: 'hi' } };

  it('makes room for the bounds and states them on hover', () => {
    const model = build({ type: 'line', data, encoding });
    expect(model.y.scale.domain[0]).toBeLessThanOrEqual(4);
    expect(model.y.scale.domain[1]).toBeGreaterThanOrEqual(31);
    const hover = buildCartesianInteraction(model)!.hitTest(model.x.pixel(2)!, 200)!;
    expect(hover.content.rows[0].value).toBe('12 (9 \u2013 31)');
  });

  it('shades a band behind a line and draws whiskers on bars', () => {
    const line = renderToSVG({ type: 'line', data, encoding } as ChartSpec).svg;
    expect(line).toMatch(/<path d="M[^"]+Z" fill="#[0-9a-f]{6}" fill-opacity="0\.18"/);
    const bars = data.map((row) => ({ ...row, x: `Group ${row.x}` }));
    const plain = renderToSVG({ type: 'bar', data: bars, encoding: { x: encoding.x, y: encoding.y } } as ChartSpec).svg;
    const whiskered = renderToSVG({ type: 'bar', data: bars, encoding } as ChartSpec).svg;
    const strokes = (svg: string): number => svg.match(/stroke-width="1\.5"/g)?.length ?? 0;
    expect(strokes(whiskered) - strokes(plain)).toBe(2);
  });
});

describe('bar sort', () => {
  it('orders categories by their total', () => {
    const data = [...rows, { q: 'Q4', team: 'A', v: 500 }];
    const order = (sort: string) => build({ type: 'bar', data, encoding: stacked.encoding, sort }).x.categories;
    expect(order('descending')).toEqual(['Q4', 'Q1', 'Q2', 'Q3']);
    expect(order('ascending')).toEqual(['Q3', 'Q2', 'Q1', 'Q4']);
    expect(order('none')).toEqual(['Q1', 'Q2', 'Q3', 'Q4']);
  });

  it('puts categories without a value last and yields to an explicit order', () => {
    const data = [{ q: 'none', v: null }, { q: 'low', v: 1 }, { q: 'high', v: 9 }];
    const x = { field: 'q' };
    expect(build({ type: 'bar', data, encoding: { x, y: { field: 'v' } }, sort: 'ascending' }).x.categories).toEqual(['low', 'high', 'none']);
    const domain = ['high', 'none', 'low'];
    expect(build({ type: 'bar', data, encoding: { x: { ...x, scale: { domain } }, y: { field: 'v' } }, sort: 'ascending' }).x.categories).toEqual(domain);
  });
});

describe('bars colored by category or group', () => {
  const data = [{ city: 'Oslo', zone: 'cold', v: 3 }, { city: 'Lima', zone: 'warm', v: 5 }, { city: 'Cairo', zone: 'warm', v: 4 }];
  const bars = (field: string, rows: object[] = data) => build({ type: 'bar', data: rows, encoding: { x: { field: 'city' }, y: { field: 'v' }, color: { field } } });

  it.each(['city', 'zone'])('keeps full-width, centered bars when color = %s', (field) => {
    const model = bars(field);
    for (const mark of layoutBars(model)!.marks) {
      expect(mark.catThick).toBe(model.x.bandwidth);
      expect(mark.catStart + mark.catThick / 2).toBeCloseTo(model.x.pixel(mark.category)!, 6);
    }
    // Repeating the axis in a legend says nothing; naming the groups does.
    expect(model.frame.legendItems?.length ?? 0).toBe(field === 'city' ? 0 : 2);
  });

  it('still sets bars side by side once a category holds two groups', () => {
    const model = bars('zone', [...data, { city: 'Oslo', zone: 'warm', v: 2 }]);
    expect(layoutBars(model)!.marks[0].catThick).toBeLessThan(model.x.bandwidth / 2 + 1);
  });
});

describe('reference marks beyond the data', () => {
  const data = [{ m: '2024-01-01', v: 40 }, { m: '2024-03-01', v: 60 }];
  const chart = (annotations: object[], y: object = {}) =>
    build({ type: 'line', data, encoding: { x: { field: 'm', type: 'temporal' }, y: { field: 'v', ...y } }, annotations });
  const top = (annotations: object[], y?: object) => chart(annotations, y).y.scale.domain[1];

  it('gives a target, a future date and a point room on their axes', () => {
    expect(top([{ type: 'line', value: 120 }])).toBeGreaterThanOrEqual(120);
    expect(top([{ type: 'point', x: '2024-02-01', y: 95 }])).toBeGreaterThanOrEqual(95);
    const may = new Date(2024, 4, 1).getTime();
    expect(chart([{ type: 'line', axis: 'x', value: '2024-05-01' }]).x.continuous!.domain[1]).toBeGreaterThanOrEqual(may);
  });

  it('shows where a far-reaching band starts without flattening the data', () => {
    const max = top([{ type: 'zone', from: 80, to: 100_000 }]);
    expect(max).toBeGreaterThan(80);
    expect(max).toBeLessThan(200);
  });

  it('leaves an explicit domain alone', () => {
    expect(top([{ type: 'line', value: 120 }], { scale: { domain: [0, 100] } })).toBe(100);
  });
});

describe('temporal ticks', () => {
  const at = (dates: string[], extra: object = {}) =>
    build({ type: 'line', data: dates.map((d, i) => ({ d, v: i })), encoding: { x: { field: 'd', type: 'temporal' }, y: { field: 'v' } }, ...extra }).xTicks.map((tick) => tick.value);

  it('ticks the dates themselves when there are only a few', () => {
    const dates = ['2024-01-05', '2024-01-19', '2024-03-02'];
    expect(at(dates)).toEqual(dates.map((d) => new Date(`${d}T00:00`).getTime()));
  });

  it('returns to calendar ticks for longer series and forecasts', () => {
    const daily = Array.from({ length: 60 }, (_, i) => new Date(2024, 0, 1 + i).toISOString().slice(0, 10));
    expect(at(daily).length).toBeLessThan(15);
    const monthly = ['2024-01-01', '2024-02-01', '2024-03-01'];
    expect(at(monthly, { trendline: { forecast: 6 } }).length).toBeGreaterThan(3);
  });
});

describe('validateSpec — mark options', () => {
  const check = (extra: object) => validateSpec({ type: 'bar', ...stacked, ...extra } as unknown as ChartSpec);

  it('offers the right spelling', () => {
    const { errors } = check({ stack: 'normalise', sort: 'descendng', labels: { content: 'percnt' } });
    expect(errors.map(({ path, fix }) => [path, fix?.[0]])).toEqual([
      ['stack', { op: 'replace', path: '/stack', value: 'normalize' }],
      ['sort', { op: 'replace', path: '/sort', value: 'descending' }],
      ['labels.content', { op: 'replace', path: '/labels/content', value: 'percent' }],
    ]);
  });

  it('warns about channels a chart cannot draw', () => {
    const paths = (extra: object) => check(extra).warnings.map(({ path }) => path);
    const range = { ...stacked.encoding, y2: { field: 'v' } };
    expect(paths({ type: 'line', encoding: range })).toContain('encoding.y2');
    expect(paths({ encoding: range, stack: true })).toContain('stack');
    expect(paths({ stack: true, encoding: { ...stacked.encoding, yMin: { field: 'v' } } })).toContain('encoding.yMin');
  });
});
