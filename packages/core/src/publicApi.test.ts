import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import expectedExports from './publicApi.exports.json';

const here = dirname(fileURLToPath(import.meta.url));
const coreRoot = resolve(here, '..');
const srcRoot = resolve(coreRoot, 'src');

function parseProgram() {
  const configPath = ts.findConfigFile(coreRoot, ts.sys.fileExists, 'tsconfig.json');
  if (!configPath) throw new Error('Could not find packages/core/tsconfig.json.');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, coreRoot);
  return ts.createProgram(parsed.fileNames, parsed.options);
}

function isCoreSource(declaration: ts.Declaration): boolean {
  const file = declaration.getSourceFile().fileName;
  return file.startsWith(srcRoot + sep) && !file.endsWith('.test.ts');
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
  rootExports: Set<string>,
  declarations: readonly ts.Declaration[],
): string[] {
  const queue = [...declarations];
  const seenDeclarations = new Set<ts.Declaration>();
  const missing = new Set<string>();

  const enqueueSymbol = (symbol: ts.Symbol | undefined) => {
    if (!symbol) return;
    for (const declaration of symbol.declarations ?? []) {
      if (!isCoreSource(declaration)) continue;
      const name = declarationName(declaration) ?? symbolName(symbol);
      if (!rootExports.has(name)) missing.add(name);
      queue.push(declaration);
    }
  };

  while (queue.length) {
    const declaration = queue.pop()!;
    if (seenDeclarations.has(declaration)) continue;
    seenDeclarations.add(declaration);

    const visit = (node: ts.Node): void => {
      if (ts.isTypeReferenceNode(node)) {
        enqueueSymbol(referencedSymbol(checker, node.typeName));
      } else if (ts.isExpressionWithTypeArguments(node)) {
        enqueueSymbol(referencedSymbol(checker, node.expression));
      } else if (ts.isTypeQueryNode(node)) {
        enqueueSymbol(referencedSymbol(checker, node.exprName));
      }
      ts.forEachChild(node, visit);
    };
    visit(declaration);
  }

  return [...missing].sort();
}

describe('public API surface', () => {
  const program = parseProgram();
  const checker = program.getTypeChecker();
  const indexPath = resolve(srcRoot, 'index.ts');
  const index = program.getSourceFile(indexPath);
  if (!index) throw new Error(`Could not read ${indexPath}`);
  const exports = exportedSymbols(checker, index);
  const exportNames = exports.map(symbolName);

  it('matches the committed root export list', () => {
    expect(exportNames).toEqual(expectedExports);
  });

  it('does not expose signatures that reference forgotten core types', () => {
    const rootExports = new Set(exportNames);
    const declarations = exports.flatMap((symbol) => symbol.declarations ?? []).filter(isCoreSource);
    expect(collectForgottenExports(checker, rootExports, declarations)).toEqual([]);
  });

  it('keeps the export snapshot sorted', () => {
    const snapshotPath = resolve(srcRoot, 'publicApi.exports.json');
    const parsed = JSON.parse(readFileSync(snapshotPath, 'utf8')) as string[];
    expect(parsed).toEqual([...parsed].sort((a, b) => a.localeCompare(b)));
  });
});
