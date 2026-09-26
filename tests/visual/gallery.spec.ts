import { expect, test } from '@playwright/test';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PIXEL_TOLERANCE } from './comparison';

const size = { w: 820, h: 460 };
const themes = ['light', 'dark'] as const;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    globalThis.__GRAPHEIN_DISABLE_ANIM = true;
  });
});

test('@behavior gallery registry exactly matches committed baseline inventory', async ({ page }) => {
  await page.goto('/?shot=line-single&w=820&h=460&theme=light');
  await page.waitForSelector('[data-shot-ready="true"]');
  const ids = await page.evaluate(() => globalThis.__grapheinShotIds ?? []);
  const committed = readdirSync(fileURLToPath(new URL('./__shots__', import.meta.url))).filter((name) => /__(light|dark)\.png$/.test(name)).sort();
  expect(committed).toEqual(ids.flatMap((id) => themes.map((theme) => `${id}__${theme}.png`)).sort());
});

test('@canonical gallery shot registry matches visual baselines', async ({ page }) => {
  test.skip(process.platform !== 'linux', 'Canonical PNG comparisons use the pinned Linux Playwright image; run @behavior locally.');
  await page.goto(`/?shot=line-single&w=${size.w}&h=${size.h}&theme=light`, { waitUntil: 'load' });
  await page.waitForSelector('[data-shot-ready="true"]', { timeout: 15_000 });

  const shotIds = await page.evaluate(() => globalThis.__grapheinShotIds ?? []);
  await page.setViewportSize({ width: size.w + 40, height: size.h + 40 });

  for (const theme of themes) {
    for (const id of shotIds) {
      await test.step(`${id} ${theme}`, async () => {
        await page.goto(`/?shot=${id}&w=${size.w}&h=${size.h}&theme=${theme}`, {
          waitUntil: 'load',
        });
        await page.waitForSelector('[data-shot-ready="true"]', { timeout: 15_000 });
        const visual = page.locator('.shot-root > div');
        await expect(visual).toHaveAttribute('data-validation', 'valid');
        if (process.env.GRAPHEIN_VISUAL_REVIEW === '1') {
          const image = await visual.screenshot({ animations: 'disabled', caret: 'hide', scale: 'device' });
          expect.soft(image).toMatchSnapshot([`${id}__${theme}.png`], PIXEL_TOLERANCE);
        } else if (process.env.GRAPHEIN_VISUAL_REVIEW === 'stable') {
          await expect.soft(visual).toHaveScreenshot([`${id}__${theme}.png`]);
        } else {
          await expect(visual).toHaveScreenshot([`${id}__${theme}.png`]);
        }
      });
    }
  }
});
