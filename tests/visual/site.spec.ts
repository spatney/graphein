import { expect, test, type Page } from '@playwright/test';

/** Everything a reader can do on the site itself. The charts are tested in the other files. */

const ROUTES = [
  '/',
  '/?for=compare&with=labels',
  '/charts/bar-quarter-region',
  '/charts/dashboard-sales',
  '/charts/table-order-health',
  '/edit',
  '/guides',
  '/guides/get-started',
  '/guides/dashboards',
  '/guides/tutorial/tidy-data',
  '/reference',
  '/reference/bar',
  '/reference/common/legend.position',
  '/reference/functions',
  '/reference/report',
  '/reference/theme',
  '/reference?q=cornerRadius',
  '/agents',
  '/no-such-page',
];

const copied = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const stage = (page: Page) => page.locator('[data-stage]');
const tryWith = (page: Page) => page.getByRole('group', { name: 'Try the chart with' });
const editor = (page: Page) => page.getByRole('textbox', { name: /as JSON$/ });
const status = (page: Page) => page.getByRole('button', { name: /Open the Report/ });

async function open(page: Page, route: string) {
  // Going from one hash to another is not a load, and these tests want a fresh page.
  await page.goto('about:blank');
  await page.goto(`/#${route}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

/** Presses a button such as "Copy link" and returns what it put on the clipboard. */
async function copy(page: Page, name: string) {
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await page.getByRole('button', { name, exact: true }).click();
  await expect.poll(() => copied(page)).not.toBe('');
  return copied(page);
}

const copySpec = async (page: Page) => JSON.parse(await copy(page, 'Copy spec'));

async function paste(page: Page, text: string) {
  await page.evaluate((value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', value);
    document.querySelector('main')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, text);
}

test.use({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { __GRAPHEIN_DISABLE_ANIM: true }));
});

test.describe('gallery', () => {
  test('@behavior shows every chart type, and draws only what is near the screen', async ({ page }) => {
    const { CHART_TYPES } = await import('../../packages/core/src/spec/types');
    await open(page, '/');
    const frames = page.locator('.frame');
    await expect(frames.first()).toBeVisible();
    const types = await frames.locator('p').allTextContents();
    expect([...new Set(types)].sort()).toEqual([...CHART_TYPES, 'dashboard'].sort());

    const pictures = page.locator('.frame [data-thumb] svg');
    await expect(pictures.first()).toBeVisible();
    await page.waitForTimeout(1500);
    expect(await pictures.count()).toBeLessThan(types.length / 3);
    await expect(page.locator('.frame .graphein-root')).toHaveCount(0);

    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await expect(frames.last().locator('[data-thumb] svg')).toBeVisible();
    await expect(frames.first().locator('[data-thumb] svg')).toHaveCount(0);
  });

  test('@behavior filters and search combine, count, live in the address, and lead back', async ({ page }) => {
    await open(page, '/');
    const rail = page.getByRole('complementary', { name: 'Filter the examples' });
    const comparison = rail.getByRole('button', { name: /^Comparison/ });
    const promised = Number(await comparison.locator('span').last().innerText());
    await comparison.click();
    await expect(page.locator('.frame')).toHaveCount(promised);

    const labels = rail.getByRole('button', { name: /^Value labels/ });
    // Knowing what an example uses takes reading its spec, which happens in spare moments.
    await expect(labels.locator('span').last()).toHaveText(/\d/);
    const both = Number(await labels.locator('span').last().innerText());
    expect(both).toBeLessThan(promised);
    await labels.click();
    await expect(page.locator('.frame')).toHaveCount(both);
    await expect(page).toHaveURL(/for=compare&with=labels/);

    await rail.getByRole('searchbox').fill('ranked');
    await expect(page.locator('.frame h3').first()).toHaveText('Ranked, with values');
    await page.reload();
    await expect(rail.getByRole('searchbox')).toHaveValue('ranked');
    await expect(comparison).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.frame h3').first()).toHaveText('Ranked, with values');

    await rail.getByRole('searchbox').fill('no such chart');
    await expect(page.locator('.frame')).toHaveCount(0);
    await page.getByRole('button', { name: 'Clear the search' }).click();
    await expect(page.locator('.frame')).toHaveCount(both);
    await page.getByRole('button', { name: 'Clear all' }).press('Enter');
    await expect(page).toHaveURL(/#\/$/);
    // The button is gone, and the Tab key goes on to the examples.
    await expect(page.getByRole('region', { name: 'Examples' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('.frame').first().getByRole('link')).toBeFocused();
  });

  test('@behavior a new selection starts at its first example', async ({ page }) => {
    await open(page, '/?for=compare');
    const introduction = page.getByRole('heading', { level: 1 });
    const first = page.locator('.frame').first();
    await expect(first).toBeInViewport({ ratio: 0.9 });
    await expect(introduction).not.toBeInViewport();

    await page.getByRole('button', { name: 'Remove Comparison' }).click();
    await page.mouse.move(900, 500);
    await page.mouse.wheel(0, 4000);
    await expect(first).not.toBeInViewport();
    await page.getByRole('complementary', { name: 'Filter the examples' }).getByRole('button', { name: /^A single number/ }).click();
    await expect(first).toBeInViewport({ ratio: 0.9 });
    await expect(introduction).not.toBeInViewport();

    // Coming back is not a new selection: it leads to where the reader was.
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(introduction).toBeInViewport();
    await first.getByRole('link').click();
    await expect(page).toHaveURL(/charts/);
    await page.goBack();
    await expect(first).toBeVisible();
    await expect(introduction).toBeInViewport();
  });

  test('@behavior an example comes alive under the pointer without taking the wheel', async ({ page }) => {
    await open(page, '/?q=zoom');
    const frame = page.locator('.frame', { hasText: 'Zoom into 60 days' });
    await frame.scrollIntoViewIfNeeded();
    await frame.hover();
    await expect(frame.locator('.graphein-root')).toHaveCount(1);
    await open(page, '/');
    await page.locator('.frame', { hasText: 'Ranked, with values' }).hover();
    await expect(page.locator('.frame .graphein-root')).toHaveCount(1);
    await page.mouse.wheel(0, 600);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(300);
    await page.getByRole('link', { name: 'Graphein, gallery' }).hover();
    await expect(page.locator('.frame .graphein-root')).toHaveCount(0);
  });

  test('@behavior a whole page is laid out at its own size and shown smaller', async ({ page }) => {
    await open(page, '/?type=dashboard');
    for (const name of ['Filters, figures and charts', 'Overview and detail']) {
      const frame = page.locator('.frame', { hasText: name });
      await expect(frame.locator('[data-thumb] svg')).toHaveAttribute('viewBox', /^0 0 800 /);
      await frame.hover();
      const live = frame.locator('.frame-live > *');
      await expect(live).toBeVisible();
      const { natural, shown, room } = await live.evaluate((element: HTMLElement) => ({
        natural: { width: element.offsetWidth, height: element.offsetHeight },
        shown: element.getBoundingClientRect().toJSON(),
        room: element.closest('.frame-chart')!.getBoundingClientRect().toJSON(),
      }));
      expect(natural.width).toBe(800);
      expect(natural.height).toBeGreaterThan(560);
      expect(shown.width).toBeLessThanOrEqual(room.width + 1);
      expect(shown.bottom).toBeLessThanOrEqual(room.bottom + 1);
    }
  });

  test('@behavior values in the spec at the top change the chart beside it', async ({ page }) => {
    await open(page, '/');
    const intro = page.getByRole('region', { name: 'Introduction' });
    await expect(intro.locator('[data-graphein-type="bar"]')).toHaveCount(1);
    await intro.getByRole('button', { name: /^type is "bar"/ }).focus();
    for (const type of ['line', 'area', 'radar', 'bar']) {
      await page.keyboard.press('Enter');
      await expect(intro.locator(`[data-graphein-type="${type}"]`)).toHaveCount(1);
      await expect(intro.getByRole('status').last()).toHaveText(`type is now "${type}"`);
    }
  });

  test('@behavior the keyboard alone leads from the gallery to a copied spec', async ({ page }) => {
    await open(page, '/');
    await expect(page.locator('.frame').first()).toBeVisible();
    const tabTo = async (wanted: string) => {
      for (let i = 0; i < 80; i++) {
        await page.keyboard.press('Tab');
        const name = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '');
        if (name.startsWith(wanted)) return;
      }
      throw new Error(`Tab never reached “${wanted}”`);
    };
    await tabTo('Skip to content');
    await page.keyboard.press('Enter');
    await tabTo('Ranked, with values');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ranked, with values');
    await tabTo('Copy spec');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Copied spec' })).toHaveCount(1);
    expect(JSON.parse(await copied(page)).type).toBe('bar');

    await page.goBack();
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe('Ranked, with values');
  });
});

test.describe('editor', () => {
  test('@behavior story copy preserves complete data and the effective theme', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await open(page, '/charts/bar-quarter-region');
    const spec = await copySpec(page);
    expect(spec.type).toBe('bar');
    expect(spec.theme).toBe('dark');
    expect(spec.data).toHaveLength(16);
    expect(spec.data.every((row: unknown) => row !== null && typeof row === 'object')).toBe(true);
  });

  test('@behavior sizes, awkward data, profile and presentation passes; the copy is what is on the stage', async ({ page }) => {
    await open(page, '/charts/bar-quarter-region');
    await tryWith(page).getByLabel('Data').selectOption('null-values');
    await tryWith(page).getByLabel('Size').selectOption('card');
    await tryWith(page).getByLabel('Dark').check();
    const box = await stage(page).boundingBox();
    expect(box?.width).toBe(380);
    expect(box?.height).toBe(260);

    const spec = await copySpec(page);
    expect(spec.theme).toBe('dark');
    expect(spec.data).toHaveLength(16);
    expect(spec.data.at(-1).value).toBeNull();
    const shown = await stage(page).locator('.graphein-root').getAttribute('data-graphein-spec');
    const { data: _data, ...rest } = spec;
    expect(JSON.parse(shown!)).toEqual(rest);

    await status(page).click();
    const missing = spec.data.filter(({ value }: { value: unknown }) => value === null).length;
    await expect(page.getByRole('table', { name: 'Profile of the data' }).getByRole('row', { name: /^value/ })).toContainText(`quantitative${missing}`);
    await page.getByRole('button', { name: 'Look for better defaults' }).click();
    await expect(page.getByText(/render pass/)).toBeVisible();
    await expect(stage(page).locator('.graphein-root')).toHaveCount(1);

    await tryWith(page).getByLabel('Data').selectOption('');
    expect((await copySpec(page)).data.every(({ value }: { value: unknown }) => value !== null)).toBe(true);
  });

  test('@behavior every kind of awkward data draws or says why not', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await open(page, '/charts/line-regional-revenue');
    await expect(status(page)).toContainText('drawn');
    const options = await tryWith(page).getByLabel('Data').locator('option').evaluateAll((all) => all.map((option) => (option as HTMLOptionElement).value));
    expect(options.length).toBeGreaterThan(8);
    for (const option of options) {
      await tryWith(page).getByLabel('Data').selectOption(option);
      await expect(status(page)).toContainText(/drawn|to check/);
    }
    expect(errors).toEqual([]);
  });

  test('@behavior a broken spec is explained while the last good chart stays', async ({ page }) => {
    await open(page, '/edit');
    await editor(page).fill(JSON.stringify({ type: 'bar', data: [], encoding: { x: { field: 'region' } } }));
    const problems = page.getByRole('region', { name: 'Problems in the spec' });
    await expect(problems).toContainText('encoding.y');
    await expect(status(page)).toContainText('Showing the last version that worked');
    await expect(stage(page).locator('.graphein-root')).toHaveCount(1);
    await page.getByRole('button', { name: /^Resize the chart/ }).press('ArrowUp');
    await expect(problems).toContainText('encoding.y');

    await editor(page).fill('{ "type": "bar", ');
    await expect(problems).toContainText('This { is never closed.');
    await expect(stage(page).locator('.graphein-root')).toHaveCount(1);

    // Opened by its link, the same spec has no earlier version to show.
    await editor(page).fill(JSON.stringify({ type: 'bar', data: 'not-an-array', encoding: { x: { field: 'region' }, y: { field: 'sales' } } }));
    await expect(problems).toContainText('data');
    await expect(page).toHaveURL(/spec=/);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'This spec can’t be drawn yet' })).toBeVisible();
    await expect(page.locator('main')).toContainText('"data" must be an array');
    await expect(page.locator('main .graphein-root')).toHaveCount(0);
  });

  test('@behavior completion offers the columns of the data', async ({ page }) => {
    await open(page, '/charts/bar-ranked-labels');
    const options = page.getByRole('listbox').getByRole('option');
    const accept = async (name: RegExp) => {
      await expect(options.filter({ hasText: name })).toBeVisible();
      // The list ignores Enter for a moment after it opens, so that nobody picks from it by accident.
      await page.waitForTimeout(120);
      await page.keyboard.press('Enter');
    };
    await page.locator('.cm-line', { hasText: '"y": {' }).getByText('"tickets"', { exact: true }).dblclick();
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Control+Space');
    await expect(options.filter({ hasText: /^team/ })).toBeVisible();
    await page.keyboard.type('tick');
    await expect(options).toHaveCount(1);
    await accept(/^tickets/);
    expect((await copySpec(page)).encoding.y.field).toBe('tickets');

    // A new property opens the list of what can go into it.
    await page.locator('.cm-line', { hasText: '"orientation"' }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('"legend');
    await accept(/^legend/);
    await page.keyboard.type('"pos');
    await accept(/^position/);
    await expect(options.filter({ hasText: /^top/ })).toBeVisible();
    await page.keyboard.type('bot');
    await expect(options).toHaveCount(1);
    await accept(/^bottom/);
    expect((await copySpec(page)).legend).toEqual({ position: 'bottom' });
  });

  test('@behavior pasted specs can be mended one by one or all at once', async ({ page }) => {
    await open(page, '/edit');
    await expect(editor(page)).toBeVisible();
    const draft = `Here you go:\n\n\`\`\`ts\nconst spec: ChartSpec = {\n  type: 'barr', // bars\n  data: [{ month: 'Jan', sales: 3_000 }, { month: 'Feb', sales: 5200 }],\n  encoding: { x: { field: 'month' }, y: { field: 'sale' } },\n  cornerRadus: 6,\n};\nrender('#app', spec);\n\`\`\``;
    await paste(page, draft);
    const problems = page.getByRole('region', { name: 'Problems in the spec' });
    await problems.getByRole('button', { name: 'Change to "bar"' }).press('Enter');
    await expect(stage(page).locator('[data-graphein-type="bar"]')).toHaveCount(1);
    // The button is gone, and the keyboard is on what is left to fix.
    await page.keyboard.press('Tab');
    await expect(problems.getByRole('button', { name: 'Change to "sales"' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(problems.getByRole('listitem')).toHaveCount(1);
    expect(await copySpec(page)).toMatchObject({ type: 'bar', encoding: { y: { field: 'sales' } }, cornerRadus: 6 });

    // Pasted over the text in the editor, it is read just the same.
    await page.evaluate((text) => navigator.clipboard.writeText(text), draft);
    await editor(page).click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+v');
    await problems.getByRole('button', { name: 'Fix all 3' }).press('Enter');
    await expect(problems).toHaveCount(0);
    await expect(page.getByRole('tabpanel')).toBeFocused();
    expect(await copySpec(page)).toEqual({
      type: 'bar',
      data: [{ month: 'Jan', sales: 3000 }, { month: 'Feb', sales: 5200 }],
      encoding: { x: { field: 'month' }, y: { field: 'sales' } },
      cornerRadius: 6,
    });
  });

  test('@behavior a control changes its part of an edited spec, and Reset undoes everything', async ({ page }) => {
    await open(page, '/charts/bar-ranked-labels');
    const original = await copySpec(page);
    const controls = page.getByRole('group', { name: 'Controls for this example' });
    await editor(page).fill(JSON.stringify({ ...original, title: 'Edited by hand', labels: { format: '.0f' } }));
    await controls.getByLabel('Order').selectOption('ascending');
    const changed = await copySpec(page);
    expect(changed).toEqual({ ...original, title: 'Edited by hand', labels: { format: '.0f' }, sort: 'ascending' });
    // The label settings were written by hand, so the switch for them leaves them alone.
    await controls.getByLabel('Values').uncheck();
    expect((await copySpec(page)).labels).toEqual({ format: '.0f' });
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    expect(await copySpec(page)).toEqual(original);
    await expect(controls.getByLabel('Order')).toHaveValue('descending');
  });

  test('@behavior a link carries the edited spec, controls, size and theme', async ({ page, context }) => {
    await open(page, '/charts/bar-ranked-labels');
    await page.getByRole('group', { name: 'Controls for this example' }).getByLabel('Order').selectOption('ascending');
    await tryWith(page).getByLabel('Size').selectOption('phone');
    await tryWith(page).getByLabel('Dark').check();
    const before = await copySpec(page);
    await editor(page).fill(JSON.stringify({ ...before, title: 'Shared — größer', cornerRadius: 9 }));
    const edited = await copySpec(page);
    const link = await copy(page, 'Copy link');
    expect(link.length).toBeLessThan(1000);

    const other = await context.newPage();
    await other.goto(link);
    await expect(tryWith(other).getByLabel('Size')).toHaveValue('phone');
    await expect(other.getByRole('group', { name: 'Controls for this example' }).getByLabel('Order')).toHaveValue('ascending');
    expect(await copySpec(other)).toEqual(edited);
    expect(edited).toMatchObject({ theme: 'dark', sort: 'ascending', title: 'Shared — größer', cornerRadius: 9 });
    await other.close();

    // A reload keeps the work as well.
    await page.reload();
    await expect(tryWith(page).getByLabel('Size')).toHaveValue('phone');
    expect(await copySpec(page)).toEqual(edited);
  });

  test('@behavior a spec too long for a link is offered as a file instead', async ({ page }) => {
    await open(page, '/edit');
    await expect(status(page)).toContainText('drawn');
    const data = Array.from({ length: 4000 }, (_, i) => ({ id: `row-${(i * 7919) % 104729}`, value: Math.sin(i) * 1000 }));
    await paste(page, JSON.stringify({ type: 'histogram', data, encoding: { x: { field: 'value' } } }));
    await expect(stage(page).locator('[data-graphein-type="histogram"]')).toHaveCount(1);
    await page.getByRole('button', { name: 'Copy link', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Too long for a link' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Copy spec' }).click();
    expect(JSON.parse(await copied(page)).data).toHaveLength(4000);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('@behavior rows can be pasted, and a chart that no longer fits is replaced', async ({ page }) => {
    await open(page, '/charts/bar-ranked-labels');
    await page.getByRole('tab', { name: 'Data' }).click();
    await page.getByRole('button', { name: 'Use other data' }).click();
    const box = page.getByRole('textbox', { name: /^Paste rows/ });
    await box.fill('team,tickets\nA,12\nB,30');
    await page.getByRole('button', { name: 'Use these rows' }).click();
    expect((await copySpec(page)).data).toEqual([{ team: 'A', tickets: 12 }, { team: 'B', tickets: 30 }]);

    await page.getByRole('button', { name: 'Use other data' }).click();
    await box.fill('day\tvisits\n2025-01-01\t5\n2025-01-02\t9\n2025-01-03\t7');
    await expect(page.locator('main')).toContainText('The chart looks for team, tickets');
    await page.getByRole('button', { name: 'Line chart' }).click();
    expect(await copySpec(page)).toMatchObject({ type: 'line', encoding: { x: { field: 'day' }, y: { field: 'visits' } } });
  });

  test('@behavior a table pasted anywhere becomes a page of connected views', async ({ page }) => {
    await open(page, '/edit');
    await expect(status(page)).toContainText('drawn');
    const rows = Array.from({ length: 60 }, (_, i) => [
      `${String(1 + (i % 28)).padStart(2, '0')}.0${1 + (i % 6)}.2025`, ['North', 'South', 'West'][(i * 5) % 7 % 3], ['Desk', 'Lamp'][i % 2], `1.${100 + i * 7},50 €`,
    ].join(';'));
    await paste(page, ['Order Date;Region;Product;Amount', ...rows].join('\n'));
    const panel = page.getByRole('tabpanel', { name: 'Data' });
    await expect(panel).toContainText('60 rows with Order Date, Region, Product, Amount.');
    await panel.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await expect(stage(page).locator('[data-graphein-type="dashboard"]')).toHaveCount(1);
    await expect(status(page)).toContainText('views drawn');
    const spec = await copySpec(page);
    expect(spec.data).toHaveLength(60);
    expect(spec.views.map(({ id }: { id: string }) => id)).toEqual(expect.arrayContaining(['filter-Region', 'total-Amount', 'trend', 'rows']));

    // A word is not a table, and leaves everything as it is.
    await paste(page, 'Region');
    expect(await copySpec(page)).toEqual(spec);
  });

  test('@behavior dashboards open, connect, and copy with their data', async ({ page }) => {
    await open(page, '/charts/dashboard-sales');
    await expect(stage(page).locator('[data-graphein-type="dashboard"]')).toHaveCount(1);
    await expect(status(page)).toContainText('6 views drawn');
    expect((await copySpec(page)).data.length).toBeGreaterThan(10);

    // Test fixtures have addresses too.
    await open(page, '/charts/dashboard-stress-six-view-sidebar-empty');
    const empty = await copySpec(page);
    expect(empty.type).toBe('dashboard');
    expect(empty.data).toEqual([]);
    expect(empty.views.find((view: { id: string }) => view.id === 'total').spec.value).toBe(0);
  });

  test('@behavior pictures, rows and code can be taken away', async ({ page }) => {
    await open(page, '/charts/dashboard-overview-detail');
    await expect(status(page)).toContainText('drawn');
    for (const [name, ending, start] of [['PNG', 'png', '\x89PNG'], ['SVG', 'svg', '<svg'], ['CSV', 'csv', 'day,orders'], ['spec', 'json', '{']] as const) {
      await page.getByRole('button', { name: 'Download, or copy as code' }).click();
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: `Download ${name}` }).click()]);
      expect(download.suggestedFilename()).toBe(`dashboard-overview-detail.${ending}`);
      const chunks: Buffer[] = [];
      for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
      expect(Buffer.concat(chunks).subarray(0, start.length).toString('latin1')).toBe(start);
    }
    await page.getByRole('button', { name: 'Download, or copy as code' }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect.poll(() => copied(page)).toContain("import { Dashboard } from '@graphein/react'");
  });

  test('@behavior the divider moves with the keyboard and is remembered', async ({ page }) => {
    await open(page, '/charts/bar-ranked-labels');
    const divider = page.getByRole('separator', { name: 'Divide the space between chart and spec' });
    const before = Number(await divider.getAttribute('aria-valuenow'));
    await divider.focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await expect(divider).toHaveAttribute('aria-valuenow', String(before - 4));
    await page.reload();
    await expect(divider).toHaveAttribute('aria-valuenow', String(before - 4));
  });
});

