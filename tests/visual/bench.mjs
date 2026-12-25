/**
 * Browser benchmark: how long charts take to mount, redraw and hover at different
 * data sizes, in real Chromium.
 *
 *   npm run build && npm run bench
 *   npm run bench -- --filter "line|scatter"
 *   npm run bench -- --against ../graphein-main/packages/core/dist
 *
 * `--dist` picks another build and `--against` a second one to compare with. Set
 * GRAPHEIN_CHROMIUM to use a browser other than Playwright's. Timings depend on
 * the machine, so CI guards the amount of work instead (workBudget.test.ts).
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const { values: options } = parseArgs({
  options: {
    dist: { type: 'string', default: join(here, '../../packages/core/dist') },
    against: { type: 'string' },
    filter: { type: 'string', default: '.' },
  },
});

/** Runs in the page: time every scenario with the build it was given. */
async function measure(filter) {
  const graphein = await import('/index.js');
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;

  let seed = 7;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const rows = (n, row) => Array.from({ length: n }, (_, i) => row(i));
  const walk = (n, x) => { let y = 100; return rows(n, (i) => ({ x: x(i), y: (y += random() - 0.5), s: `S${i % 5}` })); };
  const hour = (i) => new Date(Date.UTC(2000, 0, 1) + i * 3_600_000);
  const day = (i) => new Date(Date.UTC(2000, 0, 1 + i)).toISOString().slice(0, 10);
  const xy = (x, extra) => ({ x: { field: 'x', ...x }, y: { field: 'y' }, ...extra });
  const series = { series: { field: 's' } };
  const temporal = { type: 'temporal' };

  const scenarios = {
    line: [[1e3, 1e5, 1e6], (n) => ({ type: 'line', data: walk(n, (i) => i), encoding: xy() })],
    'line, 5 series': [[1e4, 1e5], (n) => ({ type: 'line', data: walk(n, (i) => i), encoding: xy({}, series) })],
    'line, ISO dates': [[1e3, 1e5], (n) => ({ type: 'line', data: walk(n, (i) => hour(i).toISOString().slice(0, 19)), encoding: xy(temporal) })],
    'area, stacked': [[1e4, 1e5], (n) => ({ type: 'area', stack: true, data: walk(n, (i) => Math.floor(i / 5)), encoding: xy({}, series) })],
    scatter: [[1e3, 1e5, 5e5], (n) => ({ type: 'scatter', data: rows(n, () => ({ x: random() + random(), y: random() + random() })), encoding: xy() })],
    bar: [[20, 1e4], (n) => ({ type: 'bar', data: rows(n, (i) => ({ x: `Category ${i}`, y: random() })), encoding: xy() })],
    histogram: [[1e5, 1e6], (n) => ({ type: 'histogram', data: rows(n, () => ({ x: random() + random() + random() })), encoding: { x: { field: 'x' } } })],
    heatmap: [[1e2, 1e4], (n) => { const side = Math.sqrt(n); return { type: 'heatmap', data: rows(n, (i) => ({ x: `x${i % side}`, y: `y${Math.floor(i / side)}`, v: random() })), encoding: xy({}, { color: { field: 'v' } }) }; }],
    box: [[1e4, 1e5], (n) => ({ type: 'box', data: rows(n, (i) => ({ x: `G${i % 8}`, y: random() ** 2 })), encoding: xy() })],
    candlestick: [[1e2, 1e4], (n) => ({ type: 'candlestick', data: rows(n, (i) => { const open = random(); const close = random(); return { d: day(i), open, close, high: Math.max(open, close) + random(), low: Math.min(open, close) - random() }; }), encoding: { x: { field: 'd', ...temporal }, open: { field: 'open' }, high: { field: 'high' }, low: { field: 'low' }, close: { field: 'close' } } })],
    table: [[1e2, 1e5], (n) => ({ type: 'table', data: rows(n, (i) => ({ id: i, name: `Row ${i}`, sales: random() * 1000 })) })],
  };

  const host = document.getElementById('host');
  const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const timed = (fn) => { const start = performance.now(); const result = fn(); return [performance.now() - start, result]; };

  /** Time the frame a pointer move schedules, by running its callback ourselves. */
  function hover(root, x, y) {
    const schedule = window.requestAnimationFrame;
    let callback;
    window.requestAnimationFrame = (fn) => ((callback ??= fn), 1);
    root.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
    window.requestAnimationFrame = schedule;
    return timed(() => callback?.(performance.now()))[0];
  }

  const results = {};
  for (const [name, [sizes, build]] of Object.entries(scenarios)) {
    if (!new RegExp(filter).test(name)) continue;
    for (const size of sizes) {
      const spec = build(size);
      const label = `${name} × ${size.toLocaleString('en-US')}`;
      const samples = { mount: [], redraw: [], hover: [] };
      try {
        // The first round warms up the engine and isn't counted.
        for (let round = 0; round <= (size >= 1e5 ? 4 : 8); round++) {
          const [mount, chart] = timed(() => graphein.render(host, spec));
          const [redraw] = timed(() => chart.resize());
          await new Promise(requestAnimationFrame);
          const moves = [0, 1, 2, 3].map((i) => hover(chart.surface.root, 250 + i * 70, 220 + i * 12));
          chart.destroy();
          if (round > 0) { samples.mount.push(mount); samples.redraw.push(redraw); samples.hover.push(median(moves)); }
        }
        results[label] = Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, median(v)]));
      } catch (error) {
        // An older build may not manage every size; compare the ones it does.
        results[label] = { mount: String(error), redraw: '-', hover: '-' };
        host.replaceChildren();
      }
    }
  }
  return results;
}

async function run(browser, dist) {
  const types = { '.js': 'text/javascript', '.map': 'application/json' };
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost');
    if (pathname === '/') {
      response.setHeader('content-type', 'text/html');
      return response.end('<!doctype html><meta charset="utf-8"><body style="margin:0"><div id="host" style="width:900px;height:480px"></div>');
    }
    try {
      response.setHeader('content-type', types[extname(pathname)] ?? 'application/octet-stream');
      response.end(await readFile(join(dist, pathname)));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  const page = await browser.newPage({ viewport: { width: 1000, height: 600 }, deviceScaleFactor: 2 });
  page.on('pageerror', (error) => console.error(error));
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    return await page.evaluate(measure, options.filter);
  } finally {
    await page.close();
    server.close();
  }
}

const browser = await chromium.launch({ executablePath: process.env.GRAPHEIN_CHROMIUM });
try {
  const before = options.against ? await run(browser, resolve(options.against)) : undefined;
  const after = await run(browser, resolve(options.dist));
  const ms = (value) => (typeof value === 'number' ? `${value.toFixed(value < 10 ? 1 : 0)} ms` : (value ?? '-'));
  console.table(
    Object.fromEntries(
      Object.entries(after).map(([name, timings]) => [
        name,
        Object.fromEntries(
          Object.entries(timings).map(([key, value]) => [key, before ? `${ms(before[name]?.[key])} → ${ms(value)}` : ms(value)]),
        ),
      ]),
    ),
  );
} finally {
  await browser.close();
}
