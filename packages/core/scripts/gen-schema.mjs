// @ts-check
/**
 * Generate `docs/chart-spec.schema.json` from the TypeScript spec types.
 *
 * The TypeScript types in `packages/core/src/spec` are the single source of
 * truth for the Graphein spec surface. This script projects them into a
 * machine-readable JSON Schema (the agent-facing contract) so the two can never
 * drift. The `schema-gen` test re-runs `buildSchema()` and fails if the
 * committed file is stale — run `npm run gen:schema` to refresh it.
 *
 * The same types also produce `src/spec/shape.generated.ts`, a compact table of
 * every property the validator accepts (see `buildShapeModule`).
 *
 * Do NOT hand-edit either artifact; edit the types and regenerate.
 */
import { createGenerator } from 'ts-json-schema-generator';
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const coreRoot = resolve(here, '..');
const repoRoot = resolve(coreRoot, '..', '..');

/** Absolute path to the generated schema artifact. */
export const SCHEMA_PATH = resolve(repoRoot, 'docs', 'chart-spec.schema.json');
/** Absolute path to the generated property table. */
export const SHAPE_PATH = resolve(coreRoot, 'src', 'spec', 'shape.generated.ts');

const DIALECT = 'https://json-schema.org/draft/2020-12/schema';
const ID = 'https://graphein.dev/chart-spec.schema.json';
const TITLE = 'Graphein ChartSpec';
const DESCRIPTION =
  'A single JSON-serializable Graphein chart, slicer, or dashboard specification, discriminated on `type`. ' +
  'Generated from the TypeScript types in packages/core/src/spec — edit the types and run `npm run gen:schema`.';

// Anonymous structural types ts-json-schema-generator names after their TS
// expression. We give them clean names / inline them in the final schema.
const RECORD_DEFS = { 'Record<string,unknown>': true, 'Record<string,string>': { type: 'string' } };
const PARTIAL_INSETS_DEF = 'Partial<Insets>';

const recordValues = (ref) => RECORD_DEFS[decodeURIComponent(ref).split('/').pop()];
const isPartialInsetsRef = (ref) => decodeURIComponent(ref).endsWith(`/${PARTIAL_INSETS_DEF}`);

/** A record type inlined where it is referenced. */
const recordSchema = (additionalProperties, description) => ({
  type: 'object',
  additionalProperties,
  ...(description ? { description } : {}),
});

/** Strip JSDoc `{@link X}` tags and tidy the whitespace they leave behind. */
function cleanDescription(text) {
  return text
    .replace(/\{@link\s+([^}]+?)\s*\}/g, (_, inner) => {
      const ref = String(inner).trim();
      if (ref.includes('|')) return ref.slice(ref.indexOf('|') + 1).trim();
      const sp = ref.indexOf(' ');
      return sp === -1 ? ref : ref.slice(sp + 1).trim();
    })
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:])/g, '$1')
    .trim();
}

/** Rewrite a `#/definitions/...` pointer to the `#/$defs/...` idiom + clean names. */
function rewriteRef(ref) {
  if (isPartialInsetsRef(ref)) return '#/$defs/Insets';
  const override = decodeURIComponent(ref).match(/^#\/definitions\/TokenOverrides<(\w+)>$/);
  if (override) return `#/$defs/${override[1]}Overrides`;
  return ref.replace('#/definitions/', '#/$defs/');
}

/**
 * Recursively normalize a generated schema node: rewrite `$ref` pointers, inline
 * the anonymous record types, and clean `description` strings.
 */
function normalize(node) {
  if (Array.isArray(node)) return node.map(normalize);
  if (node && typeof node === 'object') {
    const values = typeof node.$ref === 'string' && recordValues(node.$ref);
    if (values) {
      const desc =
        typeof node.description === 'string' ? cleanDescription(node.description) : undefined;
      return recordSchema(values, desc);
    }
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') out[key] = rewriteRef(value);
      else if (key === 'description' && typeof value === 'string')
        out[key] = cleanDescription(value);
      else out[key] = normalize(value);
    }
    return out;
  }
  return node;
}

/** Return a new object with keys sorted, for deterministic, diff-friendly output. */
function sortKeys(obj) {
  /** @type {Record<string, unknown>} */
  const sorted = {};
  for (const key of Object.keys(obj).sort()) sorted[key] = obj[key];
  return sorted;
}

/**
 * Build the Graphein JSON Schema from the TypeScript spec types. Pure: returns a
 * fresh schema object and writes nothing. The CLI below and the drift-guard test
 * both call this, so the committed artifact is always exactly this output.
 */
