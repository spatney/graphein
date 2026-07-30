import { expect, test } from '@playwright/test';

const size = { w: 820, h: 460 };
const themes = ['light', 'dark'] as const;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    globalThis.__GRAPHEIN_DISABLE_ANIM = true;
  });
});

test('gallery shot registry matches visual baselines', async ({ page }) => {
  await page.goto(`/?shot=line-single&w=${size.w}&h=${size.h}&theme=light`, { waitUntil: 'load' });
  await page.waitForSelector('[data-shot-ready="true"]', { timeout: 15_000 });

  const shotIds = await page.evaluate(() => globalThis.__grapheinShotIds ?? []);
  expect(shotIds, 'gallery exposed shot ids').not.toHaveLength(0);

  await page.setViewportSize({ width: size.w + 40, height: size.h + 40 });

  for (const theme of themes) {
    for (const id of shotIds) {
      await test.step(`${id} ${theme}`, async () => {
        await page.goto(`/?shot=${id}&w=${size.w}&h=${size.h}&theme=${theme}`, {
          waitUntil: 'load',
        });
        await page.waitForSelector('[data-shot-ready="true"]', { timeout: 15_000 });
        await expect(page.locator('.shot-root > div')).toHaveScreenshot([`${id}__${theme}.png`]);
      });
    }
  }
});
