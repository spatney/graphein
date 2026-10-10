// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SankeySpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { transientSurface } from '../render/transient';
import { formatValue } from '../format';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawSankey } from './sankey';
import { lerp, morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

interface Node {
  key: string;
  x0: number;
  y0: number;
  y1: number;
  width: number;
  color: string;
  value: number;
  emph: number;
  alpha: number;
}

interface Link {
  key: string;
  source: { x1: number; color: string };
  target: { x0: number; color: string };
  sy: number;
  ty: number;
  width: number;
  emph: number;
  alpha: number;
}

interface Marks {
  links: Link[];
  nodes: Node[];
}

const tokens = resolveTheme('light');
const size = { width: 640, height: 400 };

const sankey = (rows: Array<[string, string, number]>): SankeySpec => ({
  type: 'sankey',
  data: rows.map(([source, target, value]) => ({ source, target, value })),
  encoding: { source: { field: 'source' }, target: { field: 'target' }, value: { field: 'value' } },
});

const A = sankey([['Visits', 'Signup', 100], ['Signup', 'Trial', 60], ['Trial', 'Paid', 25]]);
const B = sankey([['Visits', 'Signup', 60], ['Signup', 'Trial', 87], ['Trial', 'Paid', 20]]);
const WIDER = sankey([['Visits', 'Signup', 100], ['Signup', 'Trial', 60], ['Trial', 'Paid', 25], ['Signup', 'Churn', 30]]);

function surfaceWith(stub: CanvasStub): Surface {
  return { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), width: size.width, height: size.height } as unknown as Surface;
}

function draw(spec: SankeySpec, context?: RenderContext): { surface: Surface; stub: CanvasStub } {
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const surface = surfaceWith(stub);
  drawSankey(surface, spec, tokens, size, context);
  return { surface, stub };
}

const marks = (surface: Surface): Marks => morphFrameOf<Marks>(surface, 'sankey')!;

/** Draw `to` as an update morph frame at `t` from what a static draw of `from` left on screen. */
function morphFrame(from: SankeySpec, to: SankeySpec, t: number, context: RenderContext = {}) {
  const source = draw(from).surface;
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const owner = surfaceWith(stub);
  drawSankey(transientSurface(owner), to, tokens, size, { ...context, morphProgress: t, morphFrom: marks(source) });
  return { stub, owner, frame: marks(owner), from: marks(source), to: marks(draw(to, context).surface) };
}

const byKey = <T extends { key: string }>(items: readonly T[], key: string): T => items.find((item) => item.key === key)!;
const texts = (surface: Surface): string[] => [...surface.overlay.querySelectorAll('div')].map((el) => el.textContent ?? '');

