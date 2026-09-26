// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BarSpec, ScatterSpec } from '../spec/types';
import { parseColor, rgbaToCss } from '../color';
import { createSelectionStore } from '../interaction/store';
import { render, type ChartInstance } from './render';
import { renderToContext } from './headless';
import type { RenderReport } from './report';

const PALETTE = ['#264653', '#2a9d8f', '#e9c46a'];
const DATA = [
  { x: 'one', group: 'A', value: 10 },
  { x: 'one', group: 'B', value: 20 },
];
const color = (index: number) => rgbaToCss(parseColor(PALETTE[index])!);
const paints = (report: RenderReport) => report.evidence?.colors.samples.map((paint) => paint.color);
const spec = (over: Partial<BarSpec> = {}): BarSpec => ({
  type: 'bar', data: DATA, palette: PALETTE, legend: false,
  dimensions: { width: 640, height: 400, autoResize: false },
  encoding: { x: { field: 'x' }, y: { field: 'value' }, series: { field: 'group' } },
  ...over,
});

function context(): CanvasRenderingContext2D {
  const state: Record<string, unknown> = {
    globalAlpha: 1,
    measureText: (text: string) => ({ width: String(text).length * 6 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  return new Proxy(state, {
    get(target, key: string) { return key in target ? target[key] : () => {}; },
    set(target, key: string, value) { target[key] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
}

function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  return host;
}

let previousAnimation: boolean | undefined;
let previousContext: typeof HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
  previousAnimation = globalThis.__GRAPHEIN_DISABLE_ANIM;
  previousContext = HTMLCanvasElement.prototype.getContext;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
  HTMLCanvasElement.prototype.getContext = (() => context()) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});
afterAll(() => {
  globalThis.__GRAPHEIN_DISABLE_ANIM = previousAnimation;
  HTMLCanvasElement.prototype.getContext = previousContext;
});

describe('instance-local categorical color domains', () => {
  it('keeps a filtered group color from the complete unfiltered source', () => {
    const host = mount();
    const chart = render(host, spec({ filter: [{ param: 'chosen' }] }));
    try {
      expect(paints(chart.report())).toEqual([color(0), color(1)]);
      chart.setSelection('chosen', { kind: 'set', field: 'group', values: ['B'] });
      expect(paints(chart.report())).toEqual([color(1)]);
      chart.clearSelection('chosen');
      expect(paints(chart.report())).toEqual([color(0), color(1)]);
    } finally { chart.destroy(); host.remove(); }
  });

  it('preserves prior keys across reordered updates, new categories, and resizing', () => {
    const host = mount();
    const chart = render(host, spec());
    try {
      chart.update(spec({ data: [DATA[1], DATA[0]] }));
      expect(paints(chart.report())).toEqual([color(1), color(0)]);
      chart.update(spec({ data: [DATA[1], { x: 'one', group: 'C', value: 30 }] }));
      expect(paints(chart.report())).toEqual([color(1), color(2)]);
      chart.resize();
      expect(paints(chart.report())).toEqual([color(1), color(2)]);
    } finally { chart.destroy(); host.remove(); }
  });

  it('resets retained keys when the grouping field identity changes', () => {
    const host = mount();
    const chart = render(host, spec());
    try {
      chart.update(spec({
        data: [DATA[1], DATA[0]].map((row) => ({ ...row, other: row.group })),
        encoding: { x: { field: 'x' }, y: { field: 'value' }, series: { field: 'other' } },
      }));
      expect(paints(chart.report())).toEqual([color(0), color(1)]);
    } finally { chart.destroy(); host.remove(); }
  });

  it('does not share retained keys with another instance', () => {
    const firstHost = mount();
    const secondHost = mount();
    const first = render(firstHost, spec());
    let second: ChartInstance | undefined;
    try {
      second = render(secondHost, spec({ data: [DATA[1], DATA[0]] }));
      expect(paints(second.report())).toEqual([color(0), color(1)]);
      expect(paints(first.report())).toEqual([color(0), color(1)]);
    } finally { first.destroy(); second?.destroy(); firstHost.remove(); secondHost.remove(); }
  });

  it('lets an explicit categorical domain override the retained order', () => {
    const host = mount();
    const chart = render(host, spec());
    try {
      chart.update(spec({ encoding: { ...spec().encoding, series: { field: 'group', scale: { domain: ['B', 'A'] } } } }));
      expect(paints(chart.report())).toEqual([color(1), color(0)]);
      chart.update(spec({ encoding: { ...spec().encoding, series: { field: 'group', scale: { domain: ['A', 'B'] } } } }));
      expect(paints(chart.report())).toEqual([color(0), color(1)]);
    } finally { chart.destroy(); host.remove(); }
  });

  it('seeds from transformed data before applying a selection filter', () => {
    const host = mount();
    const store = createSelectionStore();
    store.set('chosen', { kind: 'set', field: 'group', values: ['C'] });
    const input = spec({
      data: [{ x: 'one', group: 'A', value: -1 }, { x: 'one', group: 'B', value: 2 }, { x: 'one', group: 'C', value: 3 }],
      transform: [{ filter: { field: 'value', gt: 0 } }],
      filter: [{ param: 'chosen' }],
    });
    const chart = render(host, input, { store });
    try {
      expect(chart.report().markCount).toBe(1);
      expect(paints(chart.report())).toEqual([color(1)]);
    } finally { chart.destroy(); host.remove(); }
  });

  it('resets a formerly continuous color field when it becomes categorical', () => {
    const host = mount();
    const input: ScatterSpec = {
      type: 'scatter', palette: PALETTE, legend: false,
      data: [{ x: 1, value: 2, group: 1 }, { x: 2, value: 3, group: 2 }],
      encoding: { x: { field: 'x' }, y: { field: 'value' }, color: { field: 'group', type: 'quantitative' } },
    };
    const chart = render(host, input);
    try {
      chart.update({ ...input, encoding: { ...input.encoding, color: { field: 'group', type: 'nominal' } } });
      expect(paints(chart.report())).toEqual([color(0), color(1)]);
    } finally { chart.destroy(); host.remove(); }
  });

  it('passes retained source colors through the shared facet reference', () => {
    const host = mount();
    const chart = render(host, spec({
      data: DATA.map((row) => ({ ...row, panel: row.group })),
      facet: { field: 'panel' }, filter: [{ param: 'chosen' }],
    }));
    try {
      chart.setSelection('chosen', { kind: 'set', field: 'group', values: ['B'] });
      expect(paints(chart.report())).toEqual([color(1)]);
    } finally { chart.destroy(); host.remove(); }
  });
});

describe('headless source color domains', () => {
  it('uses transformed-but-unfiltered source keys for a static filtered chart', () => {
    const report = renderToContext({ marks: context(), width: 640, height: 400 }, spec({
      data: [{ x: 'one', group: 'A', value: -1 }, { x: 'one', group: 'B', value: 2 }, { x: 'one', group: 'C', value: 3 }],
      transform: [{ filter: { field: 'value', gt: 0 } }],
      filter: [{ field: 'group', oneOf: ['C'] }],
    }));
    expect(report.markCount).toBe(1);
    expect(paints(report)).toEqual([color(1)]);
  });

  it('keeps the same source color in filtered static facets', () => {
    const report = renderToContext({ marks: context(), width: 640, height: 400 }, spec({
      data: DATA.map((row) => ({ ...row, panel: row.group })),
      facet: { field: 'panel' }, filter: [{ field: 'group', oneOf: ['B'] }],
    }));
    expect(paints(report)).toEqual([color(1)]);
  });
});
