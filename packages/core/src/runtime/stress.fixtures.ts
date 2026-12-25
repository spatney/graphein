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
import type { Datum, Size } from '../types';
import {
  mutationApplicability,
  stressExpectation,
  STRESS_MUTATION_IDS,
  STRESS_VARIANT_IDS,
  STRESS_VARIANT_MUTATIONS,
  typeCoverage,
  type StressExpectation,
  type StressMutationId,
  type StressVariantId,
} from './stress.coverage';

/** One named transformation of a starter spec into a harder case. */
export interface StressMutator {
  id: StressMutationId;
  /** Returns null when the mutation doesn't apply to this spec's shape. */
  apply(spec: ChartSpec): ChartSpec | null;
}

/** One named configuration-path permutation for a stress spec. */
export interface StressVariant {
  id: StressVariantId;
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

function measures(spec: ChartSpec, fn: (value: number, i: number) => unknown): ChartSpec {
  const fields = typeCoverage(spec.type).numeric;
  return withRows(spec, mapCells(rowsOf(spec) ?? [], (value, key, i) => fields.includes(key) ? fn(Number(value), i) : value));
}

function labels(spec: ChartSpec, fn: (value: string) => string): ChartSpec {
  const fields = typeCoverage(spec.type).nominal;
  const out = {
    ...withRows(spec, mapCells(rowsOf(spec) ?? [], (value, key) => fields.includes(key) ? fn(String(value)) : value)),
    title: fn(typeof spec.title === 'string' ? spec.title : spec.title?.text ?? spec.type),
  } as ChartSpec;
  if (out.type === 'choropleth') {
    const featureId = out.featureId ?? 'id';
    out.geo = {
      ...out.geo,
      features: out.geo.features.map((feature) => ({
        ...feature,
        properties: { ...feature.properties, [featureId]: fn(String(feature.properties?.[featureId])) },
      })),
    };
  }
  return out;
}

/** Deterministic distributions with type-specific keys, preserving topology and date validity. */
function repeatedRows(spec: ChartSpec, count: number): ChartSpec {
  const source = rowsOf(spec)!;
  const profile = typeCoverage(spec.type);
  const data = Array.from({ length: count }, (_, i) => {
    const row = { ...source[i % source.length] } as Record<string, unknown>;
    for (const field of profile.numeric) {
      const base = Number(row[field]);
      row[field] = Math.abs(base) * (0.65 + ((i * 17) % 37) / 40);
    }
    for (const [index, field] of profile.nominal.entries()) {
      if ((spec.type === 'slope' && field === 'period') || (spec.type === 'dumbbell' && field === 'group') ||
        (spec.type === 'radar' && field === 'product')) continue;
      if (spec.type === 'heatmap') row[field] = `${index ? 'Hour' : 'Day'} ${index ? i % 25 : Math.floor(i / 25)}`;
      else if (spec.type === 'matrix') row[field] = `${index ? 'Segment' : 'Region'} ${index ? i % 8 : Math.floor(i / 8)}`;
      else if (profile.kind === 'pair') row[field] = `Group ${Math.floor(i / 2)}`;
      // Copies of a graph keep their nodes' groups.
      else if (profile.kind === 'flow') row[field] = field === 'team' ? row[field] : `${row[field]} ${Math.floor(i / source.length)}`;
      else row[field] = `${row[field]} ${i}`;
    }
    for (const field of profile.temporal) {
      const calendarDates = spec.type === 'calendarHeatmap' || spec.type === 'dateRange';
      const iso = new Date(Date.UTC(2024, 0, 1) + i * (calendarDates ? 86_400_000 : 3_600_000)).toISOString();
      row[field] = calendarDates ? iso.slice(0, 10) : iso;
    }
    if (spec.type === 'scatter') {
      row.price = i % 240 + Math.sin(i * 0.17);
      row.demand = 40 + (i % 120) * 0.4 + Math.cos(i * 0.13) * 15;
    }
    if (spec.type === 'histogram') row.value = 10 + Math.log1p((i * 13) % 997) * 8;
    return row as Datum;
  });
  return withRows(spec, data);
}

function ordinarySpec(spec: ChartSpec): ChartSpec {
  if (spec.type === 'line' || spec.type === 'area') {
    const field = typeCoverage(spec.type).numeric[0];
    return withRows(spec, Array.from({ length: 12 }, (_, i) => ({
      month: `2024-${String(i + 1).padStart(2, '0')}`,
      [field]: 120 + i * 8 + Math.round(Math.sin(i) * 12),
    })));
  }
  if (spec.type === 'bar') return withRows(spec, ['North', 'South', 'West', 'East', 'Central', 'International'].map((region, i) => ({ region, sales: [120, 95, 140, 160, 83, 112][i] })));
  if (spec.type === 'combo') return withRows(spec, ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].map((month, i) => ({ month, revenue: 120 + i * 12, margin: 0.25 + i * 0.01 })));
  if (spec.type === 'pie') return withRows(spec, ['Direct', 'Partner', 'Search', 'Social', 'Email'].map((channel, i) => ({ channel, share: [45, 25, 18, 8, 4][i] })));
  if (spec.type === 'heatmap') return withRows(spec, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].flatMap((day, d) =>
    ['09:00', '12:00', '15:00', '18:00'].map((hour, h) => ({ day, hour, activity: 8 + d * 3 + h * 2 }))));
  if (spec.type === 'funnel') return withRows(spec, ['Visitors', 'Trials', 'Activated', 'Subscribed', 'Retained'].map((stage, i) => ({ stage, users: [1000, 600, 350, 210, 150][i] })));
  if (spec.type === 'treemap') return withRows(spec, ['Cloud', 'Devices', 'Support', 'Services', 'Licensing', 'Training', 'Partners', 'Other'].map((category, i) => ({ category, value: [55, 30, 21, 18, 13, 10, 5, 3][i] })));
  if (spec.type === 'calendarHeatmap') return withRows(spec, Array.from({ length: 12 }, (_, i) => ({ date: `2024-${String(i + 1).padStart(2, '0')}-15`, value: 3 + (i * 7) % 11 })));
  if (spec.type === 'waterfall') return withRows(spec, [
    { stage: 'Opening', change: 120 }, { stage: 'New sales', change: 54 },
    { stage: 'Expansion', change: 32 }, { stage: 'Churn', change: -18 },
    { stage: 'Refunds', change: -9 }, { stage: 'Operating cost', change: -26 },
  ]);
  if (spec.type === 'matrix') return withRows(spec, ['North', 'South'].flatMap((region, r) =>
    ['Consumer', 'Business', 'Enterprise'].map((segment, s) => ({ region, segment, sales: 90 + r * 25 + s * 18 }))));
  if (spec.type === 'box' || spec.type === 'violin') {
    const source = rowsOf(spec)!;
    const [group] = typeCoverage(spec.type).nominal;
    return withRows(spec, (repeatedRows(spec, 12).data as Datum[]).map((row, i) => ({ ...row, [group]: source[i % source.length][group] })));
  }
  if (spec.type === 'choropleth') return measures(spec, (value, i) => value + i * 5);
  if (typeCoverage(spec.type).kind === 'value') return measures(spec, (value, i) => value * (i ? 1.08 : 0.92));
  return repeatedRows(spec, spec.type === 'sankey' ? 6 : typeCoverage(spec.type).kind === 'pair' ? 8 : 12);
}

