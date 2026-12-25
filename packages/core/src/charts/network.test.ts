// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NetworkSpec } from '../spec/types';
import { validateSpec } from '../spec/validate';
import type { InteractionModel } from '../interaction/types';
import { EvidenceLedger } from '../render/evidence';
import { boxesOverlap, LabelLedger } from '../render/labelLedger';
import type { Surface } from '../render/surface';
import { resolveTheme } from '../theme';
import type { Datum } from '../types';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { morphFrameOf } from './morphFrame';
import { drawNetwork } from './network';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

const tokens = resolveTheme('light');
const size = { width: 640, height: 400 };

const calls: Datum[] = [
  { from: 'Web', to: 'Gateway', n: 90, layer: 'Client' },
  { from: 'Gateway', to: 'Orders', n: 80, layer: 'API' },
  { from: 'Orders', to: 'Gateway', n: 10, layer: 'API' },
  { from: 'Gateway', to: 'Users', n: 50, layer: 'API' },
  { from: 'Users', to: 'Store', n: 40, layer: 'API' },
  { from: 'Store', to: 'Store', n: 4, layer: 'Data' },
  { from: 'Spare', layer: 'Data' },
];

const spec = (over: Partial<NetworkSpec> = {}, data = calls): NetworkSpec => ({
  type: 'network',
  data,
  encoding: { source: { field: 'from' }, target: { field: 'to' }, value: { field: 'n', title: 'Calls' }, group: { field: 'layer', title: 'Layer' } },
  ...over,
});

interface Mark { key: string; x: number; y: number; r: number; emph: number }
interface LinkMark { key: string; x0: number; y0: number; cx: number; cy: number; x1: number; y1: number; emph: number }
interface Drawn {
  surface: Surface;
  stub: CanvasStub;
  interaction: InteractionModel;
  nodes: Map<string, Mark>;
  links: LinkMark[];
}

function draw(network: NetworkSpec, context?: RenderContext): Drawn {
  const stub = createCanvasStub({ ...size, measure: (text) => String(text).length * 6 });
  const evidence = new EvidenceLedger();
  evidence.reset(size, network.data?.length ?? 0, tokens.color.background);
  const surface = {
    marks: { ctx: stub.ctx }, interaction: { ctx: stub.ctx }, overlay: document.createElement('div'), ...size, dpr: 1, labels: new LabelLedger(), evidence,
  } as unknown as Surface;
  const interaction = drawNetwork(surface, network, tokens, size, context)!;
  const frame = morphFrameOf<{ nodes: Mark[]; links: LinkMark[] }>(surface, 'network')!;
  return { surface, stub, interaction, nodes: new Map(frame.nodes.map((node) => [node.key, node])), links: frame.links };
}

const hoverNode = ({ interaction, nodes }: Drawn, key: string) => interaction.hitTest(nodes.get(key)!.x, nodes.get(key)!.y)!;
const middleOf = ({ x0, y0, cx, cy, x1, y1 }: LinkMark): [number, number] => [(x0 + 2 * cx + x1) / 4, (y0 + 2 * cy + y1) / 4];

describe('validateSpec — network', () => {
  it('needs only source and target, and names misspelled options', () => {
    const { source, target } = spec().encoding;
    expect(validateSpec(spec({ encoding: { source, target } })).errors).toEqual([]);
    expect(validateSpec({ ...spec(), encoding: { source } } as unknown as NetworkSpec).errors.map((e) => e.path)).toContain('encoding.target');
    const wrong = validateSpec(spec({ layout: 'circlar' as never, nodeSize: 'degrees' as never, directed: 'yes' as never }));
    expect(wrong.errors.map((e) => e.path)).toEqual(['layout', 'nodeSize', 'directed']);
    expect(wrong.errors[0].fix).toEqual([{ op: 'replace', path: '/layout', value: 'circular' }]);
    expect(validateSpec(spec({ nodeSize: 'value', encoding: { source, target } })).warnings.map((w) => w.path)).toContain('nodeSize');
  });
});

