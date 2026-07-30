/**
 * Stress-permutation fixtures.
 *
 * Graphein's curated gallery specs exercise the happy path. Real agents emit
 * data the library was never posed against: 60-character category names, forty
 * categories, a single row, all-equal values, negative and mixed-sign measures,
 * values spanning nine orders of magnitude, and CJK text — inside containers
 * from a dashboard tile to a wide banner.
 *
 * These mutators derive that matrix from {@link starterSpec}, so every chart
 * type is covered automatically and a newly added type cannot silently escape
 * the sweep. Test-only: this module is deliberately not exported from the
 * package barrel.
 */

import type { ChartSpec, ChartType } from '../spec/types';
import { listChartTypes, starterSpec } from '../spec/templates';
import { validateSpec } from '../spec/validate';
import type { Datum, Size } from '../types';

/** One named transformation of a starter spec into a harder case. */
export interface StressMutator {
  id: string;
  /** Returns null when the mutation doesn't apply to this spec's shape. */
  apply(spec: ChartSpec): ChartSpec | null;
}

/** One named configuration-path permutation for a stress spec. */
export interface StressVariant {
  id: string;
  /** Returns null when the variant does not apply to this chart type/data shape. */
  apply(spec: ChartSpec): ChartSpec | null;
}

const LONG_LABEL =
  'Enterprise Customer Success Operations — Western Region Division';
const CJK_LABEL = '売上高の推移（東日本エリア）📈';

function rowsOf(spec: ChartSpec): Datum[] | null {
  const data = (spec as { data?: unknown }).data;
  return Array.isArray(data) && data.length > 0 ? (data as Datum[]) : null;
}

function withRows(spec: ChartSpec, rows: Datum[]): ChartSpec {
  return { ...spec, data: rows } as ChartSpec;
}

function cloneSpec(spec: ChartSpec): ChartSpec {
  return JSON.parse(JSON.stringify(spec)) as ChartSpec;
}

/** Map every cell of every row, preserving key order. */
function mapCells(rows: Datum[], fn: (value: unknown, key: string, index: number) => unknown): Datum[] {
  return rows.map((row, index) => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
      out[key] = fn(value, key, index);
    }
    return out as Datum;
  });
}

const mapNumbers = (rows: Datum[], fn: (n: number, i: number) => number): Datum[] =>
  mapCells(rows, (v, _k, i) => (typeof v === 'number' ? fn(v, i) : v));

const mapStrings = (rows: Datum[], fn: (s: string, i: number) => string): Datum[] =>
  mapCells(rows, (v, _k, i) => (typeof v === 'string' ? fn(v, i) : v));

function yFieldOf(spec: ChartSpec): string | null {
  const field = (spec as { encoding?: { y?: { field?: unknown } } }).encoding?.y?.field;
  return typeof field === 'string' ? field : null;
}

function xFieldOf(spec: ChartSpec): string | null {
  const field = (spec as { encoding?: { x?: { field?: unknown } } }).encoding?.x?.field;
  return typeof field === 'string' ? field : null;
}

function positiveRows(spec: ChartSpec, field: string): boolean {
  const rows = rowsOf(spec);
  return !!rows?.length && rows.every((row) => {
    const value = (row as Record<string, unknown>)[field];
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
  });
}

function compactCartesianRows(spec: ChartSpec): boolean {
  const rows = rowsOf(spec);
  const xField = xFieldOf(spec);
  if (!rows || rows.length > 12) return false;
  if (!xField) return true;
  return rows.every((row) => {
    const value = (row as Record<string, unknown>)[xField];
    return typeof value !== 'string' || value.length <= 24;
  });
}

function withStressSeries(spec: ChartSpec): ChartSpec | null {
  if (spec.type !== 'line' && spec.type !== 'area' && spec.type !== 'bar' && spec.type !== 'scatter') return null;
  const rows = rowsOf(spec);
  const yField = yFieldOf(spec);
  if (!rows || !yField || !compactCartesianRows(spec)) return null;

  const seriesRows: Datum[] = [];
  rows.forEach((row, index) => {
    const raw = (row as Record<string, unknown>)[yField];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
    for (const [series, factor] of [
      ['Core', 1],
      ['Expansion', 0.62],
      ['Retention', 0.38],
    ] as const) {
      seriesRows.push({
        ...row,
        [yField]: value * factor * (index % 2 === 0 ? 1 : 0.9),
        __stress_series: series,
      } as Datum);
    }
  });

  return {
    ...spec,
    data: seriesRows,
    encoding: {
      ...spec.encoding,
      series: { field: '__stress_series' },
    },
  } as ChartSpec;
}

