// @ts-check
/**
 * Sync committed public VERSION constants from each package's package.json.
 *
 * Runtime packages expose plain string constants (no package.json import), so
 * build/prepack rewrites only the VERSION line in the package entry point.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const coreRoot = resolve(here, '..');
const repoRoot = resolve(coreRoot, '..', '..');

const entryByPackageName = new Map([
  ['graphein', ['src', 'index.ts']],
  ['@graphein/react', ['src', 'index.ts']],
  ['@graphein/node', ['src', 'index.ts']],
  ['graphein-mcp', ['src', 'create-server.ts']],
]);

function packageRoots() {
  if (process.argv.length > 2) {
    return process.argv.slice(2).map((arg) => resolve(process.cwd(), arg));
  }
  return [
    resolve(repoRoot, 'packages', 'core'),
    resolve(repoRoot, 'packages', 'react'),
    resolve(repoRoot, 'packages', 'node'),
    resolve(repoRoot, 'packages', 'mcp'),
  ];
}

for (const packageRoot of packageRoots()) {
  const pkgPath = resolve(packageRoot, 'package.json');
  if (!existsSync(pkgPath)) throw new Error(`No package.json found at ${pkgPath}`);
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const entryParts = entryByPackageName.get(pkg.name);
  if (!entryParts) throw new Error(`No VERSION sync entry configured for package "${pkg.name}".`);

  const entryPath = resolve(packageRoot, ...entryParts);
  const source = readFileSync(entryPath, 'utf8');
  const next = source.replace(
    /export const VERSION = '[^']+';/,
    `export const VERSION = '${pkg.version}';`,
  );
  if (next === source) continue;

  writeFileSync(entryPath, next);
  console.log(`Synced ${pkg.name} VERSION to ${pkg.version}.`);
}