describe('drawNetwork', () => {
  it('draws a mark per node and link, with every usable row accounted for', () => {
    const { surface } = draw(spec({}, [...calls, { from: 'Web', to: 'Users', n: 0 }]));
    const { marks, data, geometry } = surface.evidence.snapshot();
    expect(marks.byKind).toEqual({ node: { drawn: 6, visible: 6 }, link: { drawn: 5, visible: 5 } });
    expect(data).toMatchObject({ inputRows: 8, representedRows: 7, omittedRows: 1 });
    expect(geometry.nonFinite).toBe(0);
    expect(surface.overlay.textContent).toMatch(/ClientAPIData.*Gateway/);
  });

  it('points directed links at their targets, on separate curves for each direction', () => {
    const plain = draw(spec());
    expect(plain.stub.methodCalls('closePath')).toBe(0);
    const { stub, links, nodes } = draw(spec({ directed: true }));
    expect(stub.methodCalls('closePath')).toBe(5);
    const [there, back] = links.filter((link) => link.key.includes('Orders'));
    expect(Math.hypot(there.cx - back.cx, there.cy - back.cy)).toBeGreaterThan(5);
    const orders = nodes.get('Orders')!;
    expect(Math.hypot(there.x1 - orders.x, there.y1 - orders.y)).toBeCloseTo(orders.r + 1.5);
  });

  it('names the largest nodes first and never lets names touch', () => {
    const crowd = Array.from({ length: 90 }, (_, i) => ({ from: `Member ${i}`, to: `Member ${Math.floor(i / 6)}`, n: 1 }));
    for (const layout of ['force', 'circular'] as const) {
      const { surface, nodes } = draw(spec({ layout }, crowd));
      const named = surface.labels.records.filter((record) => record.role === 'data-label');
      const hidden = surface.labels.suppressed.reduce((sum, record) => sum + record.count, 0);
      expect(named.length).toBeGreaterThan(5);
      expect(named.length + hidden).toBe(nodes.size);
      named.forEach((a, i) => {
        expect(named.slice(i + 1).filter((b) => boxesOverlap(a.box, b.box))).toEqual([]);
        expect(a.box.x).toBeGreaterThanOrEqual(0);
        expect(a.box.x + a.box.width).toBeLessThanOrEqual(size.width);
      });
    }
    const labels = draw(spec({ labels: false })).surface.labels;
    expect(labels.records.filter((record) => record.role === 'data-label')).toEqual([]);
    expect(labels.suppressed).toEqual([]);
  });

  it('names nodes on the sides their links leave free', () => {
    const { surface, links } = draw(spec({}, [{ from: 'Warehouse', to: 'Regional hub', n: 1 }, { from: 'Regional hub', to: 'Storefront', n: 1 }]));
    const boxes = surface.labels.records.filter((record) => record.role === 'data-label').map((record) => record.box);
    expect(boxes).toHaveLength(3);
    for (const { x0, y0, x1, y1 } of links) {
      for (let t = 0; t <= 1; t += 0.02) {
        const x = x0 + (x1 - x0) * t;
        const y = y0 + (y1 - y0) * t;
        expect(boxes.filter((box) => x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height)).toEqual([]);
      }
    }
  });

  it('lights highlighted links and the nodes they touch', () => {
    const emphasis = { match: (row: Datum) => row.to === 'Users' || row.from === 'Spare', dim: 0.2 };
    const { nodes, links } = draw(spec(), { emphasis });
    expect([...nodes.values()].filter((node) => node.emph === 1).map((node) => node.key)).toEqual(['Gateway', 'Users', 'Spare']);
    expect(links.filter((link) => link.emph === 1).map((link) => link.key)).toEqual(['Gateway\u0000Users']);
  });

  it('says so when no row makes a node', () => {
    const { surface } = draw(spec({}, [{ from: '', to: null, n: 1 }]));
    expect(surface.overlay.textContent).toContain('No data');
    expect(surface.evidence.snapshot().marks.drawn).toBe(0);
  });
});

describe('drawNetwork — interaction', () => {
  it('describes the node under the pointer and picks all of its links', () => {
    const drawn = draw(spec({ directed: true }));
    const hover = hoverNode(drawn, 'Gateway');
    expect(hover.content.title).toBe('Gateway');
    expect(hover.content.rows.map((row) => `${row.label}: ${row.value}`)).toEqual([
      'Layer: API', 'Links: 4 (2 in, 2 out)', 'Calls: 230', 'Linked to: Web, Orders, Users',
    ]);
    const { x, y } = drawn.nodes.get('Gateway')!;
    expect(drawn.interaction.pick!(x, y)).toEqual({
      kind: 'point', fields: ['from', 'to'], tuples: [['Web', 'Gateway'], ['Gateway', 'Orders'], ['Orders', 'Gateway'], ['Gateway', 'Users']],
    });
    const spare = drawn.nodes.get('Spare')!;
    expect(drawn.interaction.pick!(spare.x, spare.y)).toEqual({ kind: 'point', fields: ['from', 'to'], tuples: [['Spare', undefined]] });
    expect(drawn.interaction.hitTest(2, 2)).toBeNull();
  });

  it('describes the link under the pointer, merged rows and all', () => {
    const drawn = draw(spec());
    const link = drawn.links.find(({ key }) => key === 'Gateway\u0000Orders')!;
    const [x, y] = middleOf(link);
    expect(drawn.interaction.hitTest(x, y)!.content).toEqual({
      title: 'Gateway – Orders', rows: [{ label: 'Calls', value: '90' }, { label: 'Rows', value: '2', muted: true }],
    });
    expect(drawn.interaction.pick!(x, y)).toEqual({ kind: 'point', fields: ['from', 'to'], tuples: [['Gateway', 'Orders'], ['Orders', 'Gateway']] });
  });

  it('keeps only the neighbourhood of a hovered node at full strength, and cross-fades to the next', () => {
    const drawn = draw(spec());
    const web = hoverNode(drawn, 'Web');
    const circles = (paint: (ctx: CanvasRenderingContext2D) => void): Set<string> => {
      const stub = createCanvasStub();
      paint(stub.ctx);
      const at = stub.calls.filter((call) => call.name === 'arc').map((call) => call.args.slice(0, 2).join());
      return new Set([...drawn.nodes.values()].filter((node) => at.includes(`${node.x},${node.y}`)).map((node) => node.key));
    };
    expect(circles((ctx) => web.draw!(ctx))).toEqual(new Set(['Web', 'Gateway']));
    const store = hoverNode(drawn, 'Store');
    expect(circles((ctx) => store.paint!(ctx, { focus: 1, glide: 0.5, from: web }))).toEqual(new Set(['Web', 'Gateway', 'Users', 'Store']));
    expect(circles((ctx) => store.paint!(ctx, { focus: 1, glide: 1, from: web }))).toEqual(new Set(['Users', 'Store']));
  });
});