function withFacetRows(spec: ChartSpec): ChartSpec | null {
  if (spec.type !== 'line' && spec.type !== 'area' && spec.type !== 'bar' && spec.type !== 'scatter') return null;
  const rows = rowsOf(spec);
  const yField = yFieldOf(spec);
  if (!rows || !yField || !compactCartesianRows(spec)) return null;

  const facetedRows: Datum[] = [];
  rows.forEach((row) => {
    const raw = (row as Record<string, unknown>)[yField];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
    for (const [facet, factor] of [
      ['North', 1],
      ['South', 0.72],
      ['International', 1.24],
      ['Long-tail', 0.46],
    ] as const) {
      facetedRows.push({
        ...row,
        [yField]: value * factor,
        __stress_facet: facet,
      } as Datum);
    }
  });

  return {
    ...spec,
    data: facetedRows,
    facet: { field: '__stress_facet', columns: 1 },
  } as ChartSpec;
}

function withPointAnnotation(spec: ChartSpec): ChartSpec | null {
  if (spec.type !== 'line' && spec.type !== 'area' && spec.type !== 'bar' && spec.type !== 'scatter') return null;
  const rows = rowsOf(spec);
  const xField = xFieldOf(spec);
  const yField = yFieldOf(spec);
  if (!rows?.length || !xField || !yField || !compactCartesianRows(spec)) return null;
  const first = rows[0] as Record<string, unknown>;
  const y = first[yField];
  if (typeof y !== 'number' || !Number.isFinite(y)) return null;
  return {
    ...spec,
    annotations: [
      { type: 'line', axis: 'y', value: y, label: 'Reference target' },
      { type: 'point', x: first[xField] as number | string | Date, y, label: 'Key point' },
    ],
  } as ChartSpec;
}

function withLogY(spec: ChartSpec): ChartSpec | null {
  if (spec.type !== 'line' && spec.type !== 'area' && spec.type !== 'bar' && spec.type !== 'scatter') return null;
  const yField = yFieldOf(spec);
  if (!yField || !compactCartesianRows(spec) || !positiveRows(spec, yField)) return null;
  return {
    ...spec,
    encoding: {
      ...spec.encoding,
      y: { ...spec.encoding.y, scale: { type: 'log' } },
    },
  } as ChartSpec;
}

function validVariant(spec: ChartSpec | null): ChartSpec | null {
  if (!spec) return null;
  return validateSpec(spec).errors.length === 0 ? spec : null;
}

/**
 * The permutation set. Each is a distinct way real data breaks a chart, not a
 * random fuzz — a failure here names the exact condition that broke.
 */
export const STRESS_MUTATORS: StressMutator[] = [
  { id: 'baseline', apply: (s) => s },
  {
    id: 'long-labels',
    apply: (s) => {
      const rows = rowsOf(s);
      return rows ? withRows(s, mapStrings(rows, (v) => `${LONG_LABEL} ${v}`)) : null;
    },
  },
  {
    id: 'unicode-labels',
    apply: (s) => {
      const rows = rowsOf(s);
      return rows ? withRows(s, mapStrings(rows, (v) => `${CJK_LABEL}${v}`)) : null;
    },
  },
  {
    id: 'many-categories',
    apply: (s) => {
      const rows = rowsOf(s);
      if (!rows) return null;
      // Repeat the shape with distinct string keys so joins/graphs stay valid.
      const out: Datum[] = [];
      for (let rep = 0; rep < Math.ceil(44 / rows.length); rep += 1) {
        for (const row of rows) {
          out.push(mapStrings([row], (v) => `${v}-${rep}`)[0]);
        }
      }
      return withRows(s, out);
    },
  },
  {
    id: 'single-row',
    apply: (s) => {
      const rows = rowsOf(s);
      return rows ? withRows(s, [rows[0]]) : null;
    },
  },
  { id: 'empty-data', apply: (s) => (rowsOf(s) ? withRows(s, []) : null) },
  {
    id: 'all-equal',
    apply: (s) => {
      const rows = rowsOf(s);
      return rows ? withRows(s, mapNumbers(rows, () => 42)) : null;
    },
  },
  {
    id: 'negatives',
    apply: (s) => {
      const rows = rowsOf(s);
      return rows ? withRows(s, mapNumbers(rows, (n) => -Math.abs(n))) : null;
    },
  },
  {
    id: 'mixed-sign',
    apply: (s) => {
      const rows = rowsOf(s);
      return rows ? withRows(s, mapNumbers(rows, (n, i) => (i % 2 === 0 ? n : -n))) : null;
    },
  },
  {
    id: 'huge-numbers',
    apply: (s) => {
      const rows = rowsOf(s);
      return rows ? withRows(s, mapNumbers(rows, (n) => n * 1.23456789e9)) : null;
    },
  },
  {
    id: 'tiny-numbers',
    apply: (s) => {
      const rows = rowsOf(s);
      return rows ? withRows(s, mapNumbers(rows, (n) => n * 1e-7)) : null;
    },
  },
];

/**
 * Configuration-path permutations. Non-default variants are crossed with the
 * hostile data mutators, but only a representative size/theme subset, so new
 * renderer branches are covered without exploding the suite.
 */
