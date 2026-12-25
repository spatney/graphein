// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { ChartSpec, TreemapSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import type { RenderContext } from './index';
import { renderToContext } from '../runtime/headless';
import { EvidenceLedger } from '../render/evidence';
import { LabelLedger } from '../render/labelLedger';
import { composite, contrastRatio, parseColor } from '../color';
import { drawTreemap, layoutTreemap } from './treemap';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const data = [
  { group: 'Product', category: 'Platform', value: 60, score: 92 },
  { group: 'Product', category: 'Integrations', value: 25, score: 78 },
  { group: 'Services', category: 'Support', value: 15, score: 65 },
];

const treemapSpec = (over: Partial<TreemapSpec> = {}): TreemapSpec => ({
  type: 'treemap',
  data,
  encoding: {
    category: { field: 'category' },
    value: { field: 'value', format: ',.0f' },
    group: { field: 'group' },
  },
  ...over,
});

const errPaths = (spec: ChartSpec) => validateSpec(spec).errors.map((e) => e.path);

// --- Validation -----------------------------------------------------------

describe('validateSpec — treemap', () => {
  it('accepts a basic treemap', () => {
    expect(validateSpec(treemapSpec()).errors).toEqual([]);
  });

  it('requires encoding.value', () => {
    const spec = { ...treemapSpec(), encoding: { category: { field: 'category' } } } as unknown as ChartSpec;
    expect(errPaths(spec)).toContain('encoding.value');
  });

  it('requires encoding.category', () => {
    const spec = { ...treemapSpec(), encoding: { value: { field: 'value' } } } as unknown as ChartSpec;
    expect(errPaths(spec)).toContain('encoding.category');
  });
});

// --- Model geometry -------------------------------------------------------

describe('layoutTreemap', () => {
  it('keeps tiles inside the content rect with areas proportional to values', () => {
    const rect = { x: 16, y: 14, width: 568, height: 372 };
    const items = [
      { key: 'A', value: 60 },
      { key: 'B', value: 25 },
      { key: 'C', value: 15 },
    ];
    const nodes = layoutTreemap(items, rect);
    const contentArea = rect.width * rect.height;
    const area = (r: typeof rect) => r.width * r.height;

    expect(nodes).toHaveLength(3);
    for (const node of nodes) {
      expect(node.rect.x).toBeGreaterThanOrEqual(rect.x - 1e-6);
      expect(node.rect.y).toBeGreaterThanOrEqual(rect.y - 1e-6);
      expect(node.rect.x + node.rect.width).toBeLessThanOrEqual(rect.x + rect.width + 1e-6);
      expect(node.rect.y + node.rect.height).toBeLessThanOrEqual(rect.y + rect.height + 1e-6);
    }

    expect(nodes.reduce((sum, node) => sum + area(node.rect), 0)).toBeCloseTo(contentArea, 5);
    expect(area(nodes[0].rect)).toBeGreaterThan(area(nodes[1].rect));
    expect(area(nodes[1].rect)).toBeGreaterThan(area(nodes[2].rect));
    expect(area(nodes[0].rect) / contentArea).toBeCloseTo(0.6, 5);
  });

  it('squarifies into near-square tiles rather than full-width bands', () => {
    // Regression guard: a swapped row-orientation collapses every row into a
    // full-width band (aspect ratio ~= item count). Squarify must stay compact.
    const rect = { x: 0, y: 0, width: 300, height: 300 };
    const items = Array.from({ length: 9 }, (_, i) => ({ key: String(i), value: 1 }));
    const nodes = layoutTreemap(items, rect);
    const aspect = (r: typeof rect) => Math.max(r.width / r.height, r.height / r.width);
    const worstAspect = Math.max(...nodes.map((n) => aspect(n.rect)));
    expect(nodes).toHaveLength(9);
    expect(worstAspect).toBeLessThan(2.2);
  });
});