function missingValues(spec: ChartSpec, value: unknown): ChartSpec {
  const profile = typeCoverage(spec.type);
  const fields = profile.numeric.length ? profile.numeric : [...profile.nominal, ...profile.temporal];
  const rows = rowsOf(spec)!;
  return withRows(spec, rows.map((row, i) => i === rows.length - 1
    ? Object.fromEntries(Object.entries(row).map(([key, cell]) => [key, fields.includes(key) ? value : cell]))
    : { ...row }));
}

function yFieldOf(spec: ChartSpec): string | null {
  const field = (spec as { encoding?: { y?: { field?: unknown } } }).encoding?.y?.field;
  return typeof field === 'string' ? field : null;
}

function xFieldOf(spec: ChartSpec): string | null {
  const field = (spec as { encoding?: { x?: { field?: unknown } } }).encoding?.x?.field;
  return typeof field === 'string' ? field : null;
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
  if (!yField || !compactCartesianRows(spec)) return null;
  return {
    ...spec,
    encoding: {
      ...spec.encoding,
      y: { ...spec.encoding.y, scale: { type: 'log' } },
    },
  } as ChartSpec;
}

/**
 * The permutation set. Each is a distinct way real data breaks a chart, not a
 * random fuzz — a failure here names the exact condition that broke.
 */
