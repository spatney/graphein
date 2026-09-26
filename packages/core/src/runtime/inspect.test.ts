// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { render } from './render';
import { renderDashboard } from './dashboard';
import { SPEC_ATTR, TYPE_ATTR, stripData, serializeSpec } from './inspect';
import type { BarSpec } from '../spec/types';
import type { DashboardSpec } from '../spec/dashboard';

function fakeContext(): CanvasRenderingContext2D {
  const grad = { addColorStop() {} };
  const data: Record<string, unknown> = {
    canvas: { width: 640, height: 400 },
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (t: string) => ({ width: String(t).length * 6 }),
    setLineDash() {},
  };
  return new Proxy(data, {
    get(t, prop: string) {
      if (prop in t) return t[prop];
      return () => undefined;
    },
    set() {
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

const barSpec = (over: Partial<BarSpec> = {}): BarSpec => ({
  type: 'bar',
  dimensions: { width: 420, height: 260, autoResize: false },
  data: [
    { category: 'A', value: 2 },
    { category: 'B', value: 5 },
    { category: 'C', value: 3 },
  ],
  encoding: { x: { field: 'category' }, y: { field: 'value' } },
  ...over,
});

const mount = (width = 640, height = 400): HTMLElement => {
  const c = document.createElement('div');
  Object.defineProperty(c, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(c, 'clientHeight', { configurable: true, value: height });
  document.body.appendChild(c);
  return c;
};

/** Let jsdom deliver queued MutationObserver records (microtask), then settle. */
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

let prevAnim: boolean | undefined;
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() =>
    fakeContext()) as typeof HTMLCanvasElement.prototype.getContext;
  prevAnim = globalThis.__GRAPHEIN_DISABLE_ANIM;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
});
afterAll(() => {
  globalThis.__GRAPHEIN_DISABLE_ANIM = prevAnim;
});

describe('spec serialization', () => {
  it('strips the data array from the config', () => {
    const stripped = stripData(barSpec({ title: 'T' }));
    expect('data' in stripped).toBe(false);
    expect(stripped).toMatchObject({ type: 'bar', title: 'T', encoding: { x: { field: 'category' } } });
  });

  it('strips nested data from dashboard child specs', () => {
    const stripped = stripData({
      type: 'dashboard',
      data: [{ secret: 'top-level' }],
      views: [{ id: 'v', spec: { ...barSpec(), data: [{ secret: 'view-row' }] } }],
    });
    expect(JSON.stringify(stripped)).not.toContain('top-level');
    expect(JSON.stringify(stripped)).not.toContain('view-row');
  });

  it('serializes config without data', () => {
    const json = JSON.parse(serializeSpec(barSpec()));
    expect(json.data).toBeUndefined();
    expect(json.type).toBe('bar');
  });
});

describe('inspect: publishing the spec to the DOM', () => {
  it('writes data-graphein-spec (config only) and data-graphein-type on the root', () => {
    const chart = render(mount(), barSpec({ title: 'Sales' }));
    const root = chart.surface.root;

    expect(root.getAttribute(TYPE_ATTR)).toBe('bar');
    const published = JSON.parse(root.getAttribute(SPEC_ATTR)!);
    expect(published).toMatchObject({ type: 'bar', title: 'Sales', encoding: { y: { field: 'value' } } });
    expect('data' in published).toBe(false);
    chart.destroy();
  });

  it('does not rewrite the attribute on a no-op resize', () => {
    const chart = render(mount(), barSpec());
    const root = chart.surface.root;
    const before = root.getAttribute(SPEC_ATTR);
    chart.resize();
    expect(root.getAttribute(SPEC_ATTR)).toBe(before);
    chart.destroy();
  });

  it('omits the attributes and observer when inspect:false', async () => {
    const chart = render(mount(), barSpec({ title: 'Orig' }), { inspect: false });
    const root = chart.surface.root;
    expect(root.getAttribute(SPEC_ATTR)).toBeNull();
    expect(root.getAttribute(TYPE_ATTR)).toBeNull();

    // Manually setting the attribute must not trigger a re-render (no observer).
    root.setAttribute(SPEC_ATTR, JSON.stringify({ ...stripData(barSpec()), title: 'Hacked' }));
    await flush();
    expect(chart.spec.title).toBe('Orig');
    chart.destroy();
  });
});

describe('inspect: two-way editing', () => {
  it('re-renders on external edits, merging the existing in-memory data', async () => {
    const chart = render(mount(), barSpec({ title: 'Before' }));
    const root = chart.surface.root;
    expect(chart.report().markCount).toBe(3);

    const edited = JSON.parse(root.getAttribute(SPEC_ATTR)!);
    edited.title = 'After';
    root.setAttribute(SPEC_ATTR, JSON.stringify(edited));
    await flush();

    expect(chart.spec.title).toBe('After');
    // Data isn't in the attribute — the merge must re-attach it, so marks survive.
    expect(chart.report().markCount).toBe(3);
    chart.destroy();
  });

  it('ignores malformed JSON edits (keeps the last good render)', async () => {
    const chart = render(mount(), barSpec({ title: 'Keep' }));
    const root = chart.surface.root;
    root.setAttribute(SPEC_ATTR, '{ not: valid json');
    await flush();
    expect(chart.spec.title).toBe('Keep');
    expect(chart.report().markCount).toBe(3);
    chart.destroy();
  });

  it('ignores edits that fail validation', async () => {
    const chart = render(mount(), barSpec({ title: 'Keep' }));
    const root = chart.surface.root;
    root.setAttribute(SPEC_ATTR, JSON.stringify({ type: 'bogus-type' }));
    await flush();
    expect(chart.spec.type).toBe('bar');
    expect(chart.spec.title).toBe('Keep');
    expect(chart.report().markCount).toBe(3);
    chart.destroy();
  });

  it('stops observing after destroy()', async () => {
    const chart = render(mount(), barSpec({ title: 'Final' }));
    const root = chart.surface.root;
    chart.destroy();
    const edited = { ...stripData(barSpec()), title: 'Zombie' };
    root.setAttribute(SPEC_ATTR, JSON.stringify(edited));
    await flush();
    expect(chart.spec.title).toBe('Final');
  });
});

describe('inspect: dashboards', () => {
  const rows = [
    { region: 'West', month: 'Jan', sales: 10 },
    { region: 'East', month: 'Jan', sales: 6 },
  ];
  const dashboard = (over: Partial<DashboardSpec> = {}): DashboardSpec => ({
    type: 'dashboard',
    title: 'Sales',
    data: rows,
    dimensions: { width: 900, height: 520 },
    views: [
      { id: 'total', spec: { type: 'kpi', value: { field: 'sales', aggregate: 'sum' } } },
      { id: 'trend', spec: { type: 'bar', encoding: { x: { field: 'month' }, y: { field: 'sales' } } } },
    ],
    ...over,
  });

  const mountDash = (): HTMLElement => {
    const c = document.createElement('div');
    Object.defineProperty(c, 'clientWidth', { configurable: true, value: 900 });
    Object.defineProperty(c, 'clientHeight', { configurable: true, value: 520 });
    document.body.appendChild(c);
    return c;
  };

  it('publishes the dashboard config on its root and each view on its own root', () => {
    const c = mountDash();
    const d = renderDashboard(c, dashboard());

    const droot = c.querySelector('.graphein-dashboard')!;
    expect(droot.getAttribute(TYPE_ATTR)).toBe('dashboard');
    const published = JSON.parse(droot.getAttribute(SPEC_ATTR)!);
    expect(published.type).toBe('dashboard');
    expect('data' in published).toBe(false);
    expect(JSON.stringify(published)).not.toContain('West');

    // Every mounted view chart publishes its own data-less spec.
    const viewRoots = c.querySelectorAll(`.graphein-root[${SPEC_ATTR}]`);
    expect(viewRoots.length).toBeGreaterThanOrEqual(2);
    d.destroy();
  });

  it('omits attributes across the whole dashboard when inspect:false', () => {
    const c = mountDash();
    const d = renderDashboard(c, dashboard(), { inspect: false });
    expect(c.querySelector('.graphein-dashboard')!.getAttribute(SPEC_ATTR)).toBeNull();
    expect(c.querySelectorAll(`.graphein-root[${SPEC_ATTR}]`).length).toBe(0);
    d.destroy();
  });

  it('rebuilds the dashboard on an external edit of its root', async () => {
    const c = mountDash();
    const d = renderDashboard(c, dashboard({ title: 'Before' }));
    const droot = c.querySelector('.graphein-dashboard')!;

    const edited = JSON.parse(droot.getAttribute(SPEC_ATTR)!);
    edited.title = 'After';
    droot.setAttribute(SPEC_ATTR, JSON.stringify(edited));
    await flush();

    expect(d.spec.title).toBe('After');
    // Data merged back in, so the views still render their marks.
    const bar = d.views.find((v) => v.report().type === 'bar')!;
    expect(bar.report().markCount).toBeGreaterThan(0);
    d.destroy();
  });

  it('preserves child view data across root inspector edits', async () => {
    const c = mountDash();
    const d = renderDashboard(c, dashboard({
      data: [],
      views: [
        {
          id: 'private',
          spec: {
            type: 'bar',
            data: [{ month: 'Private', sales: 99 }],
            encoding: { x: { field: 'month' }, y: { field: 'sales' } },
          },
        },
      ],
    }));
    const droot = c.querySelector('.graphein-dashboard')!;
    expect(droot.getAttribute(SPEC_ATTR)).not.toContain('Private');

    const edited = JSON.parse(droot.getAttribute(SPEC_ATTR)!);
    edited.title = 'Edited';
    droot.setAttribute(SPEC_ATTR, JSON.stringify(edited));
    await flush();

    expect(d.spec.title).toBe('Edited');
    expect(d.views[0].report().markCount).toBe(1);
    d.destroy();
  });
});
