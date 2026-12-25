// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSelectionStore } from '../interaction/store';
import type { ChartSpec } from '../spec/types';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import { render, type ChartInstance, type RenderOptions } from './render';

beforeAll(() => { installCanvasStub({ measure: (text) => text.length * 6 }); });
afterAll(() => { restoreCanvasStub(); });

const charts: ChartInstance[] = [];
afterEach(() => { charts.splice(0).forEach((chart) => chart.destroy()); vi.useRealTimers(); });

const size = { dimensions: { width: 600, height: 300 }, animation: false } as const;
const days = Array.from({ length: 200 }, (_, i) => ({ x: i, y: i % 10, g: ['a', 'b', 'c', 'd'][i % 4] }));
const line = (extra: object = {}): ChartSpec =>
  ({ type: 'line', data: days, encoding: { x: { field: 'x' }, y: { field: 'y' } }, ...size, ...extra }) as ChartSpec;
const bars = (extra: object = {}): ChartSpec =>
  ({ type: 'bar', data: [3, 5, 2, 6].map((v, i) => ({ g: 'abcd'[i], v })), encoding: { x: { field: 'g' }, y: { field: 'v' } }, ...size, ...extra }) as ChartSpec;

function mount(spec: ChartSpec, options?: RenderOptions): ChartInstance {
  const chart = render(document.createElement('div'), spec, { synchronous: true, ...options });
  charts.push(chart);
  return chart;
}

function fire(chart: ChartInstance, type: string, x: number, y = 150, extra: object = {}): Event {
  const event = type === 'wheel'
    ? new WheelEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, ...extra })
    : new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, ...extra });
  chart.surface.root.dispatchEvent(event);
  return event;
}

/** Press, move and release, followed by the click a browser sends afterwards. */
function drag(chart: ChartInstance, from: number, to: number, extra: object = {}): void {
  fire(chart, 'pointerdown', from, 150, extra);
  for (let i = 1; i <= 4; i++) fire(chart, 'pointermove', from + ((to - from) * i) / 4, 150, extra);
  fire(chart, 'pointerup', to, 150, extra);
  fire(chart, 'click', to, 150, extra);
}

const press = (chart: ChartInstance, key: string, extra: object = {}): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
  chart.surface.root.dispatchEvent(event);
  return event;
};
const query = (chart: ChartInstance, selector: string): HTMLElement | null => chart.surface.root.querySelector(selector);
const brushed = { params: [{ name: 'window', select: { type: 'interval' } }] };

