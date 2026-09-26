import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Legacy check commands delegate to the same enforced suite instead of drifting. */
export function runCheck(pattern) {
  const require = createRequire(import.meta.url);
  const metadata = require('@playwright/test/package.json');
  const bin = typeof metadata.bin === 'string' ? metadata.bin : metadata.bin.playwright;
  const cli = resolve(dirname(require.resolve('@playwright/test/package.json')), bin);
  const result = spawnSync(process.execPath, [
    cli, 'test', 'lifecycle.spec.ts', '--grep', pattern, ...process.argv.slice(2),
  ], { cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