// --- End-to-end draw smoke ------------------------------------------------

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number; alphas: () => number[] } {
  const stub = createCanvasStub({ width: 600, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length,
    alphas: stub.alphas
  };
}

describe('drawTreemap — smoke', () => {
  it('renders labels and exposes hover interactions', () => {
    const { ctx, calls } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 600,
      height: 400,
    } as unknown as Surface;

    const model = drawTreemap(surface, treemapSpec({ encoding: { category: { field: 'category' }, value: { field: 'value' } } }), resolveTheme('light'), {
      width: 600,
      height: 400,
    });

    expect(calls()).toBeGreaterThan(0);
    expect(surface.overlay.textContent ?? '').toContain('Platform');
    expect(model).toBeTruthy();
    const hover = model!.hitTest(300, 200);
    expect(hover).not.toBeNull();
    expect(hover!.content.title).toBe('Platform');
  });

  it('dims non-matching tiles when emphasis is active', () => {
    const { ctx, alphas } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 600,
      height: 400,
    } as unknown as Surface;
    const context = {
      emphasis: {
        dim: 0.25,
        match: (row: Record<string, unknown>) => row.category === 'Platform',
      },
    } as RenderContext;

    drawTreemap(surface, treemapSpec({ labels: false }), resolveTheme('light'), { width: 600, height: 400 }, context);

    expect(alphas()).toContain(0.25);
    expect(alphas().filter((a) => a === 1).length).toBeGreaterThan(0);
  });


  it('records a contrasting boundary for pale quantitative tiles', () => {
    const report = renderToContext(
      { marks: fakeContext().ctx, width: 820, height: 460 },
      treemapSpec({
        data: [
          { group: 'Core', category: 'Workflow automation', value: 420, growth: 18 },
          { group: 'Core', category: 'Data sync', value: 310, growth: 11 },
          { group: 'AI', category: 'Assistant seats', value: 360, growth: 34 },
          { group: 'Services', category: 'Enablement', value: 90, growth: 6 },
        ],
        encoding: {
          group: { field: 'group' },
          category: { field: 'category' },
          value: { field: 'value' },
          color: { field: 'growth', type: 'quantitative' },
        },
        scheme: 'teal',
      }),
    );

    expect(report.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain('low-contrast-mark');
  });

  it('marks missing quantitative color values as no data in tooltips', () => {
    const { ctx } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 600,
      height: 400,
    } as unknown as Surface;
    const model = drawTreemap(
      surface,
      treemapSpec({
        data: [
          { category: 'Known', value: 10, score: 5 },
          { category: 'Missing', value: 10, score: null },
        ],
        encoding: {
          category: { field: 'category' },
          value: { field: 'value' },
          color: { field: 'score', type: 'quantitative' },
        },
        labels: false,
      }),
      resolveTheme('light'),
      { width: 600, height: 400 },
    )!;

    let missing;
    for (let x = model.region.x; x <= model.region.x + model.region.width && !missing; x += 10) {
      for (let y = model.region.y; y <= model.region.y + model.region.height; y += 10) {
        const hover = model.hitTest(x, y);
        if (hover?.content.title === 'Missing') {
          missing = hover;
          break;
        }
      }
    }
    expect(missing?.content.rows).toContainEqual(expect.objectContaining({ label: 'score', value: 'No data' }));
  });
});

