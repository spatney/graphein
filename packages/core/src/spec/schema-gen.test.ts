import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { buildSchema, buildShapeModule, SCHEMA_PATH, SHAPE_PATH } from '../../scripts/gen-schema.mjs';
import { CHART_TYPES } from './types';

/**
 * Drift guard: `docs/chart-spec.schema.json` is generated from the TypeScript
 * spec types (the single source of truth). These tests fail if the committed
 * schema is stale or the generator regresses — run `npm run gen:schema`.
 */

const generated = buildSchema() as {
  oneOf: Array<{ $ref: string }>;
  $defs: Record<string, any>;
};
const committed = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));

const constOf = (ref: string): string | undefined =>
  generated.$defs[ref.replace('#/$defs/', '')]?.properties?.type?.const;

describe('chart-spec.schema.json', () => {
  it('is in sync with the TypeScript types (run `npm run gen:schema` if this fails)', () => {
    expect(committed).toEqual(generated);
  });

  it('keeps the property table that validation reads in sync as well', () => {
    expect(readFileSync(SHAPE_PATH, 'utf8').replace(/\r\n/g, '\n')).toBe(buildShapeModule(generated));
  });

  it('lists every chart, slicer, and dashboard type in the root oneOf', () => {
    const types = generated.oneOf.map((m) => constOf(m.$ref)).filter(Boolean) as string[];
    expect(types.slice().sort()).toEqual([...CHART_TYPES, 'dashboard'].slice().sort());
  });

  it('preserves per-chart required encoding channels (from the TS types)', () => {
    expect(generated.$defs.LineSpec.properties.encoding.required).toEqual(
      expect.arrayContaining(['x', 'y']),
    );
    expect(generated.$defs.HeatmapSpec.properties.encoding.required).toEqual(
      expect.arrayContaining(['x', 'y', 'color']),
    );
    expect(generated.$defs.FunnelSpec.properties.encoding.required).toEqual(
      expect.arrayContaining(['stage', 'value']),
    );
  });

  it('has no dangling $ref pointers', () => {
    const refs = [...JSON.stringify(generated).matchAll(/"#\/\$defs\/([^"]+)"/g)].map((m) =>
      decodeURIComponent(m[1]).replace(/~1/g, '/').replace(/~0/g, '~'),
    );
    const missing = [...new Set(refs)].filter((r) => !(r in generated.$defs));
    expect(missing).toEqual([]);
  });

  it('emits a clean schema (no leftover JSDoc links or anonymous type names)', () => {
    const text = JSON.stringify(generated);
    expect(text).not.toContain('{@link');
    expect(text).not.toContain('#/definitions/');
    expect(text).not.toContain('Record<');
    expect(text).not.toContain('Partial<');
    expect(text).not.toContain('structure-src_');
    expect(text).not.toContain('TokenOverrides');
  });

  it('uses stable named definitions for partial nested theme tokens', () => {
    expect(generated.$defs.ThemeColorsOverrides.properties.palette).toBeDefined();
    expect(generated.$defs.ThemeFontSizesOverrides.properties.title).toBeDefined();
    expect(generated.$defs.ThemeFontSizesOverrides.required ?? []).toEqual([]);
  });
});