test.describe('guides, reference and agents', () => {
  test('@behavior a chapter notices when its task is done and remembers it', async ({ page }) => {
    await open(page, '/guides/tutorial/one-rule');
    await expect(editor(page)).toContainText('"bar"');
    await editor(page).fill((await editor(page).innerText()).replace('"bar"', '"line"'));
    await expect(page.getByText('Done. That is what the chart needed.')).toBeVisible();
    await page.getByRole('link', { name: 'Next: Tidy data and series' }).click();
    await page.getByRole('button', { name: 'Show the answer' }).click();
    await expect(page.getByText('Done. That is what the chart needed.')).toBeVisible();
    await open(page, '/guides');
    await expect(page.getByText('2 of 14 done.')).toBeVisible();
    await page.getByRole('button', { name: 'Start over' }).click();
    await expect(page.getByText('2 of 14 done.')).toHaveCount(0);
  });

  test('@behavior examples in guides and the reference open in the editor', async ({ page }) => {
    await open(page, '/guides/labels-ranges');
    await page.getByRole('link', { name: 'Open in the editor' }).first().click();
    await expect(page).toHaveURL(/charts\/guide-ranked-labels/);
    await expect(stage(page).locator('.graphein-root')).toHaveCount(1);
    await open(page, '/reference/violin');
    await page.getByRole('link', { name: 'Open this example' }).click();
    await expect(stage(page).locator('[data-graphein-type="violin"]')).toHaveCount(1);
  });

  test('@behavior the reference finds an option everywhere and links to it', async ({ page }) => {
    await open(page, '/reference');
    await page.getByRole('searchbox', { name: 'Search every option' }).fill('cornerRadius');
    const results = page.getByRole('article').getByRole('listitem');
    for (const type of ['Bar chart', 'Combo chart', 'Gantt chart', 'Histogram', 'Waterfall chart']) await expect(results.filter({ hasText: type })).not.toHaveCount(0);
    await results.filter({ hasText: 'Gantt chart' }).getByRole('link', { name: 'Gantt chart' }).click();
    await expect(page).toHaveURL(/reference\/gantt\/cornerRadius/);
    await expect(page.locator('[data-active]')).toContainText('Bar corner radius');

    // What is explained elsewhere, or folded away, opens by its address as well.
    await open(page, '/reference/line/legend.position');
    await expect(page).toHaveURL(/reference\/common\/legend\.position/);
    await expect(page.locator('[data-active]').last()).toBeInViewport();
    await expect(page.locator('[data-active]').last()).toContainText('"bottom"');
  });

  for (const hosted of [false, true]) {
    test(`@behavior every tool runs ${hosted ? 'in the page when there is no server' : 'on the development server'}`, async ({ page }) => {
      if (hosted) {
        await page.route('**/api/**', (route) => route.abort());
        await page.route('**/*', (route) => (route.request().method() === 'HEAD' ? route.fulfill({ status: 200 }) : route.fallback()));
      }
      const { MCP_TOOL_METADATA } = await import('../../packages/mcp/src/toolMetadata');
      await open(page, '/agents');
      const output = page.getByRole('region', { name: 'Output' });
      for (const { name } of MCP_TOOL_METADATA) {
        await page.locator('.console-tool', { hasText: name }).click();
        await expect(output).toContainText(hosted ? 'ran in your browser' : 'Run by the graphein-mcp package on this server');
        await expect(output).not.toContainText('did not answer');
      }
      await page.locator('.console-tool', { hasText: 'render_chart' }).click();
      await expect(output.getByRole('img')).toBeVisible();
      await expect(output.getByRole('list', { name: 'Repairs' }).getByRole('listitem')).toHaveCount(2);
      await editor(page).fill(JSON.stringify({ spec: { type: 'pie', data: [{ a: 'x', b: 1 }, { a: 'y', b: 2 }], encoding: { theta: { field: 'b' }, color: { field: 'a' } } } }));
      await page.getByRole('button', { name: 'Run render_chart' }).click();
      await expect(output).toContainText('2 slices drawn');
      await page.getByRole('tab', { name: 'Call' }).click();
      await expect(output).toContainText('tools/call');
      await expect(page.getByRole('figure').getByRole('img').last()).toBeVisible();
    });
  }
});