describe('brushing', () => {
  it('selects a range of a continuous axis and clears it on a click', () => {
    const chart = mount(line(brushed));
    drag(chart, 200, 400);
    const value = chart.getSelection('window') as { kind: string; field: string; min: number; max: number };
    expect(value).toMatchObject({ kind: 'range', field: 'x' });
    expect(value.max - value.min).toBeGreaterThan(50);
    const box = query(chart, '.graphein-brush')!;
    expect(parseFloat(box.style.left)).toBeCloseTo(200, 0);
    expect(parseFloat(box.style.width)).toBeCloseTo(200, 0);
    fire(chart, 'click', 500);
    expect(chart.getSelection('window')).toBeNull();
    expect(box.style.display).toBe('none');
  });

  it('moves and resizes the brush it already has', () => {
    const chart = mount(line(brushed));
    drag(chart, 200, 300);
    const width = (): number => { const v = chart.getSelection('window') as { min: number; max: number }; return v.max - v.min; };
    const before = width();
    drag(chart, 250, 350);
    expect(width()).toBeCloseTo(before, 6);
    drag(chart, 400, 450);
    expect(width()).toBeGreaterThan(before * 1.3);
  });

  it('snaps to whole categories', () => {
    const chart = mount(bars({ params: [{ name: 'pick', select: { type: 'interval' } }] }));
    drag(chart, 60, 330);
    expect(chart.getSelection('pick')).toEqual({ kind: 'set', field: 'g', values: ['a', 'b'] });
  });

  it('runs along the value axis when its fields say so', () => {
    const chart = mount(line({ params: [{ name: 'level', select: { type: 'interval', fields: ['y'] } }] }));
    fire(chart, 'pointerdown', 300, 60);
    fire(chart, 'pointermove', 300, 120);
    fire(chart, 'pointerup', 300, 120);
    const value = chart.getSelection('level') as { field: string; min: number; max: number };
    expect(value.field).toBe('y');
    expect(value.min).toBeLessThan(value.max);
  });

  it('shows a selection made elsewhere, and lets linked charts follow while dragging', () => {
    vi.useFakeTimers();
    const store = createSelectionStore();
    const chart = mount(line(brushed), { store });
    const other = mount(bars({ data: days, encoding: { x: { field: 'g' }, y: { field: 'y' } }, filter: [{ param: 'window' }] }), { store });
    chart.setSelection('window', { kind: 'range', field: 'x', min: 50, max: 100 });
    expect(query(chart, '.graphein-brush')!.style.display).toBe('block');
    expect(other.toCSV().split('\r\n')).toHaveLength(53);

    chart.clearSelection();
    fire(chart, 'pointerdown', 200);
    fire(chart, 'pointermove', 260);
    expect(store.get('window')).toBeNull();
    vi.advanceTimersByTime(150);
    expect(store.get('window')).not.toBeNull();
    fire(chart, 'pointerup', 260);
  });

  it('selects whole bins of a histogram, so linked charts filter by round values', () => {
    const store = createSelectionStore();
    const data = Array.from({ length: 100 }, (_, i) => ({ age: i, team: i % 2 ? 'a' : 'b' }));
    const histogram = mount({ type: 'histogram', data, encoding: { x: { field: 'age' } }, bin: { step: 10 }, ...brushed, ...size } as ChartSpec, { store });
    const table = mount({ type: 'table', data, filter: [{ param: 'window' }], ...size } as ChartSpec, { store });
    drag(histogram, 205, 398);
    const { min, max, maxExclusive } = store.get('window') as { min: number; max: number; maxExclusive?: boolean };
    expect([min % 10, max % 10, maxExclusive]).toEqual([0, 0, true]);
    expect(table.toCSV().trim().split('\r\n')).toHaveLength(max - min + 1);
    drag(histogram, 398, 600);
    expect((store.get('window') as { maxExclusive?: boolean }).maxExclusive).toBeUndefined();
  });

  it('runs along the shared axis of a combo', () => {
    const chart = mount({
      type: 'combo', encoding: { x: { field: 'g' } }, layers: [{ mark: 'bar', encoding: { y: { field: 'y' } } }],
      data: ['a', 'b', 'c', 'd'].map((g, i) => ({ g, y: i + 1 })), ...brushed, ...size,
    } as ChartSpec);
    drag(chart, 60, 300);
    expect(chart.getSelection().window).toMatchObject({ kind: 'set', field: 'g', values: ['a', 'b'] });
  });

  it('never picks a mark with the click that ends a drag', () => {
    const chart = mount(line({ zoom: true, params: [{ name: 'point', select: { type: 'point' } }] }));
    drag(chart, 200, 320);
    expect(chart.getSelection('point')).toBeNull();
    fire(chart, 'click', 320);
    expect(chart.getSelection('point')).toMatchObject({ kind: 'point' });
  });
});

