// @ts-check
import { build, context } from 'esbuild';
import { rmSync, readdirSync, statSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcRoot = resolve(root, 'src');
const distRoot = resolve(root, 'dist');

// Test-only modules live next to the code they exercise but must never ship.
const TEST_ONLY_DIRS = new Set([resolve(srcRoot, 'test'), resolve(srcRoot, 'runtime', 'contract')]);
const isTestOnlyFile = (name) =>
  name.endsWith('.test.ts') || name.endsWith('.budget.ts') || /^(stress|dashboardStress)\./.test(name);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (!TEST_ONLY_DIRS.has(full)) walk(full, out);
    } else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts') && !isTestOnlyFile(entry)) {
      out.push(full);
    }
  }
  return out;
}

function walkJs(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) walkJs(full, out);
    else if (entry.endsWith('.js')) out.push(full);
  }
  return out;
}

function walkDeclarations(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) walkDeclarations(full, out);
    else if (entry.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function toPosix(p) {
  return p.split(sep).join('/');
}

function resolveRelativeImport(outputFile, specifier) {
  if (!specifier.startsWith('.') || ['.js', '.mjs', '.cjs', '.json'].includes(extname(specifier))) return specifier;
  const sourceFile = resolve(srcRoot, relative(distRoot, outputFile)).replace(/\.d\.ts$/, '.ts').replace(/\.js$/, '.ts');
  const sourceDir = dirname(sourceFile);
  const target = resolve(sourceDir, specifier);
  if (existsSync(`${target}.ts`)) return `${specifier}.js`;
  if (existsSync(join(target, 'index.ts'))) return `${specifier.replace(/\/?$/, '')}/index.js`;
  return specifier;
}

function rewriteImports(file) {
  let text = readFileSync(file, 'utf8');
  text = text.replace(
    /(\bfrom\s*["'])(\.{1,2}\/[^"']+)(["'])/g,
    (_m, before, spec, after) => `${before}${resolveRelativeImport(file, spec)}${after}`,
  );
  text = text.replace(
    /(\bimport\s*\(\s*["'])(\.{1,2}\/[^"']+)(["']\s*\))/g,
    (_m, before, spec, after) => `${before}${resolveRelativeImport(file, spec)}${after}`,
  );
  writeFileSync(file, text);
}

const watch = process.argv.includes('--watch');
const entryPoints = walk(srcRoot);
/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints,
  outdir: distRoot,
  outbase: srcRoot,
  format: 'esm',
  platform: 'browser',
  target: 'es2021',
  bundle: false,
  sourcemap: true,
  logLevel: 'info',
  plugins: [
    {
      // esbuild keeps extensionless relative specifiers; Node ESM needs `.js`.
      name: 'rewrite-relative-imports',
      setup(pluginBuild) {
        pluginBuild.onEnd(() => {
          if (existsSync(distRoot)) for (const file of walkJs(distRoot)) rewriteImports(file);
        });
      },
    },
  ],
};

rmSync(distRoot, { recursive: true, force: true });
if (watch) {
  // Dev loop: JS only (new source files need a restart); run a full build for declarations.
  const ctx = await context(options);
  await ctx.watch();
  console.log('Watching src/ for changes…');
} else {
  await build(options);
  const tsc = spawnSync(
    process.execPath,
    [
      resolve(root, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'),
      '-p', 'tsconfig.build.json',
      '--emitDeclarationOnly', '--declaration', '--declarationMap', '--outDir', 'dist',
    ],
    { cwd: root, stdio: 'inherit' },
  );
  if (tsc.error) throw tsc.error;
  if (tsc.status !== 0) process.exit(tsc.status ?? 1);
  for (const file of walkDeclarations(distRoot)) rewriteImports(file);
  console.log(`Built ${entryPoints.length} ESM modules to ${toPosix(relative(root, distRoot))}.`);
}