export const STRESS_MUTATORS: StressMutator[] = [
  { id: 'baseline', apply: (s) => s },
  { id: 'ordinary', apply: ordinarySpec },
  {
    id: 'long-labels',
    apply: (s) => labels(s, (v) => `${LONG_LABEL} ${v}`),
  },
  {
    id: 'unicode-labels',
    apply: (s) => labels(s, (v) => `${CJK_LABEL}e\u0301 👩🏽‍💻 ${v}`),
  },
  {
    id: 'many-categories',
    apply: (s) => repeatedRows(s, 44),
  },
  {
    id: 'single-row',
    apply: (s) => {
      const rows = rowsOf(s);
      return rows ? withRows(s, [rows[0]]) : null;
    },
  },
  { id: 'empty-data', apply: (s) => (rowsOf(s) ? withRows(s, []) : null) },
  { id: 'all-equal', apply: (s) => measures(s, () => 42) },
  { id: 'zero', apply: (s) => measures(s, () => 0) },
  { id: 'negatives', apply: (s) => measures(s, (n) => -Math.abs(n)) },
  { id: 'mixed-sign', apply: (s) => measures(s, (n, i) => i % 2 === 0 ? n : -n) },
  { id: 'huge-numbers', apply: (s) => measures(s, (n) => n * 1.23456789e9) },
  { id: 'tiny-numbers', apply: (s) => measures(s, (n) => n * 1e-7) },
  { id: 'null-values', apply: (s) => missingValues(s, null) },
  { id: 'blank-values', apply: (s) => missingValues(s, ' ') },
  {
    id: 'heterogeneous-rows',
    apply: (s) => withRows(s, [{ note: 'A heterogeneous first row carries no encoded fields.' }, ...rowsOf(s)!]),
  },
  { id: 'partially-invalid', apply: (s) => missingValues(s, 'not-a-number') },
  { id: 'non-finite-strings', apply: (s) => missingValues(s, '1e309') },
  { id: 'all-unusable', apply: (s) => measures(s, () => 'not-a-number') },
  { id: 'numeric-strings', apply: (s) => measures(s, (n) => String(n)) },
  { id: 'skew', apply: (s) => measures(s, (n, i) => i === 0 ? Math.abs(n) * 100 : Math.abs(n) / 100) },
  { id: 'outlier', apply: (s) => measures(s, (n, i) => i === 0 ? Math.abs(n) * 1000 : n) },
  {
    id: 'duplicate-keys',
    apply: (s) => withRows(s, [...rowsOf(s)!, { ...rowsOf(s)![0] }]),
  },
  {
    id: 'sparse',
    apply: (s) => {
      const base = s.type === 'line' || s.type === 'area' ? repeatedRows(s, 12) : s;
      return withRows(base, rowsOf(base)!.filter((_row, i) => i !== 1 && i !== 4 && i !== 5));
    },
  },
  { id: 'dense-1k', apply: (s) => repeatedRows(s, 1000) },
  { id: 'dense-10k', apply: (s) => repeatedRows(s, 10000) },
  { id: 'dense-100k', apply: (s) => repeatedRows(s, 100000) },
  {
    id: 'time-boundaries',
    apply: (s) => {
      const dates = ['2024-02-28', '2024-02-29', '2024-03-10T01:30:00-08:00', '2024-03-10T03:30:00-07:00', '2024-11-03T01:30:00-07:00', '2024-11-03T01:30:00-08:00', '2024-12-31'];
      const rows = repeatedRows(s, dates.length).data as Datum[];
      return withRows(s, rows.map((row, i) => ({ ...row, ...Object.fromEntries(typeCoverage(s.type).temporal.map((field) => [field, dates[i]])) })));
    },
  },
  {
    id: 'invalid-dates',
    apply: (s) => withRows(s, rowsOf(s)!.map((row, i) => i === 1
      ? { ...row, ...Object.fromEntries(typeCoverage(s.type).temporal.map((field) => [field, 'not-a-date'])) }
      : row)),
  },
  { id: 'invalid-config', apply: (s) => ({ ...s, data: 'not-an-array' }) as unknown as ChartSpec },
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
  {
    id: 'manual-domain',
    apply: (s) => {
      if (s.type !== 'line' && s.type !== 'area' && s.type !== 'bar' && s.type !== 'scatter') return null;
      const yField = yFieldOf(s)!;
      const values = rowsOf(s)!.map((row) => Number(row[yField]));
      const maximum = Math.max(...values);
      return { ...s, encoding: { ...s.encoding, y: { ...s.encoding.y, scale: { domain: [0, maximum * 0.75], nice: false } } } } as ChartSpec;
    },
  },
  {
    id: 'literal-value',
    apply: (s) => s.type === 'kpi' || s.type === 'gauge' || s.type === 'bullet'
      ? { ...s, data: [], value: 0 }
      : null,
  },
];

