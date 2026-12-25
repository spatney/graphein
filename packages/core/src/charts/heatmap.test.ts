// @vitest-environment jsdom
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { ChartSpec, HeatmapSpec } from '../spec/types';
import type { Surface } from '../render/surface';
import { renderToContext } from '../runtime/headless';
import { resolveTheme } from '../theme';
import { contrastRatio, parseColor } from '../color';
import { boxesOverlap, LabelLedger, type LabelRecord } from '../render/labelLedger';
import type { CellMark } from './cells';
import { drawHeatmap, heatmapColorDomain } from './heatmap';
import { morphFrameOf } from './morphFrame';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const rows = [
  { x: 'A', y: 'B', v: Infinity },
  { x: 'A', y: 'C', v: 1 },
  { x: 'B', y: 'B', v: Number.NaN },
  { x: 'B', y: 'C', v: 5 },
];

const heatmapSpec = (over: Partial<HeatmapSpec> = {}): HeatmapSpec => ({
  type: 'heatmap',
  data: rows,
  encoding: {
    x: { field: 'x' },
    y: { field: 'y' },
    color: { field: 'v', title: 'Value' },
  },
  ...over,
});

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number } {
  const stub = createCanvasStub({ width: 640, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length
  };
}

function makeSurface(ctx: CanvasRenderingContext2D): Surface {
  return {
    marks: { ctx },
    overlay: document.createElement('div'),
    width: 640,
    height: 400,
  } as unknown as Surface;
}

function renderReport(spec: HeatmapSpec, width = 240, height = 160) {
  const { ctx } = fakeContext();
  return renderToContext({ marks: ctx, width, height }, spec);
}

describe('validateSpec — heatmap', () => {
  it('accepts a basic heatmap', () => {
    expect(validateSpec(heatmapSpec()).errors).toEqual([]);
  });

  it('requires the x, y, and color channels', () => {
    const paths = validateSpec({ ...heatmapSpec(), encoding: {} } as unknown as ChartSpec).errors.map((e) => e.path);
    expect(paths).toContain('encoding.x');
    expect(paths).toContain('encoding.y');
    expect(paths).toContain('encoding.color');
  });
});

describe('heatmapColorDomain', () => {
  it('excludes non-finite color values from the domain', () => {
    expect(heatmapColorDomain(rows, 'v')).toEqual([1, 5]);
  });

  it('returns null when no finite color values exist', () => {
    expect(heatmapColorDomain([{ x: 'A', y: 'B', v: Infinity }, { x: 'B', y: 'C', v: Number.NaN }], 'v')).toBeNull();
  });
});

describe('drawHeatmap — smoke', () => {
  it('renders finite cells without throwing and skips non-finite cells for hover', () => {
    const { ctx, calls } = fakeContext();
    const surface = makeSurface(ctx);
    const spec = heatmapSpec();

    const model = drawHeatmap(surface, spec, resolveTheme('light'), { width: 640, height: 400 });

    expect(calls()).toBeGreaterThan(0);
    expect(surface.overlay.textContent ?? '').toContain('15');
    expect(model).toBeTruthy();
    const finiteHit = model!.hitTest(model!.region.x + model!.region.width * 0.25, model!.region.y + model!.region.height * 0.75);
    expect(finiteHit?.content.rows[0]).toMatchObject({ label: 'Value', value: '1' });
    const missingHit = model!.hitTest(model!.region.x + model!.region.width * 0.25, model!.region.y + model!.region.height * 0.25);
    expect(missingHit).toBeNull();
  });

  it('publishes raw Date category values from picks', () => {
    const { ctx } = fakeContext();
    const surface = makeSurface(ctx);
    const rawDate = new Date(2024, 0, 1);
    const model = drawHeatmap(
      surface,
      heatmapSpec({ data: [{ x: rawDate, y: 'A', v: 2 }] }),
      resolveTheme('light'),
      { width: 640, height: 400 },
    )!;
    const pick = model.pick?.(model.region.x + model.region.width / 2, model.region.y + model.region.height / 2);
    expect(pick).toEqual({ kind: 'point', fields: ['x', 'y'], tuples: [[rawDate, 'A']] });
  });

  it('omits unreadable row and column labels in dense heatmaps', () => {
    const crowded = Array.from({ length: 44 }, (_, i) => ({
      x: `Enterprise Customer Success Operations — Western Region Division ${i}`,
      y: `売上高の推移（東日本エリア）📈${i}`,
      v: i + 1,
    }));
    const report = renderReport(heatmapSpec({ data: crowded, title: 'crowded heatmap' }));
    const codes = report.diagnostics.filter((d) => d.severity === 'warning').map((d) => d.code);
    expect(codes).not.toContain('label-collision');
    expect(codes).not.toContain('text-occluded');
    expect(codes).not.toContain('text-clipped');
  });
});

/** Draw on a recording surface and return the laid-out cells, the labels, and the interaction model. */
function draw(spec: HeatmapSpec, width = 640, height = 400) {
  const { ctx } = createCanvasStub({ width, height, measure: (text) => String(text).length * 6 });
  const labels = new LabelLedger();
  const surface = { ...makeSurface(ctx), labels, width, height } as unknown as Surface;
  const model = drawHeatmap(surface, spec, resolveTheme('light'), { width, height })!;
  const axis = (name: 'x' | 'y') => labels.byRole('axis-label').filter((label) => label.axis === name);
  return { model, labels, axis, cells: morphFrameOf<CellMark[]>(surface, 'heatmap')! };
}

const table = (xs: unknown[], ys: unknown[]) => ys.flatMap((y, j) => xs.map((x, i) => ({ x, y, v: i + j })));
const names = (labels: LabelRecord[]) => labels.map((label) => label.fullText);

describe('drawHeatmap — category order', () => {
  it('runs numbers and dates in ascending order and keeps names as they come', () => {
    const { axis } = draw(heatmapSpec({ data: table([13, 9, 22], ['Wed', 'Mon']) }));
    expect(names(axis('x'))).toEqual(['9', '13', '22']);
    expect(names(axis('y'))).toEqual(['Wed', 'Mon']);
    const dates = draw(heatmapSpec({ data: table(['2024-03-01', '2024-01-01', '2024-02-01'], ['a']) }));
    const columns = [...dates.cells].sort((a, b) => a.rect.x - b.rect.x).map((cell) => cell.key.slice(0, 10));
    expect(columns).toEqual(['2024-01-01', '2024-02-01', '2024-03-01']);
  });

  it('takes the order, gaps included, from scale.domain and drops what it leaves out', () => {
    const spec = heatmapSpec({
      data: table(['A', 'B'], ['Wed', 'Mon', 'Sun']),
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { domain: ['Mon', 'Tue', 'Wed'] } }, color: { field: 'v' } },
    });
    expect(validateSpec(spec).errors).toEqual([]);
    const { axis, cells } = draw(spec);
    expect(names(axis('y'))).toEqual(['Mon', 'Tue', 'Wed']);
    expect(cells.map((cell) => cell.key.split('\u0000')[1])).not.toContain('Sun');
  });

  it('reads two numbers as the bounds of a numeric axis', () => {
    const { axis } = draw(heatmapSpec({
      data: table([5, 6, 7, 8, 9], ['a']),
      encoding: { x: { field: 'x', scale: { domain: [6, 8] } }, y: { field: 'y' }, color: { field: 'v' } },
    }));
    expect(names(axis('x'))).toEqual(['6', '7', '8']);
  });
});

