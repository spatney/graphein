/**
 * Cuts the bundled JSON Schema (230 KB) down to what one chart type needs. Parts
 * every chart shares and that are long in themselves (transforms, themes, …) are
 * named rather than included, and served on request.
 */
import { readResourceFile } from './resources.js';

type JsonSchema = Record<string, unknown>;

interface SpecSchema {
  oneOf: { $ref: string }[];
  $defs: Record<string, JsonSchema & { properties?: Record<string, JsonSchema> }>;
}

/** Shared properties whose definitions take more than this many characters are served separately. */
const SHARED_PART_SIZE = 1_000;

const PREFIX = '#/$defs/';

/** Names of the definitions a schema refers to directly. */
function references(node: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(node)) for (const item of node) references(item, into);
  else if (typeof node === 'object' && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') into.add(value.slice(PREFIX.length));
      else references(value, into);
    }
  }
  return into;
}

interface SchemaIndex {
  schema: SpecSchema;
  /** Definition name of each chart type. */
  specs: ReadonlyMap<string, string>;
  /** Long properties that every chart has, by name. */
  shared: ReadonlyMap<string, JsonSchema>;
}

let cached: SchemaIndex | undefined;

function schemaIndex(): SchemaIndex {
  if (cached) return cached;
  const schema = JSON.parse(readResourceFile('chart-spec.schema.json')) as SpecSchema;
  const specs = new Map(schema.oneOf.map(({ $ref }) => {
    const name = $ref.slice(PREFIX.length);
    return [String(schema.$defs[name].properties?.type.const), name];
  }));
  const charts = [...specs].filter(([type]) => type !== 'dashboard').map(([, name]) => schema.$defs[name].properties ?? {});
  const shared = new Map(Object.entries(charts[0]).filter(([key, property]) =>
    charts.every((properties) => key in properties) && JSON.stringify(definitionsFor(schema, property, new Set())).length > SHARED_PART_SIZE));
  return (cached = { schema, specs, shared });
}

/** Every definition `node` needs, except charts nested in it: those have their own entry. */
function definitionsFor(schema: SpecSchema, node: unknown, charts: ReadonlySet<string>): Record<string, JsonSchema> {
  const definitions: Record<string, JsonSchema> = {};
  const queue = [...references(node)];
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    if (name in definitions) continue;
    const isChart = charts.has(name) || name === 'ChartSpec';
    definitions[name] = isChart ? { description: 'Any chart or slicer spec; see the schema of its type.' } : schema.$defs[name];
    if (!isChart) queue.push(...references(definitions[name]));
  }
  return definitions;
}

/** Types and shared parts {@link chartSchema} knows. */
export function schemaNames(): { types: string[]; parts: string[] } {
  const { specs, shared } = schemaIndex();
  return { types: [...specs.keys()], parts: [...shared.keys()] };
}

/** The JSON Schema of a chart type or shared part, with the definitions it uses; undefined for an unknown name. */
export function chartSchema(name: string): JsonSchema | undefined {
  const { schema, specs, shared } = schemaIndex();
  const charts = new Set(specs.values());
  const part = shared.get(name);
  if (part) return { ...part, $defs: definitionsFor(schema, part, charts) };
  const definition = schema.$defs[specs.get(name) ?? ''];
  if (!definition) return undefined;
  const properties = Object.fromEntries(Object.entries(definition.properties ?? {}).map(([key, property]) =>
    [key, shared.has(key) ? { $comment: `Call get_chart_schema with type "${key}" for the details.` } : property]));
  return { ...definition, properties, $defs: definitionsFor(schema, properties, charts) };
}
