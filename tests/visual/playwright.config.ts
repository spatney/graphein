import { defineConfig } from '@playwright/test';
import { PIXEL_TOLERANCE } from './comparison';

if (process.platform !== 'linux' && process.argv.some((argument) => argument === '-u' || argument.startsWith('--update-snapshots'))) {
  throw new Error('Canonical snapshots must only be updated in the pinned Linux Playwright image. Use test:behavior on Windows/macOS.');
}

const port = Number(process.env.GRAPHEIN_VISUAL_PORT ?? 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('GRAPHEIN_VISUAL_PORT must be a TCP port from 1 to 65535.');
}
const baseURL = process.env.GRAPHEIN_GALLERY ?? `http://127.0.0.1:${port}`;
const galleryCommand = `npm run ${process.env.CI ? 'preview' : 'dev'} --workspace @graphein/gallery -- --host 127.0.0.1 --port ${port}`;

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
      ...PIXEL_TOLERANCE,
      scale: 'device',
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