test.describe('site', () => {
  test('@behavior no page is wider than a phone, breaks, or lacks a heading', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    for (const route of ROUTES) {
      await test.step(route, async () => {
        await open(page, route);
        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
        await page.waitForTimeout(600);
        const facts = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - innerWidth,
          unnamed: [...document.querySelectorAll('button, a[href], input, select, textarea')]
            .filter((element) => {
              const field = element as HTMLInputElement;
              return !(element.getAttribute('aria-label') || element.textContent?.trim() || element.getAttribute('title') || field.labels?.length || element.closest('[aria-hidden]'));
            })
            .map((element) => element.outerHTML.slice(0, 120)),
        }));
        expect(facts.overflow, 'page-level horizontal overflow').toBeLessThanOrEqual(0);
        expect(facts.unnamed, 'controls without a name').toEqual([]);
      });
    }
    expect(errors).toEqual([]);
  });

  test('@behavior the menu on a phone leads everywhere', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '/');
    for (const [name, heading] of [['Editor', 'Your own spec'], ['Guides', 'Guides'], ['Reference', 'Reference'], ['Agents', 'Agents'], ['Gallery', 'Graphein']]) {
      await page.getByRole('button', { name: 'Open the menu' }).click();
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
      await expect(page.getByRole('button', { name: 'Open the menu' })).toHaveAttribute('aria-expanded', 'false');
    }
  });

  test('@behavior addresses from before still lead somewhere sensible', async ({ page }) => {
    for (const [from, to] of [
      ['/charts', /#\/$/],
      ['/playground', /#\/edit/],
      ['/agent-apis', /#\/reference$/],
      ['/mcp', /#\/agents$/],
      ['/ssr', /#\/agents$/],
      ['/packages', /#\/guides\/get-started$/],
      ['/react', /#\/guides\/get-started$/],
      ['/learn', /#\/guides$/],
      ['/learn/faceting', /#\/guides\/tutorial\/faceting$/],
      ['/guides/labels-ranges', /#\/guides\/labels-ranges$/],
    ] as const) {
      await open(page, from);
      await expect(page).toHaveURL(to);
    }
  });

  test('@behavior search finds examples, guides and options from anywhere', async ({ page }) => {
    await open(page, '/guides');
    await page.keyboard.press('/');
    const field = page.getByRole('combobox', { name: 'Search examples, guides and options' });
    await expect(field).toBeFocused();
    await field.fill('sankey');
    await expect(page.getByRole('option', { name: /Sources to uses/ })).toBeVisible();
    await field.fill('hachureAngle');
    await expect(page.getByRole('option').first()).toContainText('sketch.hachureAngle');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/reference\/common\/sketch\.hachureAngle/);
    await expect(page.getByRole('dialog', { name: 'Search' })).toBeHidden();
    await page.keyboard.press('Control+k');
    await expect(field).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(field).toBeHidden();
  });
});