describe('zooming', () => {
  /** The x labels on screen, which say what part of the axis shows. */
  const shown = (chart: ChartInstance): number[] => {
    const labels = [...chart.surface.overlay.querySelectorAll('div')].filter((el) => /^\d+(\.\d+)?$/.test(el.textContent ?? '') && parseFloat(el.style.top) > 268);
    return labels.map((el) => Number(el.textContent));
  };

  it('zooms about the pointer, pans, and resets', () => {
    const chart = mount(line({ zoom: true }));
    expect(fire(chart, 'wheel', 300, 150, { deltaY: -500 }).defaultPrevented).toBe(true);
    const near = shown(chart);
    expect(Math.min(...near)).toBeGreaterThan(20);
    expect(Math.max(...near)).toBeLessThan(180);
    drag(chart, 300, 200);
    expect(Math.max(...shown(chart))).toBeGreaterThan(Math.max(...near));
    query(chart, '.graphein-zoom-reset')!.click();
    expect(Math.min(...shown(chart))).toBe(0);
    expect(Math.max(...shown(chart))).toBeGreaterThanOrEqual(180);
    expect(query(chart, '.graphein-zoom-reset')).toBeNull();
  });

  it('lets the page scroll once there is nothing left to zoom', () => {
    const chart = mount(line({ zoom: true }));
    expect(fire(chart, 'wheel', 300, 150, { deltaY: 300 }).defaultPrevented).toBe(false);
    const quiet = mount(line({ zoom: { wheel: false } }));
    expect(fire(quiet, 'wheel', 300, 150, { deltaY: -300 }).defaultPrevented).toBe(false);
  });

  it('keeps full detail when a long series is zoomed', () => {
    const data = Array.from({ length: 50_000 }, (_, x) => ({ x, y: x % 7 }));
    const chart = mount(line({ data, zoom: true }));
    chart.zoomTo([1000, 1100]);
    // All 101 rows in view (and one each side) are drawn, not 1 in 80 of them.
    const path = chart.toSVG().match(/<path d="(M[^"]+)" fill="none"[^>]*stroke-linejoin="round"/)![1];
    expect(path.split('L').length).toBeGreaterThan(100);
  });

  it.each(['line', 'area', 'scatter'])('does not count rows out of view of a %s as missing', (type) => {
    const chart = mount(line({ type, zoom: true }));
    chart.zoomTo([50, 69]);
    expect(chart.report()).toMatchObject({ ok: true, evidence: { data: { inputRows: 200, representedRows: 20, omittedRows: 0, deferredRows: 180 } } });
  });

  it('refits the y-axis only on request', () => {
    const data = days.map((row) => ({ ...row, y: row.x }));
    const highest = (zoom: unknown): number => {
      const chart = mount(line({ data, zoom }));
      chart.zoomTo([0, 20]);
      const labels = [...chart.surface.overlay.querySelectorAll('div')].filter((el) => parseFloat(el.style.left) < 5 && /^\d+$/.test(el.textContent ?? ''));
      return Math.max(...labels.map((el) => Number(el.textContent)));
    };
    expect(highest(true)).toBe(200);
    expect(highest({ fitY: true })).toBeLessThanOrEqual(20);
  });

  it('shares a range between charts, whichever one moves it', () => {
    const store = createSelectionStore();
    const overview = mount(line(brushed), { store });
    const detail = mount(line({ zoom: { param: 'window' } }), { store });
    drag(overview, 200, 300);
    const near = shown(detail);
    expect(near.length).toBeGreaterThan(1);
    expect(Math.max(...near) - Math.min(...near)).toBeLessThan(60);
    fire(detail, 'wheel', 300, 150, { deltaY: 300 });
    expect(parseFloat(query(overview, '.graphein-brush')!.style.width)).toBeGreaterThan(110);
  });

  it('forgets the range when the axis comes to mean something else', () => {
    const chart = mount(line({ zoom: true }));
    chart.zoomTo([10, 20]);
    chart.update(line({ zoom: true, data: days.map((row) => ({ ...row, z: row.x })), encoding: { x: { field: 'z' }, y: { field: 'y' } } }));
    expect(query(chart, '.graphein-zoom-reset')).toBeNull();
  });
});

