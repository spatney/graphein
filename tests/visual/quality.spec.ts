import { expect, test, type Page } from '@playwright/test';

const hostileCases = [
  { id: 'bar-quarter-region', dataCase: 'long-labels', kind: 'canvas', rows: 3 },
  { id: 'bar-quarter-region', dataCase: 'unicode-labels', kind: 'canvas', rows: 3 },
  { id: 'bar-quarter-region', dataCase: 'non-finite-strings', kind: 'canvas', rows: 3 },
  { id: 'line-regional-revenue', dataCase: 'sparse', kind: 'canvas', rows: 9 },
  { id: 'heatmap-traffic-week-hour', dataCase: 'dense-1k', kind: 'canvas', rows: 1000 },
  { id: 'pie-browser-share', dataCase: 'skew', kind: 'canvas', rows: 3 },
  { id: 'sankey-energy', dataCase: 'long-labels', kind: 'canvas', rows: 3 },
  { id: 'table-order-health', dataCase: 'dense-1k', kind: 'table', rows: 1000 },
  { id: 'table-order-health', dataCase: 'all-unusable', kind: 'table', rows: 2 },
  { id: 'matrix-revenue-pivot', dataCase: 'sparse', kind: 'table', rows: 1 },
  { id: 'slicer-list', dataCase: 'long-labels', kind: 'control', rows: 2 },
  { id: 'slicer-dropdown', dataCase: 'null-values', kind: 'control', rows: 2 },
  { id: 'slicer-range', dataCase: 'ordinary', kind: 'control', rows: 12 },
  { id: 'slicer-daterange', dataCase: 'time-boundaries', kind: 'control', rows: 7 },
  { id: 'dashboard-cockpit', dataCase: 'baseline', kind: 'dashboard', rows: 48 },
] as const;

async function ready(page: Page, id: string, dataCase = 'baseline', theme = 'dark') {
  await page.goto(`/?shot=${id}&dataCase=${dataCase}&w=380&h=260&theme=${theme}`);
  await expect(page.locator('body')).toHaveAttribute('data-shot-ready', 'true');
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { __GRAPHEIN_DISABLE_ANIM: true, __geometryIssues: [] });
    const prototype = CanvasRenderingContext2D.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of ['arc', 'arcTo', 'ellipse', 'moveTo', 'lineTo', 'rect', 'roundRect', 'fillRect', 'strokeRect', 'clearRect', 'bezierCurveTo', 'quadraticCurveTo', 'translate', 'scale', 'rotate', 'transform', 'setTransform', 'drawImage', 'fillText', 'strokeText']) {
      const original = prototype[name];
      if (!original) continue;
      prototype[name] = function (...args: unknown[]) {
        if (args.some((arg) => typeof arg === 'number' && !Number.isFinite(arg))) {
          const issues = (window as unknown as { __geometryIssues: string[] }).__geometryIssues;
          if (issues.length < 8) issues.push(`${name}: ${args.map(String).join(', ')}`);
        }
        return original.apply(this, args);
      };
    }
  });
});

test('@behavior registry exposes every public chart/slicer plus dashboards', async ({ page }) => {
  await ready(page, 'line-single');
  const inventory = await page.evaluate(() => window.__grapheinVisuals);
  const { CHART_TYPES } = await import('../../packages/core/src/spec/types');
  expect([...new Set(inventory!.map(({ type }) => type))].sort()).toEqual([...CHART_TYPES, 'dashboard'].sort());
  expect(new Set(inventory!.map(({ id }) => id)).size).toBe(inventory!.length);
});