export const STRESS_VARIANTS: StressVariant[] = [
  { id: 'default', apply: (s) => s },
  {
    id: 'stacked',
    apply: (s) => {
      if (s.type !== 'bar' && s.type !== 'area') return null;
      const spec = withStressSeries(s);
      return spec ? ({ ...spec, stack: true } as ChartSpec) : null;
    },
  },
  {
    id: 'horizontal',
    apply: (s) => (s.type === 'bar' ? ({ ...s, orientation: 'horizontal' } as ChartSpec) : null),
  },
  { id: 'log-y', apply: withLogY },
  {
    id: 'pie-donut',
    apply: (s) => (s.type === 'pie' ? ({ ...s, donut: 0.55 } as ChartSpec) : null),
  },
  {
    id: 'pie-labels-inside',
    apply: (s) => (s.type === 'pie' ? ({ ...s, labels: { placement: 'inside', content: 'percent' } } as ChartSpec) : null),
  },
  {
    id: 'pie-labels-outside',
    apply: (s) =>
      s.type === 'pie'
        ? ({ ...s, labels: { placement: 'outside', content: 'category-percent', connector: 'muted' } } as ChartSpec)
        : null,
  },
  {
    id: 'pie-labels-auto',
    apply: (s) => (s.type === 'pie' ? ({ ...s, labels: { placement: 'auto' } } as ChartSpec) : null),
  },
  ...(['top', 'bottom', 'left', 'right'] as const).map((position): StressVariant => ({
    id: `legend-${position}`,
    apply: (s) => {
      const spec = s.type === 'pie' ? cloneSpec(s) : (withStressSeries(s) ?? null);
      return spec ? ({ ...spec, legend: { position } } as ChartSpec) : null;
    },
  })),
  {
    id: 'legend-false',
    apply: (s) => {
      const spec = s.type === 'pie' ? cloneSpec(s) : (withStressSeries(s) ?? null);
      return spec ? ({ ...spec, legend: false } as ChartSpec) : null;
    },
  },
  { id: 'facet', apply: withFacetRows },
  {
    id: 'trendline',
    apply: (s) =>
      (s.type === 'scatter' || s.type === 'line' || s.type === 'area') && compactCartesianRows(s)
        ? ({ ...s, trendline: true } as ChartSpec)
        : null,
  },
  {
    id: 'insights',
    apply: (s) =>
      (s.type === 'line' || s.type === 'area' || s.type === 'bar') && compactCartesianRows(s)
        ? ({ ...s, insights: true } as ChartSpec)
        : null,
  },
  {
    id: 'sketch',
    apply: (s) =>
      s.type === 'line' || s.type === 'area' || s.type === 'bar' || s.type === 'scatter'
        ? compactCartesianRows(s)
          ? ({ ...s, sketch: true } as ChartSpec)
          : null
        : ({ ...s, sketch: true } as ChartSpec),
  },
  { id: 'annotations', apply: withPointAnnotation },
];

/** Container shapes: a dashboard tile, a card, a full chart, and a wide banner. */
export const STRESS_SIZES: { id: string; size: Size }[] = [
  { id: 'tile', size: { width: 240, height: 160 } },
  { id: 'card', size: { width: 380, height: 260 } },
  { id: 'full', size: { width: 820, height: 460 } },
  { id: 'banner', size: { width: 980, height: 300 } },
];

export const STRESS_THEMES = ['light', 'dark'] as const;

const STRESS_VARIANT_SIZES = new Set(['full']);
const STRESS_VARIANT_THEMES = new Set<(typeof STRESS_THEMES)[number]>(['light']);

export interface StressCase {
  type: ChartType;
  mutation: string;
  variant: string;
  sizeId: string;
  size: Size;
  theme: (typeof STRESS_THEMES)[number];
  spec: ChartSpec;
}

/** Expand the matrix: chart type × data mutator × config variant × size/theme subset. */
export function stressCases(): StressCase[] {
  const cases: StressCase[] = [];
  for (const info of listChartTypes()) {
    const base = starterSpec(info.type);
    for (const mutator of STRESS_MUTATORS) {
      const mutated = mutator.apply(base);
      if (!mutated) continue;
      for (const variant of STRESS_VARIANTS) {
        const varied = validVariant(variant.apply(mutated));
        if (!varied) continue;
        for (const { id: sizeId, size } of STRESS_SIZES) {
          if (variant.id !== 'default' && !STRESS_VARIANT_SIZES.has(sizeId)) continue;
          for (const theme of STRESS_THEMES) {
            if (variant.id !== 'default' && !STRESS_VARIANT_THEMES.has(theme)) continue;
            cases.push({
              type: info.type,
              mutation: mutator.id,
              variant: variant.id,
              sizeId,
              size,
              theme,
              // Title + legend compete for the same space as the marks, so keep
              // them on: chrome pressure is exactly what we want to stress.
              spec: { ...varied, theme, title: info.type } as ChartSpec,
            });
          }
        }
      }
    }
  }
  return cases;
}