describe('drawTreemap — totals, colors and labels', () => {
  const encoding = { category: { field: 'category' }, value: { field: 'value' } };
  const tiles = (spec: TreemapSpec) => drawWithLedgers(spec).labels.byRole('data-label').map((label) => label.fullText);

  it('nets refunds against sales instead of dropping negative rows', () => {
    expect(tiles(treemapSpec({
      encoding,
      data: [
        { category: 'Sales', value: 100 },
        { category: 'Sales', value: -60 },
        { category: 'Returned', value: 5 },
        { category: 'Returned', value: -9 },
      ],
    }))).toEqual(['Sales', '40']);
  });

  it('treats a numeric code as a category when its color says so', () => {
    const colors = (type?: 'nominal') => drawWithLedgers(treemapSpec({
      data: [{ category: 'A', value: 3, code: 1 }, { category: 'B', value: 2, code: 2 }, { category: 'C', value: 1, code: 3 }],
      encoding: { ...encoding, color: { field: 'code', type } },
      palette: ['#aa0000', '#00aa00', '#0000aa'],
    })).evidence.colors.samples.map((paint) => paint.color);
    const palette = ['rgb(170, 0, 0)', 'rgb(0, 170, 0)', 'rgb(0, 0, 170)'];
    expect(colors('nominal')).toEqual(palette);
    expect(colors()).not.toContain(palette[0]);
  });

  it('pins the color ramp to scale.domain', () => {
    const colorOf = (domain?: [number, number]) => drawWithLedgers(treemapSpec({
      data: [{ category: 'A', value: 3, score: 0 }, { category: 'B', value: 2, score: 50 }],
      encoding: { ...encoding, color: { field: 'score', scale: domain && { domain } } },
    })).evidence.colors.samples[1].color;
    expect(colorOf([0, 50])).toBe(colorOf());
    expect(colorOf([0, 100])).not.toBe(colorOf());
  });

  it('hides only the values with labels:false', () => {
    const data = [{ category: 'Platform', value: 60 }];
    expect(tiles(treemapSpec({ encoding, data }))).toEqual(['Platform', '60']);
    expect(tiles(treemapSpec({ encoding, data, labels: false }))).toEqual(['Platform']);
  });

  it('colors more leaves than fit on a call stack', () => {
    const data = Array.from({ length: 130_000 }, (_, i) => ({ category: i, value: 1, score: i }));
    const report = renderToContext(
      { marks: fakeContext().ctx, width: 600, height: 400 },
      treemapSpec({ data, encoding: { ...encoding, color: { field: 'score' } } }),
    );
    expect(report.evidence?.data.representedRows).toBe(130_000);
  });
});

interface Box { x0: number; y0: number; x1: number; y1: number }

/** Draw headlessly with real ledgers, collecting each filled path's bounding box. */
function drawWithLedgers(spec: TreemapSpec, theme = 'light', width = 820, height = 460) {
  const fills: Box[] = [];
  let points: Array<[number, number]> = [];
  const stub = createCanvasStub({
    width,
    height,
    measure: (text) => String(text).length * 6,
    onCall(name, args) {
      const n = args as number[];
      if (name === 'beginPath') points = [];
      if (name === 'moveTo' || name === 'lineTo') points.push([n[0], n[1]]);
      if (name === 'quadraticCurveTo') points.push([n[0], n[1]], [n[2], n[3]]);
      if (name === 'fill' && points.length) {
        fills.push({
          x0: Math.min(...points.map((p) => p[0])), y0: Math.min(...points.map((p) => p[1])),
          x1: Math.max(...points.map((p) => p[0])), y1: Math.max(...points.map((p) => p[1])),
        });
      }
    },
  });
  const tokens = resolveTheme(theme);
  const evidence = new EvidenceLedger();
  evidence.reset({ width, height }, spec.data?.length ?? 0, tokens.color.background);
  const labels = new LabelLedger();
  const surface = {
    headless: true, width, height, marks: { ctx: stub.ctx }, labels, evidence, overlay: document.createElement('div'),
  } as unknown as Surface;
  const model = drawTreemap(surface, spec, tokens, { width, height })!;
  return { stub, fills, labels, evidence: evidence.snapshot(), model, tokens };
}

const cloud = treemapSpec({
  data: [
    { group: 'Compute', category: 'API workers', value: 148 },
    { group: 'Compute', category: 'Batch jobs', value: 92 },
    { group: 'Storage', category: 'Warehouse', value: 104 },
    { group: 'Storage', category: 'Object store', value: 64 },
    { group: 'Network', category: 'CDN', value: 58 },
    { group: 'Observability', category: 'Logs', value: 46 },
  ],
});

const revenue = treemapSpec({
  data: [
    { group: 'Core', category: 'Workflow automation', value: 420, growth: 18 },
    { group: 'Core', category: 'Data sync', value: 310, growth: 11 },
    { group: 'Core', category: 'Governance', value: 180, growth: 8 },
    { group: 'AI', category: 'Assistant seats', value: 360, growth: 34 },
    { group: 'Services', category: 'Enablement', value: 90, growth: 6 },
  ],
  encoding: {
    group: { field: 'group' },
    category: { field: 'category' },
    value: { field: 'value' },
    color: { field: 'growth', type: 'quantitative' },
  },
  scheme: 'teal',
});

