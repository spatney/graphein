// @ts-check
/**
 * Sync the public `VERSION` constant from package.json before building.
 *
 * The runtime package must expose a plain string constant (no package.json
 * import), so this tiny generation step rewrites only the VERSION line in the
 * source entry point. The draft/version drift test guards the committed value.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const coreRoot = resolve(here, '..');
const pkg = JSON.parse(readFileSync(resolve(coreRoot, 'package.json'), 'utf8'));
const entryPath = resolve(coreRoot, 'src', 'index.ts');
const source = readFileSync(entryPath, 'utf8');
const next = source.replace(
  /export const VERSION = '[^']+';/,
  `export const VERSION = '${pkg.version}';`,
);

if (next !== source) {
  writeFileSync(entryPath, next);
  console.log(`Synced VERSION to ${pkg.version}.`);
}
