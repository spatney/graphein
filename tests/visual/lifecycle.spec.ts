import { expect, test, type Browser, type Page } from '@playwright/test';

const accessibleCases = [
  { id: 'bar-quarter-region', kind: 'canvas' },
  { id: 'line-regional-revenue', kind: 'canvas' },
  { id: 'pie-browser-share', kind: 'canvas' },
  { id: 'heatmap-traffic-week-hour', kind: 'canvas' },
  { id: 'kpi-arr', kind: 'dom' },
  { id: 'table-order-health', kind: 'dom' },
  { id: 'matrix-revenue-pivot', kind: 'dom' },
] as const;

async function mount(page: Page, id: string, animation = false) {
  await page.goto(`/?shot=${id}&w=640&h=400&theme=light&animation=${animation ? 1 : 0}`);
  await expect(page.locator('body')).toHaveAttribute('data-shot-ready', 'true');
  await page.evaluate(() => document.fonts.ready);
}

for (const fixture of accessibleCases) {
  test(`@behavior accessibility contract: ${fixture.id}`, async ({ page }) => {
    await mount(page, fixture.id);
    const root = page.locator('.graphein-root');
    await expect(root).toHaveAttribute('role', 'figure');
    await expect(root).toHaveAttribute('aria-label', /.+/);
    await expect(root.locator('.graphein-layer-marks')).toHaveAttribute('aria-hidden', 'true');
    await expect(root.locator('.graphein-layer-interaction')).toHaveAttribute('aria-hidden', 'true');
    const fallback = root.locator('.graphein-a11y table');
    if (fixture.kind === 'canvas') {
      await expect(fallback).toHaveCount(1);
      await expect(fallback.locator('thead th[scope="col"]').first()).toBeAttached();
      await expect(fallback.locator('caption')).toBeAttached();
    } else {
      await expect(fallback).toHaveCount(0);
      if (fixture.id !== 'kpi-arr') await expect(root.locator('table, [role="table"]').first()).toBeVisible();
    }
  });
}

for (const type of ['dropdown', 'list', 'search', 'range', 'daterange']) {
  test(`@behavior keyboard, selection, and cleanup: ${type}`, async ({ page }) => {
    await mount(page, `slicer-${type}`);
    const root = page.locator('.graphein-root');
    const control = root.locator('button, input, [role="slider"]').first();
    await control.focus();
    await expect(control).toBeFocused();
    if (type === 'dropdown') {
      await control.press('Enter');
      await page.keyboard.press('Escape');
      await expect(control).toBeFocused();
    } else if (type === 'search') {
      const input = root.locator('input').first();
      await input.fill('Widgets');
      await expect.poll(() => page.evaluate(() => Object.values(window.__grapheinChart?.getSelection() ?? {}).some((value) => value !== null))).toBe(true);
    } else if (type === 'range' || type === 'daterange') {
      const slider = root.locator('[role="slider"]').first();
      const before = await slider.getAttribute('aria-valuenow');
      await slider.focus();
      await slider.press('ArrowRight');
      await expect(slider).not.toHaveAttribute('aria-valuenow', before ?? '');
    } else if (type === 'list') {
      await control.press('Enter');
      await expect.poll(() => page.evaluate(() => Object.values(window.__grapheinChart?.getSelection() ?? {}).some((value) => value !== null))).toBe(true);
    }
    await page.evaluate(() => window.__grapheinChart?.destroy());
    await expect(page.locator('.graphein-root')).toHaveCount(0);
    await expect(page.locator('[role="listbox"]')).toHaveCount(0);
  });
}

test('@behavior dashboard cross-filtering reports zero matches and restores selections', async ({ page }) => {
  await mount(page, 'dashboard-cockpit');
  const original = await page.evaluate(() => window.__grapheinDashboard!.report().evidence?.marks.visible);
  await page.evaluate(() => window.__grapheinDashboard!.setSelection('region', { kind: 'set', field: 'region', values: ['No such region'] }));
  await expect.poll(() => page.evaluate(() => window.__grapheinDashboard!.report().diagnostics
    .filter((diagnostic) => diagnostic.code === 'empty-data').map((diagnostic) => diagnostic.details?.viewId))).toContain('by-region');
  await page.evaluate(() => window.__grapheinDashboard!.setSelection('region', null));
  await expect.poll(() => page.evaluate(() => window.__grapheinDashboard!.report().evidence?.marks.visible)).toBe(original);
  await page.evaluate(() => window.__grapheinDashboard!.destroy());
  await expect(page.locator('[data-graphein-type="dashboard"]')).toHaveCount(0);
});

async function frame(page: Page) {
  return page.evaluate(async () => {
    const canvas = document.querySelector<HTMLCanvasElement>('.graphein-layer-marks')!;
    const image = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    const digest = await crypto.subtle.digest('SHA-256', image.data);
    return {
      pixels: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
      opacity: document.querySelector<HTMLElement>('.graphein-root')!.style.opacity,
      text: document.querySelector<HTMLElement>('.graphein-layer-text')?.innerText,
    };
  });
}