/** Container shapes: a dashboard tile, a card, a full chart, and a wide banner. */
export const STRESS_SIZES: { id: string; size: Size }[] = [
  { id: 'tile', size: { width: 240, height: 160 } },
  { id: 'card', size: { width: 380, height: 260 } },
  { id: 'full', size: { width: 820, height: 460 } },
  { id: 'banner', size: { width: 980, height: 300 } },
];

export const STRESS_THEMES = ['light', 'dark'] as const;

export const STRESS_ORTHOGONAL_PAIRS = [
  { sizeId: 'tile', theme: 'dark' },
  { sizeId: 'full', theme: 'light' },
] as const;

export function stressPairs(mutation: StressMutationId, variant: StressVariantId) {
  if (mutation === 'invalid-config' || mutation === 'dense-100k') {
    return [{ sizeId: 'full', theme: 'light' as const }];
  }
  if (variant !== 'default' || mutation.startsWith('dense-')) return [...STRESS_ORTHOGONAL_PAIRS];
  return STRESS_SIZES.flatMap(({ id: sizeId }) => STRESS_THEMES.map((theme) => ({ sizeId, theme })));
}

export interface StressCase {
  type: ChartType;
  mutation: StressMutationId;
  variant: StressVariantId;
  sizeId: string;
  size: Size;
  theme: (typeof STRESS_THEMES)[number];
  spec: ChartSpec;
  expected: StressExpectation;
}

export interface StressCoverageEntry {
  type: ChartType;
  mutation: StressMutationId;
  applicable: boolean;
  reason: string;
  variants: { id: StressVariantId; pairs: (ReturnType<typeof stressPairs>[number] & { expected: StressExpectation })[] }[];
  variantExclusions: { id: StressVariantId; reason: string }[];
}

/** All type/condition decisions, including explicit reasons for inapplicable cases. */
export function stressCoverageManifest(): StressCoverageEntry[] {
  return listChartTypes().flatMap(({ type }) => STRESS_MUTATION_IDS.map((mutation) => {
    const applicability = mutationApplicability(type, mutation);
    const variants: StressVariantId[] = ['default', ...typeCoverage(type).variants];
    const selected = applicability.applicable
      ? variants.filter((variant) => STRESS_VARIANT_MUTATIONS[variant].includes(mutation))
      : [];
    return {
      type,
      mutation,
      ...applicability,
      variants: selected.map((id) => ({ id, pairs: stressPairs(mutation, id).map((pair) => ({ ...pair, expected: stressExpectation(type, mutation, id, pair.sizeId) })) })),
      variantExclusions: STRESS_VARIANT_IDS.filter((id) => !selected.includes(id)).map((id) => ({
        id,
        reason: !applicability.applicable
          ? applicability.reason
          : !variants.includes(id)
            ? 'Outside this type’s declared representative configuration subset; its default data/size/theme coverage is still required.'
            : `Bounded orthogonal coverage: this configuration is exercised with ${STRESS_VARIANT_MUTATIONS[id].join(', ')}, not every data mutation.`,
      })),
    };
  }));
}

/** Expand declared coverage. Invalid specs are retained for validation, never silently dropped. */
export function stressCases(): StressCase[] {
  const cases: StressCase[] = [];
  for (const entry of stressCoverageManifest()) {
    if (!entry.applicable) continue;
    const mutator = STRESS_MUTATORS.find(({ id }) => id === entry.mutation);
    if (!mutator) throw new Error(`Missing stress mutator ${entry.mutation}`);
    const mutated = mutator.apply(starterSpec(entry.type));
    if (!mutated) throw new Error(`Declared stress case disappeared: ${entry.type}/${entry.mutation}`);
    for (const variant of entry.variants) {
      const varied = STRESS_VARIANTS.find(({ id }) => id === variant.id)?.apply(mutated);
      if (!varied) throw new Error(`Declared stress variant disappeared: ${entry.type}/${entry.mutation}/${variant.id}`);
      for (const { sizeId, theme, expected } of variant.pairs) {
        const size = STRESS_SIZES.find(({ id }) => id === sizeId)!.size;
        cases.push({
          type: entry.type,
          mutation: entry.mutation,
          variant: variant.id,
          sizeId,
          size,
          theme,
          spec: { ...varied, theme } as ChartSpec,
          expected,
        });
      }
    }
  }
  return cases;
}