describe('drawHeatmap — chrome options', () => {
  const data = table(['A', 'B', 'C'], ['a', 'b']);

  it('gives the room of a hidden legend and hidden axes back to the cells', () => {
    const full = draw(heatmapSpec({ data }));
    const noLegend = draw(heatmapSpec({ data, legend: false }));
    expect(noLegend.labels.byRole('legend')).toEqual([]);
    expect(noLegend.model.region.height).toBeGreaterThan(full.model.region.height + 30);
    const bare = draw(heatmapSpec({ data, legend: false, axes: { x: { show: false }, y: { labels: false } } }));
    expect([bare.axis('x'), bare.axis('y')]).toEqual([[], []]);
    expect(bare.model.region).toEqual({ x: 0, y: 0, width: 640, height: 400 });
  });

  it('draws axis titles clear of the labels, legend and cells', () => {
    const { labels, model } = draw(heatmapSpec({ data, axes: { x: { title: 'Channel' }, y: { title: 'Region' } }, legend: { title: 'Orders' } }));
    const titles = labels.byRole('axis-title');
    expect(titles.map((title) => title.text)).toEqual(['Channel', 'Region']);
    expect(labels.byRole('legend').map((label) => label.text)).toContain('Orders');
    const { region } = model;
    const others = [...labels.byRole('axis-label'), ...labels.byRole('legend')];
    for (const { box } of titles) {
      expect(box.x + box.width <= region.x || box.y >= region.y + region.height).toBe(true);
      expect(others.some((other) => boxesOverlap(other.box, box))).toBe(false);
    }
  });

  it('rotates column names that do not fit rather than dropping them', () => {
    const teams = Array.from({ length: 12 }, (_, i) => `Customer team ${i + 1}`);
    const { axis } = draw(heatmapSpec({ data: table(teams, ['a', 'b']) }));
    expect(names(axis('x'))).toEqual(teams);
    expect(axis('x').every((label) => label.angle === -45)).toBe(true);
    // Names too long for the height as well keep their column, shortened.
    const long = [1, 2].map((i) => `Enterprise customer success operations, western region ${i}`);
    const { axis: wide } = draw(heatmapSpec({ data: table(long, ['a', 'b']) }));
    expect(wide('x').map((label) => [label.fullText, label.angle, label.truncated])).toEqual(long.map((name) => [name, 0, true]));
    // Hours are evenly spaced, so a readable few of them stay flat.
    const hours = draw(heatmapSpec({ data: table(Array.from({ length: 48 }, (_, i) => 1000 + i), ['a']) }));
    expect(hours.axis('x').every((label) => label.angle === 0)).toBe(true);
    expect(hours.axis('x').length).toBeLessThan(48);
  });
});