async function captureMotion(browser: Browser, id: string, mode: 'static' | 'animated' | 'reduced') {
  const context = await browser.newContext({
    baseURL: process.env.GRAPHEIN_GALLERY ?? `http://127.0.0.1:${process.env.GRAPHEIN_VISUAL_PORT ?? 4317}`,
    viewport: { width: 720, height: 460 },
    deviceScaleFactor: 2,
    reducedMotion: mode === 'reduced' ? 'reduce' : 'no-preference',
  });
  try {
    const page = await context.newPage();
    await page.addInitScript((disable) => {
      Object.assign(window, { __GRAPHEIN_DISABLE_ANIM: disable, __motionSamples: [], __motionTextSamples: [] });
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) => raf((time) => {
        callback(time);
        const canvas = document.querySelector<HTMLCanvasElement>('.graphein-layer-marks');
        const root = document.querySelector<HTMLElement>('.graphein-root');
        if (!canvas || !root) return;
        const samples = (window as unknown as { __motionSamples: string[] }).__motionSamples;
        if (samples.length >= 180) return;
        const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
        let sum = 0;
        for (let i = 0; i < pixels.length; i += 64) sum = (sum + pixels[i] + pixels[i + 1] + pixels[i + 2] + pixels[i + 3]) >>> 0;
        const text = root.innerText;
        samples.push(`${sum}/${root.style.opacity}/${text}`);
        (window as unknown as { __motionTextSamples: string[] }).__motionTextSamples.push(text);
      });
    }, mode === 'static');
    await mount(page, id, true);
    const entrance = await frame(page);
    const entranceStates = await page.evaluate(() => new Set((window as unknown as { __motionSamples: string[] }).__motionSamples).size);
    const entranceTextStates = await page.evaluate(() => new Set((window as unknown as { __motionTextSamples: string[] }).__motionTextSamples).size);
    await page.evaluate(() => {
      const chart = window.__grapheinChart!;
      const spec = JSON.parse(JSON.stringify(chart.spec));
      if (typeof spec.value === 'number') spec.value = spec.value * 0.55 + 7;
      if (Array.isArray(spec.data)) {
        spec.data = spec.data.map((row: Record<string, unknown>) => Object.fromEntries(
          Object.entries(row).map(([key, value]) => [key, typeof value === 'number' ? value * 0.55 + 7 : value]),
        ));
      }
      (window as unknown as { __motionSamples: string[] }).__motionSamples = [];
      (window as unknown as { __motionTextSamples: string[] }).__motionTextSamples = [];
      chart.update(spec);
    });
    // Cross-fades are render-time animations, not CSS animations Playwright can finish.
    let previousMotionSnapshot = '';
    await expect.poll(async () => {
      const next = await page.evaluate(() => JSON.stringify({
        samples: (window as unknown as { __motionSamples: string[] }).__motionSamples,
        textSamples: (window as unknown as { __motionTextSamples: string[] }).__motionTextSamples,
      }));
      const stable = next === previousMotionSnapshot;
      previousMotionSnapshot = next;
      return stable;
    }, { timeout: 2000, intervals: [100, 100, 150, 250, 400] }).toBe(true);
    const update = await frame(page);
    const updateStates = await page.evaluate(() => new Set((window as unknown as { __motionSamples: string[] }).__motionSamples).size);
    const updateTextStates = await page.evaluate(() => new Set((window as unknown as { __motionTextSamples: string[] }).__motionTextSamples).size);
    await page.evaluate(() => window.__grapheinChart?.destroy());
    await expect(page.locator('.graphein-root')).toHaveCount(0);
    return { entrance, update, entranceStates, updateStates, entranceTextStates, updateTextStates };
  } finally {
    await context.close();
  }
}

for (const id of ['bar-quarter-region', 'line-regional-revenue', 'area-stacked-demand', 'scatter-bubbles', 'pie-browser-share', 'kpi-arr']) {
  test(`@behavior animation and reduced-motion converge: ${id}`, async ({ browser }) => {
    const staticFrame = await captureMotion(browser, id, 'static');
    const animated = await captureMotion(browser, id, 'animated');
    const reduced = await captureMotion(browser, id, 'reduced');
    expect(animated.entrance).toEqual(staticFrame.entrance);
    expect(reduced.entrance).toEqual(staticFrame.entrance);
    expect(animated.update).toEqual(staticFrame.update);
    expect(reduced.update).toEqual(staticFrame.update);
    expect(animated.entrance.opacity).toBe('');
    expect(animated.entranceStates, 'the animation-enabled path must actually produce intermediate frames').toBeGreaterThan(1);
    expect(animated.updateStates, 'exercise an actual transition, not animation:false').toBeGreaterThan(1);
    if (id === 'kpi-arr') {
      expect(animated.entranceTextStates, 'KPI entrance must change the displayed value, not merely move a canvas').toBeGreaterThan(1);
      expect(animated.updateTextStates, 'KPI value-to-value update must produce intermediate values').toBeGreaterThan(1);
      expect(reduced.entranceTextStates).toBeLessThanOrEqual(1);
    }
    expect(reduced.updateStates, 'reduced motion must not produce a multi-frame transition').toBeLessThanOrEqual(1);
  });
}