describe('zooming and brushing candlesticks', () => {
  const day = (i: number): string => new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);
  // Prices climb steadily, so the price axis tells which days are in view.
  const candles = (type: string, extra: object = {}): ChartSpec => ({
    type: 'candlestick',
    data: Array.from({ length: 100 }, (_, i) => ({ d: day(i), o: 100 + i, h: 103 + i, l: 98 + i, c: 101 + i })),
    encoding: { x: { field: 'd', type }, open: { field: 'o' }, high: { field: 'h' }, low: { field: 'l' }, close: { field: 'c' } },
    movingAverages: [5], ...size, ...extra,
  }) as ChartSpec;
  const prices = (chart: ChartInstance): number[] =>
    [...chart.surface.overlay.querySelectorAll('div')].map((el) => Number(el.textContent || NaN)).filter((n) => n >= 90 && n <= 210);

  it.each(['temporal', 'ordinal'])('shows part of a %s axis, with prices to match', (type) => {
    const chart = mount(candles(type, { zoom: true }));
    expect(Math.max(...prices(chart))).toBeGreaterThan(190);
    chart.zoomTo([day(10), day(19)]);
    expect(Math.min(...prices(chart))).toBeGreaterThanOrEqual(105);
    expect(Math.max(...prices(chart))).toBeLessThanOrEqual(125);
    const { ok, evidence } = chart.report();
    // Days out of view are not missing from the chart.
    expect({ ok, omitted: evidence?.data.omittedRows, shown: evidence?.data.representedRows }).toEqual({ ok: true, omitted: 0, shown: 10 });
    fire(chart, 'wheel', 300, 150, { deltaY: 200 });
    expect(chart.report().evidence?.data.representedRows).toBeGreaterThan(10);
    query(chart, '.graphein-zoom-reset')!.click();
    expect(chart.report().evidence?.data.representedRows).toBe(100);
  });

  it('holds the price axis still when asked to', () => {
    const chart = mount(candles('temporal', { zoom: { fitY: false } }));
    const before = prices(chart);
    chart.zoomTo([day(10), day(19)]);
    expect(prices(chart)).toEqual(before);
  });

  it('follows new sessions at the end of an evenly spaced axis', () => {
    const chart = mount(candles('ordinal', { zoom: true }));
    chart.zoomTo([day(90), day(99)]);
    chart.append([{ d: day(100), o: 300, h: 303, l: 298, c: 301 }]);
    expect(chart.toSVG()).toContain('>300<');
  });

  it('brushes a range of dates, or the evenly spaced sessions it covers', () => {
    const range = mount(candles('temporal', brushed));
    drag(range, 200, 400);
    expect(range.getSelection('window')).toMatchObject({ kind: 'range', field: 'd' });
    const sessions = mount(candles('ordinal', brushed));
    drag(sessions, 200, 400);
    const { kind, values } = sessions.getSelection('window') as { kind: string; values: string[] };
    expect(kind).toBe('set');
    expect(values.length).toBeGreaterThan(20);
    expect(values).toEqual([...values].sort());
    expect(parseFloat(query(sessions, '.graphein-brush')!.style.width)).toBeCloseTo(200, -1);
  });

  it('zooms together with a line chart of the same days', () => {
    const store = createSelectionStore();
    const shared = { zoom: { param: 'days' } };
    const prices = mount(candles('temporal', shared), { store });
    const volume = mount({ type: 'line', data: prices.spec.data, encoding: { x: { field: 'd', type: 'temporal' }, y: { field: 'c' } }, ...size, ...shared } as ChartSpec, { store });
    volume.zoomTo([day(20), day(40)]);
    expect(prices.report().evidence?.data.representedRows).toBe(21);
  });
});

describe("selections on: 'hover'", () => {
  it('publishes what is under the pointer and clears when it leaves', () => {
    const raf = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => { callback(0); return 0; });
    const chart = mount(bars({ params: [{ name: 'over', select: { type: 'point', on: 'hover' } }] }));
    const seen: unknown[] = [];
    chart.on('selectionchange', (_name, value) => seen.push(value));
    fire(chart, 'pointermove', 100);
    fire(chart, 'pointermove', 102);
    expect(seen).toEqual([{ kind: 'point', fields: ['g'], tuples: [['a']] }]);
    fire(chart, 'click', 102);
    fire(chart, 'pointerleave', 0);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBeNull();
    raf.mockRestore();
  });
});