describe('drawHeatmap — cell values', () => {
  it('prints each value inside its cell in an ink that contrasts with it', () => {
    const { cells, labels } = draw(heatmapSpec({ data: table(['A', 'B', 'C'], ['a', 'b', 'c']), labels: { format: '.1f' } }));
    const values = labels.byRole('data-label');
    expect(values.map((label) => label.text)).toEqual(['0.0', '1.0', '2.0', '1.0', '2.0', '3.0', '2.0', '3.0', '4.0']);
    expect(new Set(values.map((label) => label.color)).size).toBe(2);
    values.forEach((label, i) => {
      const { rect } = cells[i];
      expect(label.box.x).toBeGreaterThanOrEqual(rect.x);
      expect(label.box.x + label.box.width).toBeLessThanOrEqual(rect.x + rect.width);
      expect(contrastRatio(parseColor(label.color!)!, parseColor(label.background!)!)).toBeGreaterThanOrEqual(4.5);
    });
  });

  it('leaves out values that do not fit and says so', () => {
    const { labels } = draw(heatmapSpec({ data: table(Array.from({ length: 60 }, (_, i) => i), ['a', 'b']), labels: { format: ',.4f' } }));
    expect(labels.byRole('data-label')).toEqual([]);
    expect(labels.suppressed.find((entry) => entry.path === '/labels')?.count).toBe(120);
  });
});