export function buildSchema() {
  const generator = createGenerator({
    tsconfig: resolve(coreRoot, 'tsconfig.json'),
    type: 'AnySpec',
    expose: 'all',
    topRef: false,
    jsDoc: 'extended',
    additionalProperties: false,
    sortProps: true,
    schemaId: ID,
  });

  const raw = generator.createSchema('AnySpec');
  const cleanedDefs = normalize(raw.definitions ?? {});

  // Promote definitions to `$defs`, dropping/renaming the anonymous structural
  // types; records were inlined by `normalize`.
  /** @type {Record<string, unknown>} */
  const defs = {};
  for (const [name, def] of Object.entries(cleanedDefs)) {
    if (name in RECORD_DEFS) continue;
    const override = /^TokenOverrides<(\w+)>$/.exec(name);
    const cleanName =
      name === PARTIAL_INSETS_DEF ? 'Insets' : override ? `${override[1]}Overrides` : name;
    defs[cleanName] = def;
  }

  // Flatten the root into a single discriminated `oneOf` of every concrete spec
  // (every chart/slicer member of `ChartSpec`, plus `DashboardSpec`) so an agent
  // reading the schema sees the whole menu of types at the top level.
  const chartMembers = (cleanedDefs.ChartSpec?.anyOf ?? []).slice();
  const oneOf = [...chartMembers, { $ref: '#/$defs/DashboardSpec' }];

  return {
    $schema: DIALECT,
    $id: ID,
    title: TITLE,
    description: DESCRIPTION,
    type: 'object',
    required: ['type'],
    oneOf,
    $defs: sortKeys(defs),
  };
}

const defName = (ref) => decodeURIComponent(ref.replace('#/$defs/', ''));

/** Definitions the validator checks elsewhere (nested specs, geometry) or not at all (data rows). */
const OPAQUE_DEFS = new Set(['ChartSpec', 'GeoFeatureCollection', 'Datum']);

/**
 * Tokens the types don't give: a time axis takes date strings as ticks, and the phrases
 * `locale.words` is keyed by don't fit the table, so `validate/locale.ts` checks them.
 */
const WIDER_TOKENS = { 'AxisConfig.tickValues': '[n|s]', 'LocaleConfig.words': '*' };

/** Line names of the property sets shared by every chart spec and by every `encoding`. */
const COMMON_SPEC = '_';
const COMMON_ENCODING = '_e';

/** Split a type token at its top-level `|` separators. */
function alternatives(token) {
  return token.match(/(?:\[[^\]]*\]\d*|[^|])+/g) ?? [];
}

/**
 * Project a schema into the validator's property table, one object per line:
 *
 *   name [<parent] token:prop,prop! token:prop …
 *
 * `!` marks a required property. Tokens: `s` string, `n` number, `b` boolean,
 * `d` date, `0` null, `*` anything, `=a/b` allowed values, `[t]` array (`[t]2`
 * with a fixed length), a name for another line, `t|t` for a union. Chart specs are
 * named by their `type`; `src/spec/shape.ts` reads the format back.
 */