for (const fixture of hostileCases) {
  test(`@behavior hostile geometry and resize: ${fixture.id}/${fixture.dataCase}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await ready(page, fixture.id, fixture.dataCase);
    await expect(page.locator('[data-visual-case]')).toHaveAttribute('data-validation', 'valid');
    expect(await page.evaluate(() => window.__grapheinEffectiveSpec?.data?.length)).toBe(fixture.rows);
    if (fixture.id === 'table-order-health' && fixture.dataCase === 'all-unusable') {
      await expect(page.locator('.graphein-root tbody')).toContainText('not-a-number');
    }

    for (const size of [
      { width: 380, height: 260, theme: 'dark' as const },
      { width: 820, height: 460, theme: 'light' as const },
      { width: 240, height: 160, theme: 'dark' as const },
    ]) {
      await test.step(`${size.width}×${size.height}`, async () => {
        await page.setViewportSize({ width: size.width + 40, height: size.height + 40 });
        await page.evaluate((next) => {
          const host = document.querySelector<HTMLElement>('[data-visual-case]')!;
          host.style.width = `${next.width}px`;
          host.style.height = `${next.height}px`;
          if (window.__grapheinEffectiveSpec?.theme !== next.theme) {
            const spec = { ...window.__grapheinEffectiveSpec!, theme: next.theme };
            window.__grapheinEffectiveSpec = spec;
            document.documentElement.classList.toggle('theme-dark', next.theme === 'dark');
            if (spec.type === 'dashboard') window.__grapheinDashboard?.update(spec);
            else window.__grapheinChart?.update(spec);
          }
          window.__grapheinChart?.resize();
          window.__grapheinDashboard?.resize();
        }, size);
        const host = page.locator('[data-visual-case]');
        await expect.poll(async () => Math.round((await host.boundingBox())!.width)).toBe(size.width);
        const facts = await page.evaluate(() => {
          const host = document.querySelector<HTMLElement>('[data-visual-case]')!;
          const root = host.querySelector<HTMLElement>('.graphein-root');
          const canvas = root?.querySelector<HTMLCanvasElement>('.graphein-layer-marks');
          let painted = 0;
          if (canvas) {
            const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
            for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 0) painted += 1;
          }
          const scrolls = [...host.querySelectorAll<HTMLElement>('*')].filter((el) => {
            const style = getComputedStyle(el);
            return ['auto', 'scroll'].includes(style.overflowX) || ['auto', 'scroll'].includes(style.overflowY);
          });
          const visibleLabels = [...host.querySelectorAll<HTMLElement>('.graphein-layer-text [title]')]
            .filter((el) => !el.closest('.graphein-a11y') && !scrolls.some((scroll) => scroll.contains(el)));
          const escapedLabels = visibleLabels.filter((el) => {
            const bounds = el.getBoundingClientRect();
            const clip = el.closest('.graphein-root')!.getBoundingClientRect();
            return bounds.width > 0 && bounds.height > 0 &&
              (bounds.left < clip.left - 1 || bounds.right > clip.right + 1 || bounds.top < clip.top - 1 || bounds.bottom > clip.bottom + 1);
          }).map((el) => el.textContent);
          const canvasOverflow = [...host.querySelectorAll<HTMLElement>('.graphein-root')].flatMap((visual) => {
            const clip = visual.getBoundingClientRect();
            return [...visual.querySelectorAll<HTMLCanvasElement>(':scope > canvas')].flatMap((layer) => {
              const bounds = layer.getBoundingClientRect();
              return bounds.right > clip.right + 1 || bounds.bottom > clip.bottom + 1
                ? [{ type: visual.dataset.grapheinType, root: [clip.width, clip.height], canvas: [bounds.width, bounds.height] }]
                : [];
            });
          });
          return {
            documentWidth: document.documentElement.scrollWidth,
            viewportWidth: innerWidth,
            rootWidth: root?.getBoundingClientRect().width,
            painted,
            visibleCells: host.querySelectorAll('tbody td').length,
            controls: host.querySelectorAll('button, input, [role="slider"]').length,
            escapedLabels,
            canvasOverflow: [...new Map(canvasOverflow.map((issue) => [JSON.stringify(issue), issue] as const)).values()],
            geometryIssues: (window as unknown as { __geometryIssues: string[] }).__geometryIssues,
            report: window.__grapheinChart?.report() ?? window.__grapheinDashboard?.report(),
          };
        });
        expect(facts.documentWidth, 'no accidental page-level horizontal overflow').toBeLessThanOrEqual(facts.viewportWidth + 1);
        expect(facts.geometryIssues).toEqual([]);
        expect(facts.canvasOverflow, 'a padded card must not crop an oversized rendering layer').toEqual([]);
        expect(facts.escapedLabels, 'fitted text must stay in the visual; intentional scrolling is checked separately').toEqual([]);
        if (fixture.kind !== 'dashboard') expect(facts.rootWidth).toBeCloseTo(size.width, 0);
        if (fixture.kind === 'canvas') expect(facts.painted, 'independent marks-canvas pixels').toBeGreaterThan(20);
        if (fixture.kind === 'table') expect(facts.visibleCells, 'real DOM data cells').toBeGreaterThan(0);
        if (fixture.kind === 'control') expect(facts.controls, 'real focusable controls').toBeGreaterThan(0);
        expect(facts.report?.evidence?.coverage.marks, 'renderer-supplied evidence is required, not inferred input counts').toBe('complete');
        expect(facts.report?.evidence?.marks.visible).toBeGreaterThan(0);
        if (fixture.kind !== 'dashboard') expect(facts.report?.evidence?.data.inputRows).toBe(fixture.rows);
        const evidence = facts.report?.evidence;
        if (evidence?.coverage.data === 'complete' && evidence.data.representation === 'rows') {
          expect(evidence.data.representedRows! + evidence.data.omittedRows! + (evidence.data.deferredRows ?? 0)).toBe(evidence.data.inputRows);
        }
        if (fixture.id === 'table-order-health' && fixture.dataCase === 'dense-1k') {
          expect(evidence?.data.deferredRows, 'scrollable rows are deferred, not discarded').toBeGreaterThan(0);
          expect(evidence?.data.omittedRows).toBe(0);
        }
        expect(facts.report?.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      });
    }
    expect(errors).toEqual([]);
  });
}

test('@behavior invalid fixture is explained without rendering', async ({ page }) => {
  await ready(page, 'bar-quarter-region', 'invalid-config');
  await expect(page.locator('[data-visual-case]')).toHaveAttribute('data-validation', 'invalid');
  await expect(page.locator('.graphein-root')).toHaveCount(0);
  await expect(page.locator('[data-visual-case]')).toContainText('data');
});

test('@behavior unusable numeric input is diagnosed rather than converted to zero', async ({ page }) => {
  await ready(page, 'bar-quarter-region', 'all-unusable');
  const report = await page.evaluate(() => window.__grapheinChart!.report());
  expect(report.markCount, 'the compatibility count is not proof of painting').toBe(3);
  expect(report.evidence?.marks.visible).toBe(0);
  expect(report.evidence?.data.omittedRows).toBe(3);
  expect(report.ok).toBe(false);
  expect(report.diagnostics.map(({ code }) => code)).toContain('no-visible-marks');
  expect(await page.evaluate(() => window.__grapheinEffectiveSpec?.data?.map((row) => row.sales))).toEqual(['not-a-number', 'not-a-number', 'not-a-number']);
});
