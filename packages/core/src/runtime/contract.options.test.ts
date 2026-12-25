// @vitest-environment jsdom
/**
 * Whatever validates has to render. Starter specs get random documented options, drawn
 * from the property table that validation reads, so an option added to the spec types is
 * covered here without anyone writing a case for it.
 *
 * `GRAPHEIN_FUZZ_ITERATIONS` runs more of them, `GRAPHEIN_FUZZ_SEED` other ones and
 * `GRAPHEIN_FUZZ_TYPE` those of a single chart type.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { divergingSchemes, sequentialSchemes } from '../color/palettes';
import { objectShape, typeOptions } from '../spec/shape';
import { listChartTypes, starterSpec } from '../spec/templates';
import type { ChartSpec } from '../spec/types';
import { validateSpec } from '../spec/validate/spec';
import { assertWellFormedReport, cloneJson, installCanvasStub, renderDomReport } from './contract/helpers';
import { renderToContext } from './headless';
import { stressContext } from './stress.context';

beforeAll(() => { installCanvasStub(); globalThis.__GRAPHEIN_DISABLE_ANIM = true; });
afterAll(() => { globalThis.__GRAPHEIN_DISABLE_ANIM = undefined; });

type Row = Record<string, unknown>;

/** Set by the starter, or meaningless as random text. */
const KEPT = new Set(['type', 'data', 'debug', 'geo', 'encoding', 'levels', 'layers', 'columns', 'rows', 'values', 'value', 'field']);
const SIZES = [[640, 400], [240, 160], [980, 300]];

function randomSource(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let r = Math.imul(state ^ (state >>> 15), 1 | state);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Values for any property of the table, given the columns a spec's rows have. */
function optionValues(random: () => number, fields: readonly string[]) {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
  const some = <T>(values: readonly T[], most: number): T[] => [...values].sort(() => random() - 0.5).slice(0, Math.floor(random() * (most + 1)));
  const text = (key: string): string => {
    if (/^(?:field|by|lookup|key|impute|density|fold|bin)$/.test(key)) return pick(fields);
    if (/color$|^background$|^accent$/i.test(key)) return pick(['#ef4444', 'teal', 'rgba(10, 20, 30, 0.4)', 'transparent', 'oklch(0.7 0.1 200)']);
    if (/format$/i.test(key)) return pick([',.0f', '.1%', '$,.2f', '%b %Y', '.2s', ',d', '+,.1f']);
    if (key === 'scheme') return pick([...sequentialSchemes, ...divergingSchemes]);
    if (key === 'palette') return pick(['colorblind', 'bright', 'muted']);
    if (key === 'theme' || key === 'base') return pick(['light', 'dark']);
    if (key === 'locale' || key === 'tag') return pick(['de-DE', 'ja-JP', 'fr', 'en-IN']);
    if (key === 'param' || key === 'name') return 'picked';
    return pick(['Label', '', 'A much longer label than anything has room for, really', '数量 📈']);
  };
  const valueOf = (key: string, token: string, depth: number): unknown => {
    const option = pick(typeOptions(token).filter((candidate) => candidate !== '0' && candidate !== '*'));
    if (option === undefined || depth > 4) return undefined;
    if (option === 's') return text(key);
    if (option === 'n') return pick([0, 1, 2, 3, 5, 12, 0.5, 40, 120, -1, 1e6]);
    if (option === 'b') return random() < 0.7;
    if (option === 'd') return pick(['2024-01-02', '2024-03-01']);
    if (option[0] === '=') {
      const value = pick(option.slice(1).split('/'));
      return value === 'false' ? false : value;
    }
    if (option[0] !== '[') return objectOf(option, depth + 1);
    const [, item, length] = /^\[(.*)\](\d*)$/.exec(option)!;
    return Array.from({ length: Number(length) || 1 + Math.floor(random() * 3) }, () => valueOf(key, item, depth)).filter((value) => value !== undefined);
  };
  const objectOf = (name: string, depth: number): Row => {
    const properties = [...(objectShape(name) ?? [])];
    const chosen = [...properties.filter(([, { required }]) => required), ...some(properties.filter(([, { required }]) => !required), 3)];
    return Object.fromEntries(chosen.map(([key, { token }]) => [key, valueOf(key, token, depth)]).filter(([, value]) => value !== undefined));
  };
  return { pick, some, valueOf, objectOf };
}

function randomSpec(type: ChartSpec['type'], random: () => number): ChartSpec {
  const spec = cloneJson(starterSpec(type)) as unknown as Row;
  const rows = (spec.data ?? []) as Row[];
  if (rows.length && random() < 0.6) {
    const length = [1, rows.length, rows.length * 4][Math.floor(random() * 3)];
    const category = ['A', 'B', null, 'A longer category'];
    spec.data = Array.from({ length }, (_, i) => ({ ...rows[i % rows.length], num: [i, -i, 0, null, 1e7][i % 5], cat: category[i % 4], day: `2024-0${1 + (i % 9)}-1${i % 9}` }));
  }
  const { some, valueOf, objectOf } = optionValues(random, Object.keys((spec.data as Row[] | undefined)?.[0] ?? { value: 1 }));
  for (const [key, { token }] of some([...objectShape(type)!].filter(([name]) => !KEPT.has(name)), 4)) {
    const value = valueOf(key, token, 0);
    if (value !== undefined) spec[key] = value;
  }
  const encoding = spec.encoding as Record<string, Row> | undefined;
  const channels = [...(objectShape(`${type}.encoding`)?.keys() ?? [])];
  if (encoding) {
    for (const channel of some(channels.filter((name) => !(name in encoding)), 1)) encoding[channel] = objectOf('FieldDef', 1);
    for (const channel of some(Object.keys(encoding), 2)) Object.assign(encoding[channel], objectOf('FieldDef', 1), random() < 0.8 ? { field: encoding[channel].field } : {});
  }
  return spec as unknown as ChartSpec;
}

it('draws every combination of options that validates', () => {
  const iterations = Number(process.env.GRAPHEIN_FUZZ_ITERATIONS ?? 250);
  const random = randomSource(Number(process.env.GRAPHEIN_FUZZ_SEED ?? 20240115));
  const only = process.env.GRAPHEIN_FUZZ_TYPE;
  const types = listChartTypes().map(({ type }) => type).filter((type) => !only || type === only);
  let drawn = 0;
  for (let i = 0; i < iterations; i++) {
    const spec = randomSpec(types[i % types.length], random);
    if (!validateSpec(spec).valid) continue;
    drawn++;
    const [width, height] = SIZES[i % SIZES.length];
    try {
      const { ctx, invalidGeometry } = stressContext(width, height);
      const report = renderToContext({ marks: ctx, width, height }, spec);
      assertWellFormedReport(report, spec, false);
      assertWellFormedReport(renderDomReport(spec, width, height), spec, false);
      expect(invalidGeometry).toEqual([]);
      expect(report.diagnostics.filter(({ code }) => /^invalid-/.test(code))).toEqual([]);
    } catch (error) {
      throw new Error(`Spec ${i} at ${width}×${height}: ${JSON.stringify({ ...spec, data: undefined })}`, { cause: error });
    }
  }
  // Most combinations should be valid, or this would test little.
  expect(drawn).toBeGreaterThan(iterations / 2);
}, 600_000);