describe('sankey update morph', () => {
  it('stashes nodes by name and links by endpoints, links in paint order (widest first)', () => {
    const { nodes, links } = marks(draw(A).surface);
    expect(nodes.map((node) => node.key)).toEqual(['Visits', 'Signup', 'Trial', 'Paid']);
    expect(links.map((link) => link.key)).toEqual(['Visits\u0000Signup', 'Signup\u0000Trial', 'Trial\u0000Paid']);
    expect(marks(draw(sankey([])).surface)).toEqual({ links: [], nodes: [] });
  });

  it('carries nodes and flows from the layout on screen to the new one, counting node values', () => {
    const { frame, from, to, owner } = morphFrame(A, B, 0.5);
    for (const node of frame.nodes) {
      const a = byKey(from.nodes, node.key);
      const b = byKey(to.nodes, node.key);
      expect(node.y0).toBeCloseTo(lerp(a.y0, b.y0, 0.5));
      expect(node.y1).toBeCloseTo(lerp(a.y1, b.y1, 0.5));
      expect(node.alpha).toBe(1);
    }
    for (const link of frame.links) {
      const a = byKey(from.links, link.key);
      const b = byKey(to.links, link.key);
      expect(link.width).toBeCloseTo(lerp(a.width, b.width, 0.5));
      expect(link.sy).toBeCloseTo(lerp(a.sy, b.sy, 0.5));
      expect(link.ty).toBeCloseTo(lerp(a.ty, b.ty, 0.5));
      expect(link.source.x1).toBeCloseTo(lerp(a.source.x1, b.source.x1, 0.5));
    }
    const visits = byKey(frame.nodes, 'Visits');
    expect(visits.value).toBe(80);
    expect(texts(owner)).toContain(formatValue(80));
    expect(texts(owner)).toContain(formatValue(94));
  });

  it('paints exactly the static frame at t = 1 and without a morph', () => {
    const from = marks(draw(A).surface);
    const still = draw(B).stub;
    expect(draw(B, { morphProgress: 1, morphFrom: from }).stub.calls).toEqual(still.calls);
    expect(draw(B, { morphFrom: from }).stub.calls).toEqual(still.calls);
    expect(morphFrame(A, B, 0.5).stub.calls).not.toEqual(still.calls);
  });

  it('grows new nodes and flows in from zero thickness and thins removed ones away beneath', () => {
    const grow = morphFrame(A, WIDER, 0.25);
    const churn = byKey(grow.frame.nodes, 'Churn');
    const finalChurn = byKey(grow.to.nodes, 'Churn');
    expect(churn.alpha).toBeCloseTo(0.25);
    expect(churn.y1 - churn.y0).toBeCloseTo((finalChurn.y1 - finalChurn.y0) * 0.25);
    expect((churn.y0 + churn.y1) / 2).toBeCloseTo((finalChurn.y0 + finalChurn.y1) / 2);
    const flow = byKey(grow.frame.links, 'Signup\u0000Churn');
    expect(flow.alpha).toBeCloseTo(0.25);
    expect(flow.width).toBeCloseTo(byKey(grow.to.links, 'Signup\u0000Churn').width * 0.25);
    expect(texts(grow.owner)).not.toContain('Churn');

    const shrink = morphFrame(WIDER, A, 0.25);
    expect(shrink.frame.nodes[0].key).toBe('Churn');
    expect(shrink.frame.nodes[0].alpha).toBeCloseTo(0.75);
    const leaving = byKey(shrink.frame.links, 'Signup\u0000Churn');
    expect(leaving.alpha).toBeCloseTo(0.75);
    expect(leaving.width).toBeCloseTo(byKey(shrink.from.links, 'Signup\u0000Churn').width * 0.75);
    // A leaving node holds its label until half faded; an arriving one gains it from halfway.
    expect(texts(shrink.owner)).toContain('Churn');
    expect(texts(morphFrame(WIDER, A, 0.75).owner)).not.toContain('Churn');
    expect(texts(morphFrame(A, WIDER, 0.75).owner)).toContain('Churn');
  });

  it('stacks flows widest-underneath by the widths on screen', () => {
    // Visits→Signup is the widest flow before the update, Signup→Trial after it.
    const start = morphFrame(A, B, 0).frame.links.map((link) => link.key);
    expect(start).toEqual(marks(draw(A).surface).links.map((link) => link.key));
    const late = morphFrame(A, B, 0.9).frame.links;
    expect(late.map((link) => link.key)).toEqual(marks(draw(B).surface).links.map((link) => link.key));
    expect(late.every((link, i) => i === 0 || late[i - 1].width >= link.width)).toBe(true);
  });

  it('keeps arriving and leaving flows seated on their end nodes as those move', () => {
    const extra = sankey([['Visits', 'Signup', 100], ['Signup', 'Trial', 60], ['Trial', 'Paid', 25], ['Visits', 'Trial', 40]]);
    const grow = morphFrame(A, extra, 0.5);
    const flow = byKey(grow.frame.links, 'Visits\u0000Trial');
    const finalFlow = byKey(grow.to.links, 'Visits\u0000Trial');
    const visits = byKey(grow.frame.nodes, 'Visits');
    const trial = byKey(grow.frame.nodes, 'Trial');
    const finalTrial = byKey(grow.to.nodes, 'Trial');
    // Trial is still growing toward its new size, and the arriving flow rides along with it.
    expect(trial.y1 - trial.y0).toBeLessThan(finalTrial.y1 - finalTrial.y0 - 1);
    expect(flow.ty).not.toBeCloseTo(finalFlow.ty);
    expect((flow.ty - trial.y0) / (trial.y1 - trial.y0)).toBeCloseTo((finalFlow.ty - finalTrial.y0) / (finalTrial.y1 - finalTrial.y0));
    expect(flow.source.x1).toBeCloseTo(visits.x0 + visits.width);
    expect(flow.target.x0).toBeCloseTo(trial.x0);

    const shrink = morphFrame(extra, A, 0.5);
    const leaving = byKey(shrink.frame.links, 'Visits\u0000Trial');
    const target = byKey(shrink.frame.nodes, 'Trial');
    expect(leaving.target.x0).toBeCloseTo(target.x0);
    expect(leaving.ty - leaving.width / 2).toBeGreaterThanOrEqual(target.y0 - 1e-6);
    expect(leaving.ty + leaving.width / 2).toBeLessThanOrEqual(target.y1 + 1e-6);
  });

  it('fades a highlight change instead of snapping it', () => {
    const dim: RenderContext = { emphasis: { match: (row) => row.source === 'Visits', dim: 0.2 } };
    const { frame, stub } = morphFrame(A, A, 0.5, dim);
    expect(byKey(frame.links, 'Visits\u0000Signup').emph).toBe(1);
    expect(byKey(frame.links, 'Trial\u0000Paid').emph).toBeCloseTo(0.6);
    expect(stub.alphas()).toContain(0.6);
  });

  it('thins every flow away when an update leaves no data', () => {
    const { frame, stub } = morphFrame(A, sankey([]), 0.5);
    expect(frame.nodes.map((node) => node.alpha)).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(frame.links.map((link) => link.alpha)).toEqual([0.5, 0.5, 0.5]);
    expect(stub.methodCalls('fill')).toBe(7);
  });

  it('stashes the frame on screen so an interrupted morph continues from it', () => {
    const { frame } = morphFrame(A, B, 0.5);
    const owner = surfaceWith(createCanvasStub());
    drawSankey(transientSurface(owner), A, tokens, size, { morphProgress: 0, morphFrom: frame });
    const widths = (links: readonly Link[]) => Object.fromEntries(links.map((link) => [link.key, link.width]));
    expect(marks(owner).nodes.map((node) => [node.y0, node.y1])).toEqual(frame.nodes.map((node) => [node.y0, node.y1]));
    expect(widths(marks(owner).links)).toEqual(widths(frame.links));
  });
});
