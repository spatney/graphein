import { defineConfig } from '@playwright/test';

const port = 4317;
const baseURL = process.env.GRAPHEIN_GALLERY ?? `http://127.0.0.1:${port}`;
const galleryCommand = process.env.CI
  ? 'npm run preview --workspace @graphein/gallery -- --host 127.0.0.1'
  : 'npm run dev --workspace @graphein/gallery -- --host 127.0.0.1';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  outputDir: 'test-results',
  snapshotPathTemplate: '{testDir}/__shots__/{arg}{ext}',
  fullyParallel: false,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  timeout: 300_000,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  expect: {
    timeout: 10_000,
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      maxDiffPixelRatio: 0.003,
      scale: 'device',
      threshold: 0.2,
    },
  },
  use: {
    baseURL,
    viewport: { width: 860, height: 500 },
    deviceScaleFactor: 2,
    colorScheme: 'light',
    trace: 'retain-on-failure',
  },
  webServer: process.env.GRAPHEIN_GALLERY
    ? undefined
    : {
        command: galleryCommand,
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
