import { readFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type { Plugin } from 'vite';

/** One member of an options object or an instance. */
interface ApiMember {
  name: string;
  signature: string;
  doc: string;
}

export interface ApiType {
  name: string;
  doc: string;
  members: ApiMember[];
}

export interface ApiFunction {
  name: string;
  /** The source folder it lives in: `runtime`, `spec`, `analyze`… */
  area: string;
  signatures: string[];
  doc: string;
  /** Names of documented types its signatures mention. */
  types: string[];
}

export interface ApiDocs {
  functions: ApiFunction[];
  types: Record<string, ApiType>;
}

const ENTRY = fileURLToPath(new URL('../../../packages/core/src/index.ts', import.meta.url));
const SCHEMA = fileURLToPath(new URL('../../../docs/chart-spec.schema.json', import.meta.url));
const MODULE = 'virtual:graphein-api';
const FLAGS = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.WriteArrowStyleSignature;

const plain = (text: string) => text.replace(/\r/g, '').replace(/\{@link\s+([^}|]+)(?:\|[^}]*)?\}/g, '$1').trim();

/** Reads the library's exported functions, and the types they mention, from its source. */
function readApi(): ApiDocs {
  const root = dirname(ENTRY);
  const program = ts.createProgram([ENTRY], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  });
  const checker = program.getTypeChecker();
  const entry = program.getSourceFile(ENTRY);
  const module = entry && checker.getSymbolAtLocation(entry);
  if (!module) throw new Error('graphein-api: cannot read the library entry point.');

  // The JSON Schema already documents everything that can go into a spec.
  const described = new Set(Object.keys((JSON.parse(readFileSync(SCHEMA, 'utf8')) as { $defs: object }).$defs));
  const docOf = (symbol: ts.Symbol) => plain(ts.displayPartsToString(symbol.getDocumentationComment(checker)));
  const real = (symbol: ts.Symbol) => (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);
  const exported = new Map(checker.getExportsOfModule(module).map((symbol) => [symbol.name, real(symbol)]));

  const types: Record<string, ApiType> = {};
  const documentType = (name: string): boolean => {
    if (types[name]) return true;
    const symbol = exported.get(name);
    const declaration = symbol?.declarations?.find(ts.isInterfaceDeclaration);
    if (!symbol || !declaration || described.has(name)) return false;
    const type = checker.getDeclaredTypeOfSymbol(symbol);
    types[name] = {
      name,
      doc: docOf(symbol),
      members: type.getProperties().map((member) => {
        const optional = member.flags & ts.SymbolFlags.Optional ? '?' : '';
        const memberType = checker.getTypeOfSymbolAtLocation(member, declaration);
        const [call] = memberType.getCallSignatures();
        const isMethod = Boolean(member.flags & ts.SymbolFlags.Method);
        const text = isMethod && call ? checker.signatureToString(call, declaration, ts.TypeFormatFlags.NoTruncation) : `: ${checker.typeToString(memberType, declaration, FLAGS)}`;
        return { name: member.name, signature: `${member.name}${optional}${text}`.replace(' | undefined', optional ? '' : ' | undefined'), doc: docOf(member) };
      }),
    };
    return true;
  };

  const functions: ApiFunction[] = [];
  for (const [name, symbol] of exported) {
    const declaration = symbol.declarations?.find(ts.isFunctionDeclaration);
    if (!declaration) continue;
    const file = declaration.getSourceFile().fileName;
    const signatures = checker.getTypeOfSymbolAtLocation(symbol, declaration).getCallSignatures();
    const texts = signatures.map((signature) => name + checker.signatureToString(signature, declaration, ts.TypeFormatFlags.NoTruncation));
    const mentioned = new Set(texts.join(' ').match(/\b[A-Z]\w+/g) ?? []);
    functions.push({
      name,
      area: relative(root, file).split(/[\\/]/)[0],
      signatures: texts,
      doc: docOf(symbol),
      types: [...mentioned].filter(documentType),
    });
  }
  return { functions, types };
}

/** `import api from 'virtual:graphein-api'`: the runtime API as data, read from its types and comments. */
export function apiDocs(): Plugin {
  let cached: string | undefined;
  return {
    name: 'graphein-api-docs',
    resolveId: (id) => (id === MODULE ? `\0${MODULE}` : null),
    load(id) {
      if (id !== `\0${MODULE}`) return null;
      cached ??= `export default ${JSON.stringify(readApi())}`;
      return cached;
    },
    handleHotUpdate({ file }) {
      if (file.includes('/packages/core/src/')) cached = undefined;
    },
  };
}
