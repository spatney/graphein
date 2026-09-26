import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import expectedExports from './publicApi.exports.json';

const here = dirname(fileURLToPath(import.meta.url));
const coreRoot = resolve(here, '..');
const srcRoot = resolve(coreRoot, 'src');
// TypeScript reports forward-slash file names on every platform; compare normalized paths
// (case-insensitively on Windows) so this guard can never pass vacuously.
const normalizePath = (path: string): string => {
  const posix = path.replace(/\\/g, '/');
  return process.platform === 'win32' ? posix.toLowerCase() : posix;
};
const srcPrefix = `${normalizePath(srcRoot)}/`;

function parseProgram() {
  const configPath = ts.findConfigFile(coreRoot, ts.sys.fileExists, 'tsconfig.json');
  if (!configPath) throw new Error('Could not find packages/core/tsconfig.json.');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, coreRoot);
  return ts.createProgram(parsed.fileNames, parsed.options);
}

function isCoreSource(declaration: ts.Declaration): boolean {
  const file = normalizePath(declaration.getSourceFile().fileName);
  return file.startsWith(srcPrefix) && !file.endsWith('.test.ts');
}

function exportedSymbols(checker: ts.TypeChecker, source: ts.SourceFile): ts.Symbol[] {
  const moduleSymbol = checker.getSymbolAtLocation(source);
  if (!moduleSymbol) throw new Error('Could not resolve src/index.ts as a module.');
  return checker.getExportsOfModule(moduleSymbol)
    .map((symbol) => (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol))
    .sort((a, b) => a.getName().localeCompare(b.getName()));
}

function symbolName(symbol: ts.Symbol): string {
  return symbol.getName().replace(/^".*"\./, '');
}

function declarationName(declaration: ts.Declaration): string | undefined {
  const name = (declaration as ts.Declaration & { name?: ts.Node }).name;
  if (!name || !ts.isIdentifier(name)) return undefined;
  return name.text;
}

function referencedSymbol(checker: ts.TypeChecker, node: ts.EntityName | ts.Expression): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  if (!symbol) return undefined;
  return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

function collectForgottenExports(
  checker: ts.TypeChecker,
  nameable: Set<string>,
  declarations: readonly ts.Declaration[],
): string[] {
  const queue = [...declarations];
  const seenDeclarations = new Set<ts.Declaration>();
  const missing = new Set<string>();

  const enqueueSymbol = (symbol: ts.Symbol | undefined) => {
    // Generic parameters (`T`, `K`…) are scoped to their declaration, not exportable names.
    if (!symbol || symbol.flags & ts.SymbolFlags.TypeParameter) return;
    for (const declaration of symbol.declarations ?? []) {
      if (!isCoreSource(declaration)) continue;
      const name = declarationName(declaration) ?? symbolName(symbol);
      if (!nameable.has(name)) missing.add(name);
      queue.push(declaration);
    }
  };

  while (queue.length) {
    const declaration = queue.pop()!;
    if (seenDeclarations.has(declaration)) continue;
    seenDeclarations.add(declaration);

    const visit = (node: ts.Node): void => {
      // Only signatures are public surface: skip implementation bodies, initializers and
      // non-public class members.
      if (isNonPublicMember(node)) return;
      if (ts.isTypeReferenceNode(node)) {
        enqueueSymbol(referencedSymbol(checker, node.typeName));
      } else if (ts.isExpressionWithTypeArguments(node)) {
        enqueueSymbol(referencedSymbol(checker, node.expression));
      } else if (ts.isTypeQueryNode(node)) {
        enqueueSymbol(referencedSymbol(checker, node.exprName));
      }
      if (ts.isFunctionLike(node)) {
        node.typeParameters?.forEach(visit);
        node.parameters.forEach(visit);
        if (node.type) visit(node.type);
        return;
      }
      if ((ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node)) && node.type) {
        visit(node.type);
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(declaration);
  }

  return [...missing].sort();
}

function isNonPublicMember(node: ts.Node): boolean {
  if (!ts.isClassElement(node)) return false;
  if (node.name && ts.isPrivateIdentifier(node.name)) return true;
  const flags = ts.getCombinedModifierFlags(node as ts.Declaration);
  return (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) !== 0;
}

describe('public API surface', () => {
  const program = parseProgram();
  const checker = program.getTypeChecker();
  const sourceAt = (name: string) => {
    const path = resolve(srcRoot, name);
    const source = program.getSourceFile(path);
    if (!source) throw new Error(`Could not read ${path}`);
    return source;
  };
  const exports = exportedSymbols(checker, sourceAt('index.ts'));
  const exportNames = exports.map(symbolName);
  // Advanced plumbing types may be reachable from public signatures (e.g. `ChartInstance.surface`)
  // as long as they can be named from the documented `graphein/internal` subpath.
  const internalNames = exportedSymbols(checker, sourceAt('internal.ts')).map(symbolName);

  it('matches the committed root export list', () => {
    expect(exportNames).toEqual(expectedExports);
  });

  it('does not expose signatures that reference unexported core types', () => {
    const nameable = new Set([...exportNames, ...internalNames]);
    const declarations = exports.flatMap((symbol) => symbol.declarations ?? []).filter(isCoreSource);
    expect(declarations.length).toBeGreaterThan(exportNames.length / 2);
    expect(collectForgottenExports(checker, nameable, declarations)).toEqual([]);
  });

  it('keeps the export snapshot sorted', () => {
    const snapshotPath = resolve(srcRoot, 'publicApi.exports.json');
    const parsed = JSON.parse(readFileSync(snapshotPath, 'utf8')) as string[];
    expect(parsed).toEqual([...parsed].sort((a, b) => a.localeCompare(b)));
  });
});