describe('drawTreemap — modern tiles', () => {
  it('paints rounded tiles separated by gutters, without grey borders', () => {
    const { stub, fills, evidence } = drawWithLedgers(cloud);

    expect(fills).toHaveLength(6);
    expect(stub.methodCalls('strokeRect')).toBe(0);
    expect(stub.methodCalls('stroke')).toBe(0);
    expect(stub.methodCalls('quadraticCurveTo')).toBeGreaterThanOrEqual(6 * 4);
    for (let i = 1; i < fills.length; i += 1) {
      for (let j = 0; j < i; j += 1) {
        const a = fills[i];
        const b = fills[j];
        const separation = Math.max(a.x0 - b.x1, b.x0 - a.x1, a.y0 - b.y1, b.y0 - a.y1);
        expect(separation).toBeGreaterThanOrEqual(2 - 1e-6);
      }
    }
    expect(evidence.colors.samples.some((paint) => paint.boundary)).toBe(false);
    expect(evidence.marks.byKind.tile?.visible).toBe(6);
  });

  it('labels tiles directly in whichever ink contrasts with each tile', () => {
    for (const theme of ['light', 'dark']) {
      for (const spec of [cloud, revenue]) {
        const { labels, fills } = drawWithLedgers(spec, theme);
        // Only the tiles are filled: names and values carry no badges.
        expect(fills).toHaveLength(spec.data!.length);
        const onTiles = labels.byRole('data-label').filter((label) => label.background);
        expect(onTiles.length).toBeGreaterThanOrEqual(spec.data!.length);
        for (const label of onTiles) {
          const bg = parseColor(label.background!)!;
          const ink = parseColor(label.color!)!;
          const ratio = contrastRatio(composite({ ...ink, a: ink.a * (label.opacity ?? 1) }, bg), bg);
          expect(ratio).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('gives only pale quantitative tiles a tone-on-tone hairline', () => {
    const { evidence, tokens } = drawWithLedgers(revenue);
    const bg = parseColor(tokens.color.background)!;
    const tiles = evidence.colors.samples;
    expect(tiles.some((paint) => paint.boundary)).toBe(true);
    expect(tiles.some((paint) => !paint.boundary)).toBe(true);
    for (const paint of tiles) {
      const fillRatio = contrastRatio(parseColor(paint.color)!, bg);
      if (paint.boundary) {
        expect(fillRatio).toBeLessThan(1.6);
        expect(contrastRatio(parseColor(paint.boundary.color)!, bg)).toBeGreaterThanOrEqual(1.5);
      } else {
        expect(fillRatio).toBeGreaterThanOrEqual(1.6);
      }
    }
  });

  it('focuses the hovered tile: a cutout veil around its rounded geometry, then an outline', () => {
    const { model } = drawWithLedgers(cloud);
    const hover = model.hitTest(model.region.x + 40, model.region.y + 60);
    expect(hover?.draw).toBeTypeOf('function');
    const ictx = createCanvasStub();
    hover!.draw!(ictx.ctx);
    // One veil fill (with the tile's rounded rect cut out) plus the two-pass outline.
    expect(ictx.methodCalls('fill')).toBe(1);
    expect(ictx.methodCalls('stroke')).toBe(2);
    expect(ictx.methodCalls('quadraticCurveTo')).toBe(12);
  });

  it('keeps just the outline when hover focus is opted out', () => {
    const { model } = drawWithLedgers({ ...cloud, tooltip: { focus: false } });
    const hover = model.hitTest(model.region.x + 40, model.region.y + 60);
    const ictx = createCanvasStub();
    hover!.draw!(ictx.ctx);
    expect(ictx.methodCalls('fill')).toBe(0);
    expect(ictx.methodCalls('quadraticCurveTo')).toBe(8);
  });
});