export function buildShape(schema = buildSchema()) {
  const defs = schema.$defs;
  /** @type {Map<string, [string, string, boolean][]>} */
  const lines = new Map();
  /** @type {Map<string, string>} */
  const unions = new Map();

  const resolved = (node) => (node.$ref ? resolved(defs[defName(node.$ref)]) : node);
  const isRecord = (node) => node.type === 'object' && node.properties !== undefined;
  const isTagged = (node) => Object.values(node.properties).some((property) => 'const' in property);

  function define(name, node) {
    if (lines.has(name)) return name;
    lines.set(name, []);
    const required = new Set(node.required ?? []);
    lines.set(
      name,
      Object.entries(node.properties).map(([key, child]) => {
        const path = `${name}.${key}`;
        return [key, WIDER_TOKENS[path] ?? tokenOf(child, path), required.has(key)];
      }),
    );
    return name;
  }

  function tokenOf(node, owner) {
    if (node.$ref) return refToken(defName(node.$ref));
    if (node.anyOf) return unionToken(node.anyOf, owner);
    if ('const' in node) return `=${node.const}`;
    if (node.enum) return `=${node.enum.join('/')}`;
    if (Array.isArray(node.type)) return unionToken(node.type.map((type) => ({ ...node, type })), owner);
    switch (node.type) {
      case 'string':
        return node.format === 'date-time' ? 'd' : 's';
      case 'number':
        return 'n';
      case 'boolean':
        return 'b';
      case 'null':
        return '0';
      case 'array': {
        const length = node.minItems !== undefined && node.minItems === node.maxItems ? node.minItems : '';
        return `[${tokenOf(node.items ?? {}, owner)}]${length}`;
      }
      case 'object':
        if (node.additionalProperties?.type === 'string' && !node.additionalProperties.enum) return '{s}';
        return isRecord(node) ? define(owner, node) : '*';
      case undefined:
        return '*';
      default:
        throw new Error(`Unsupported schema node at ${owner}: ${JSON.stringify(node)}`);
    }
  }

  function unionToken(members, owner) {
    const inline = members.filter(isRecord);
    // Untagged variants (filter operators, say) differ only in which keys they
    // carry, so one line with all of them is enough to spot a misspelled key.
    const merged =
      inline.length > 1 && !inline.every(isTagged)
        ? [{ type: 'object', properties: Object.assign({}, ...inline.map((node) => node.properties)) }]
        : inline;
    const tokens = [...merged, ...members.filter((node) => !inline.includes(node))].flatMap((node, i) =>
      alternatives(tokenOf(node, merged.length > 1 ? `${owner}${i}` : owner)),
    );
    const values = tokens.filter((token) => token[0] === '=').map((token) => token.slice(1));
    const rest = tokens.filter((token) => token[0] !== '=');
    return [...new Set(values.length ? [...rest, `=${values.join('/')}`] : rest)].join('|');
  }

  function refToken(name) {
    if (OPAQUE_DEFS.has(name)) return '*';
    const node = defs[name];
    if (isRecord(node)) return define(name, node);
    if (!node.anyOf?.some((member) => isRecord(resolved(member)))) return tokenOf(node, name);
    // A union with objects gets its own line, because it may refer to itself.
    if (!unions.has(name)) {
      unions.set(name, '');
      unions.set(name, tokenOf(node, `${name}.`));
    }
    return `@${name}`;
  }

  for (const { $ref } of schema.oneOf) {
    const { type, ...properties } = defs[defName($ref)].properties;
    const node = { ...defs[defName($ref)], properties: { type: { type: 'string' }, ...properties } };
    define(type.const, node);
  }

  const chartNames = schema.oneOf.map(({ $ref }) => defs[defName($ref)].properties.type.const).filter((type) => type !== 'dashboard');
  const encodingNames = chartNames.map((name) => `${name}.encoding`).filter((name) => (lines.get(name)?.length ?? 0) > 5);
  const factor = (parent, names) => {
    const rows = names.map((name) => new Map(lines.get(name)?.map(([key, token]) => [key, token])));
    const common = [...rows[0]].filter(([key, token]) => rows.every((row) => row.get(key) === token));
    lines.set(parent, common.map(([key, token]) => [key, token, false]));
    for (const name of names) {
      const inherited = new Map(common);
      const own = lines.get(name)?.filter(([key, token, required]) => required || inherited.get(key) !== token);
      lines.set(`${name} <${parent}`, own ?? []);
      lines.delete(name);
    }
  };
  factor(COMMON_SPEC, chartNames);
  factor(COMMON_ENCODING, encodingNames);

  const text = [...lines].map(([name, properties]) => {
    /** @type {Map<string, string[]>} */
    const byToken = new Map();
    for (const [key, token, required] of properties) {
      byToken.set(token, [...(byToken.get(token) ?? []), required ? `${key}!` : key]);
    }
    return [name, ...[...byToken].map(([token, keys]) => `${token}:${keys.join(',')}`)].join(' ');
  });
  return [...text, ...[...unions].map(([name, token]) => `@${name} ${token}`)].join('\n');
}

/** The TypeScript module that carries {@link buildShape}'s table. */
export function buildShapeModule(schema = buildSchema()) {
  return [
    '// Generated from the spec types by scripts/gen-schema.mjs. Do not edit: run `npm run gen:schema`.',
    '',
    '/** Every object in a spec with its properties and their types. See ./shape.ts for the notation. */',
    `export const SPEC_SHAPE = \`${buildShape(schema)}\`;`,
    '',
  ].join('\n');
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMain) {
  const schema = buildSchema();
  writeFileSync(SCHEMA_PATH, JSON.stringify(schema, null, 2) + '\n');
  console.log(`Wrote ${SCHEMA_PATH} (${Object.keys(schema.$defs).length} $defs).`);
  writeFileSync(SHAPE_PATH, buildShapeModule(schema));
  console.log(`Wrote ${SHAPE_PATH}.`);
}