describe('keyboard', () => {
  const live = (chart: ChartInstance): string => query(chart, '.graphein-live')!.textContent ?? '';

  it('steps through marks, reads them out and picks them', () => {
    const chart = mount(bars({ params: [{ name: 'pick', select: { type: 'point' } }] }));
    expect(chart.surface.root.tabIndex).toBe(0);
    expect(press(chart, 'ArrowRight').defaultPrevented).toBe(true);
    expect(live(chart)).toBe('a: v 3');
    press(chart, 'ArrowRight');
    press(chart, 'Enter');
    expect(chart.getSelection('pick')).toEqual({ kind: 'point', fields: ['g'], tuples: [['b']] });
    press(chart, 'End');
    expect(live(chart)).toBe('d: v 6');
    press(chart, 'Escape');
    expect(live(chart)).toBe('');
    press(chart, 'Escape');
    expect(chart.getSelection('pick')).toBeNull();
    expect(press(chart, 'q').defaultPrevented).toBe(false);
  });

  it('moves between series within a step', () => {
    const data = days.slice(0, 40).map((row, i) => ({ x: Math.floor(i / 2), y: i % 2 ? 9 : 1, team: i % 2 ? 'top' : 'low' }));
    const chart = mount(line({ data, encoding: { x: { field: 'x' }, y: { field: 'y' }, series: { field: 'team' } }, params: [{ name: 'pick', select: { type: 'point' } }] }));
    press(chart, 'ArrowRight');
    press(chart, 'Enter');
    expect(chart.getSelection('pick')).toMatchObject({ tuples: [[0, 'top']] });
    press(chart, 'ArrowDown');
    press(chart, 'Enter');
    expect(chart.getSelection('pick')).toMatchObject({ tuples: [[0, 'top'], [0, 'low']] });
  });

  it('reaches the marks of a chart that never described them', () => {
    const pie = { type: 'pie', data: [{ c: 'Big', v: 6 }, { c: 'Small', v: 2 }], encoding: { theta: { field: 'v' }, color: { field: 'c' } }, ...size } as ChartSpec;
    const chart = mount(pie);
    const heard = new Set<string>();
    for (let i = 0; i < 3; i++) { press(chart, 'ArrowRight'); heard.add(live(chart)); }
    expect([...heard].some((text) => text.includes('Big'))).toBe(true);
    expect([...heard].some((text) => text.includes('Small'))).toBe(true);
  });

  it('zooms and pans', () => {
    const chart = mount(line({ zoom: true }));
    press(chart, '+');
    expect(query(chart, '.graphein-zoom-reset')).not.toBeNull();
    press(chart, 'ArrowRight', { shiftKey: true });
    press(chart, '0');
    expect(query(chart, '.graphein-zoom-reset')).toBeNull();
  });
});

describe('append', () => {
  it('draws calls in quick succession together and keeps the latest rows', () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback));
    const chart = mount(line({ data: [{ x: 0, y: 1 }, { x: 1, y: 2 }] }), { synchronous: false });
    chart.append([{ x: 2, y: 3 }]);
    chart.append([{ x: 3, y: 4 }], { maxRows: 3 });
    expect(chart.spec.data).toHaveLength(2);
    expect(frames).toHaveLength(1);
    frames[0](0);
    expect(chart.spec.data).toEqual([{ x: 1, y: 2 }, { x: 2, y: 3 }, { x: 3, y: 4 }]);
    chart.append([{ x: 4, y: 5 }]);
    // Reading the chart must not lag behind what was appended.
    expect(chart.report().evidence?.data.inputRows).toBe(4);
    expect(chart.toCSV()).toContain('4,5');
    raf.mockRestore();
  });

  it('follows the newest rows while zoomed to the end, and holds still otherwise', () => {
    const chart = mount(line({ zoom: true }));
    chart.zoomTo([150, 199]);
    chart.append([{ x: 250, y: 5, g: 'a' }]);
    expect(chart.toSVG()).toContain('>240<');
    chart.zoomTo([50, 100]);
    chart.append([{ x: 300, y: 5, g: 'a' }]);
    expect(chart.toSVG()).not.toContain('>240<');
  });

  it('is dropped by an update, which replaces the data', () => {
    const chart = mount(line({ data: [{ x: 0, y: 1 }] }), { synchronous: false });
    chart.append([{ x: 9, y: 9 }]);
    chart.update(line({ data: [{ x: 0, y: 1 }, { x: 1, y: 1 }] }));
    chart.report();
    expect(chart.spec.data).toHaveLength(2);
  });
});

it('shows rows edited in place once told to update', () => {
  const data = [{ x: 0, y: 1 }, { x: 1, y: 2 }];
  const spec = line({ data });
  const chart = mount(spec);
  const labels = (): string[] => [...chart.surface.overlay.querySelectorAll('div')].map((el) => el.textContent ?? '');
  chart.resize();
  data[1].y = 5000;
  chart.update(spec);
  expect(labels()).toContain('5,000');
  expect(chart.surface.root.getAttribute('aria-description')).toContain('5');
});

it('filtering never reorders the categories that remain', () => {
  const data = ['c', 'a', 'b', 'a', 'b', 'c'].map((g, i) => ({ g, v: 1, i }));
  const chart = mount(bars({ data, stack: true, filter: [{ field: 'i', range: [1, 9] }] }));
  const names = [...chart.surface.overlay.querySelectorAll('div')].map((el) => el.textContent).filter((text) => /^[abc]$/.test(text ?? ''));
  expect(names).toEqual(['c', 'a', 'b']);
});
