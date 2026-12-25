import type { ChartType } from '../spec/types';

export const STRESS_MUTATION_IDS = [
  'baseline', 'ordinary', 'long-labels', 'unicode-labels', 'many-categories',
  'single-row', 'empty-data', 'all-equal', 'zero', 'negatives', 'mixed-sign',
  'huge-numbers', 'tiny-numbers', 'null-values', 'blank-values',
  'heterogeneous-rows', 'partially-invalid', 'non-finite-strings', 'all-unusable', 'numeric-strings',
  'skew', 'outlier', 'duplicate-keys', 'sparse', 'dense-1k', 'dense-10k',
  'dense-100k', 'time-boundaries', 'invalid-dates', 'invalid-config',
] as const;

export type StressMutationId = (typeof STRESS_MUTATION_IDS)[number];

export const STRESS_VARIANT_IDS = [
  'default', 'stacked', 'horizontal', 'log-y', 'pie-donut',
  'pie-labels-inside', 'pie-labels-outside', 'pie-labels-auto',
  'legend-top', 'legend-bottom', 'legend-left', 'legend-right', 'legend-false',
  'facet', 'trendline', 'insights', 'sketch', 'annotations', 'manual-domain', 'literal-value',
] as const;

export type StressVariantId = (typeof STRESS_VARIANT_IDS)[number];

interface TypeCoverage {
  /** Starter field roles: identifiers and dates must never be mutated as measures. */
  numeric: readonly string[];
  nominal: readonly string[];
  temporal: readonly string[];
  /** Fields every mutation leaves untouched, e.g. coordinates whose valid range is part of their meaning. */
  fixed?: readonly string[];
  kind: 'cartesian' | 'composition' | 'flow' | 'grid' | 'map' | 'pair' | 'value' | 'table' | 'control';
  sparse?: string;
  dense?: readonly number[];
  variants: readonly StressVariantId[];
}

const legends = ['legend-top', 'legend-bottom', 'legend-left', 'legend-right', 'legend-false'] as const;
const cartesian = [...legends, 'facet', 'sketch', 'annotations', 'log-y', 'manual-domain'] as const;
const sketch = ['sketch'] as const;

/**
 * Independently maintained inventory, checked against listChartTypes().
 * Adding a public type requires declaring its data semantics and config paths;
 * merely making a mutator return null cannot remove its required coverage.
 */
export const STRESS_TYPE_COVERAGE = {
  line: { numeric: ['users'], nominal: [], temporal: ['month'], kind: 'cartesian', sparse: 'Missing months and disconnected runs, without gap filling.', dense: [1000, 10000, 100000], variants: [...cartesian, 'trendline', 'insights'] },
  area: { numeric: ['revenue'], nominal: [], temporal: ['month'], kind: 'cartesian', sparse: 'Missing months in a filled time series.', dense: [1000, 10000], variants: [...cartesian, 'stacked', 'trendline', 'insights'] },
  bar: { numeric: ['sales'], nominal: ['region'], temporal: [], kind: 'cartesian', variants: [...cartesian, 'stacked', 'horizontal', 'insights'] },
  scatter: { numeric: ['price', 'demand'], nominal: [], temporal: [], kind: 'cartesian', dense: [1000, 10000, 100000], variants: [...cartesian, 'trendline'] },
  combo: { numeric: ['revenue', 'margin'], nominal: ['month'], temporal: [], kind: 'cartesian', variants: sketch },
  histogram: { numeric: ['value'], nominal: [], temporal: [], kind: 'cartesian', dense: [1000, 10000], variants: sketch },
  pie: { numeric: ['share'], nominal: ['channel'], temporal: [], kind: 'composition', variants: [...legends, 'pie-donut', 'pie-labels-inside', 'pie-labels-outside', 'pie-labels-auto', 'sketch'] },
  heatmap: { numeric: ['activity'], nominal: ['day', 'hour'], temporal: [], kind: 'grid', sparse: 'Unobserved cells are not observed zeroes.', dense: [1000], variants: sketch },
  funnel: { numeric: ['users'], nominal: ['stage'], temporal: [], kind: 'composition', variants: sketch },
  kpi: { numeric: ['revenue'], nominal: [], temporal: [], kind: 'value', variants: ['sketch', 'literal-value'] },
  treemap: { numeric: ['value'], nominal: ['category'], temporal: [], kind: 'composition', variants: sketch },
  gauge: { numeric: ['attainment'], nominal: [], temporal: [], kind: 'value', variants: ['sketch', 'literal-value'] },
  bullet: { numeric: ['revenue'], nominal: [], temporal: [], kind: 'value', variants: ['sketch', 'literal-value'] },
  calendarHeatmap: { numeric: ['value'], nominal: [], temporal: ['date'], kind: 'grid', sparse: 'Calendar holes and leap-day boundaries.', variants: sketch },
  waterfall: { numeric: ['change'], nominal: ['stage'], temporal: [], kind: 'cartesian', variants: sketch },
  slope: { numeric: ['score'], nominal: ['period', 'segment'], temporal: [], kind: 'pair', sparse: 'One series lacks its second endpoint.', variants: sketch },
  dumbbell: { numeric: ['value'], nominal: ['category', 'group'], temporal: [], kind: 'pair', sparse: 'One category lacks its comparison group.', variants: sketch },
  table: { numeric: ['sales'], nominal: ['region'], temporal: [], kind: 'table', sparse: 'Missing cells remain distinct from zero.', dense: [1000], variants: sketch },
  matrix: { numeric: ['sales'], nominal: ['region', 'segment'], temporal: [], kind: 'table', sparse: 'Absent row/column intersections are not invented.', dense: [1000], variants: sketch },
  box: { numeric: ['latency'], nominal: ['tier'], temporal: [], kind: 'cartesian', variants: sketch },
  violin: { numeric: ['wait'], nominal: ['plan'], temporal: [], kind: 'cartesian', variants: sketch },
  sankey: { numeric: ['value'], nominal: ['source', 'target'], temporal: [], kind: 'flow', variants: sketch },
  network: { numeric: ['projects'], nominal: ['person', 'colleague', 'team'], temporal: [], kind: 'flow', dense: [1000, 10000], variants: sketch },
  choropleth: { numeric: ['value'], nominal: ['region'], temporal: [], kind: 'map', sparse: 'A geometry has no joined observation.', variants: sketch },
  radar: { numeric: ['score'], nominal: ['attribute', 'product'], temporal: [], kind: 'pair', sparse: 'One series lacks a spoke value.', variants: sketch },
  gantt: { numeric: [], nominal: ['task', 'team'], temporal: ['start', 'end'], kind: 'cartesian', sparse: 'Tasks are missing from the plan; their lanes are not invented.', variants: sketch },
  sunburst: { numeric: ['revenue'], nominal: ['region', 'country'], temporal: [], kind: 'composition', variants: sketch },
  candlestick: { numeric: ['open', 'high', 'low', 'close'], nominal: [], temporal: ['date'], kind: 'cartesian', sparse: 'Missing trading days, without gap filling.', dense: [1000], variants: sketch },
  bubbleMap: { numeric: ['customers'], nominal: ['city'], temporal: [], fixed: ['lon', 'lat'], kind: 'map', variants: sketch },
  radialBar: { numeric: ['pct'], nominal: ['goal'], temporal: [], kind: 'composition', variants: sketch },
  dropdown: { numeric: [], nominal: ['region'], temporal: [], kind: 'control', variants: sketch },
  search: { numeric: [], nominal: ['customer'], temporal: [], kind: 'control', variants: sketch },
  list: { numeric: [], nominal: ['category'], temporal: [], kind: 'control', dense: [1000], variants: sketch },
  range: { numeric: ['price'], nominal: [], temporal: [], kind: 'control', variants: sketch },
  dateRange: { numeric: [], nominal: [], temporal: ['date'], kind: 'control', variants: sketch },
} satisfies Record<ChartType, TypeCoverage>;

export function typeCoverage(type: ChartType): TypeCoverage {
  return STRESS_TYPE_COVERAGE[type];
}

export interface StressApplicability {
  applicable: boolean;
  reason: string;
}

/** Every excluded condition has a semantic explanation, not an implementation guard. */
export function mutationApplicability(type: ChartType, mutation: StressMutationId): StressApplicability {
  const profile = typeCoverage(type);
  if (mutation === 'sparse') {
    return { applicable: !!profile.sparse, reason: profile.sparse ?? 'This visual has no missing adjacency, pair, cell, or join to preserve.' };
  }
  if (mutation.startsWith('dense-')) {
    const rows = Number(mutation.slice(6).replace('k', '000'));
    return {
      applicable: profile.dense?.includes(rows) === true,
      reason: profile.dense?.includes(rows) ? `${rows} deterministic observations exercise reduction/windowing.` : 'Large-input coverage is bounded to meaningful reduction, binning, cell, and windowing paths.',
    };
  }
  if (mutation === 'time-boundaries' || mutation === 'invalid-dates') {
    return { applicable: profile.temporal.length > 0, reason: profile.temporal.length ? 'An encoded temporal field exercises local dates, offsets, and date validity.' : 'No temporal field is encoded; changing category strings to dates would test another meaning.' };
  }
  if (['zero', 'negatives', 'mixed-sign', 'huge-numbers', 'tiny-numbers', 'all-equal', 'numeric-strings', 'skew', 'outlier', 'partially-invalid', 'non-finite-strings', 'all-unusable'].includes(mutation)) {
    return { applicable: profile.numeric.length > 0, reason: profile.numeric.length ? 'Mutate measures only; preserve identifiers, topology, and dates.' : 'No numeric measure; null, blank, heterogeneous, and empty cases cover this control instead.' };
  }
  if (mutation === 'many-categories' && type === 'choropleth') {
    return { applicable: false, reason: 'Repeating join identifiers would not create more map regions; sparse/missing joins have separate coverage.' };
  }
  if (mutation === 'many-categories' && profile.nominal.length === 0 && profile.temporal.length === 0) {
    return { applicable: false, reason: 'This starter has no categorical or temporal key. Repeating quantitative observations does not create categories; density and duplicate cases test those observations explicitly.' };
  }
  if (mutation === 'many-categories' && profile.nominal.length === 0) {
    return { applicable: true, reason: 'Many distinct temporal positions, preserving valid dates rather than renaming them as categories.' };
  }
  return { applicable: true, reason: 'Applies to this visual without changing its encoded field roles.' };
}

export const STRESS_VARIANT_MUTATIONS: Record<StressVariantId, readonly StressMutationId[]> = {
  default: STRESS_MUTATION_IDS,
  stacked: ['baseline', 'mixed-sign'],
  horizontal: ['baseline', 'long-labels', 'many-categories'],
  'log-y': ['baseline', 'tiny-numbers', 'negatives', 'mixed-sign', 'zero'],
  'pie-donut': ['baseline', 'skew'],
  'pie-labels-inside': ['baseline', 'skew'],
  'pie-labels-outside': ['baseline', 'long-labels'],
  'pie-labels-auto': ['baseline', 'many-categories'],
  'legend-top': ['baseline'],
  'legend-bottom': ['baseline'],
  'legend-left': ['baseline'],
  'legend-right': ['baseline'],
  'legend-false': ['baseline'],
  facet: ['baseline'],
  trendline: ['baseline'],
  insights: ['baseline'],
  sketch: ['baseline'],
  annotations: ['baseline'],
  'manual-domain': ['baseline'],
  'literal-value': ['baseline'],
};

export type StressRenderOutcome = 'represented' | 'empty' | 'unrepresentable' | 'zero-extent' | 'control' | 'partial' | 'skip';

export interface StressDiagnosticExpectation {
  code: string;
  reason: string;
  /** Bound per case, not an unlimited diagnostic waiver. */
  max: number;
  /** When true, at least one matching diagnostic must be observed. */
  required?: boolean;
  viewId?: string;
  scope?: 'dashboard-chrome';
  maxAffected?: number;
  details?: Record<string, unknown>;
}

export interface StressExpectation {
  validation: 'valid' | 'invalid';
  render: StressRenderOutcome;
  reason: string;
  diagnostics: StressDiagnosticExpectation[];
}

export function stressExpectation(type: ChartType, mutation: StressMutationId, variant: StressVariantId, sizeId?: string): StressExpectation {
  const profile = typeCoverage(type);
  const expected: StressExpectation = {
    validation: mutation === 'invalid-config' ? 'invalid' : 'valid',
    render: mutation === 'invalid-config' ? 'skip' : profile.kind === 'control' ? 'control' : 'represented',
    reason: 'Valid observations must remain represented; input rows are not a drawn-mark count.',
    diagnostics: [],
  };
  if (variant === 'literal-value') {
    expected.reason = 'A literal zero is a real value and needs no source rows; legacy markCount=0 must not imply an empty scorecard.';
  }
  if (mutation === 'empty-data') {
    expected.render = profile.kind === 'control' ? 'control' : 'empty';
    expected.reason = 'A deliberately empty dataset must be disclosed; a control may still render its input chrome.';
    expected.diagnostics.push({ code: 'empty-data', reason: expected.reason, max: 1, required: true });
  }
  if (mutation === 'all-unusable' || ((mutation === 'zero' || mutation === 'negatives') && ['composition', 'flow'].includes(profile.kind))) {
    expected.render = profile.kind === 'control' ? 'control' : 'unrepresentable';
    expected.reason = mutation === 'all-unusable'
      ? 'Every encoded measure is unusable, not a set of observed zeroes.'
      : 'Non-positive magnitudes cannot form a positive composition/flow; no aggregation or absolute-value conversion is allowed.';
  }
  if (type === 'table' && mutation === 'all-unusable') {
    expected.render = 'represented';
    expected.reason = 'A raw detail table can faithfully display nonnumeric strings; they are unusable as measures, not unusable as table cells.';
  }
  if (['null-values', 'blank-values', 'partially-invalid', 'non-finite-strings', 'invalid-dates', 'heterogeneous-rows'].includes(mutation) && profile.kind !== 'control') {
    expected.render = 'partial';
    expected.reason = 'Retain usable observations and explicitly disclose unavailable values.';
  }
  if (profile.kind === 'pair' && mutation === 'single-row') {
    expected.render = 'partial';
    expected.reason = 'The known endpoint is a valid point, but one row cannot establish a before/after segment; no second endpoint may be invented.';
  }
  if (type === 'area' && mutation === 'single-row') {
    expected.render = 'partial';
    expected.reason = 'A lone observation cannot enclose area. Preserve it as a point without inventing an interval or a filled region.';
  }
  if (mutation === 'zero' && type === 'bar') {
    expected.render = 'zero-extent';
    expected.reason = 'Observed zeroes have zero-height filled bars at the baseline; retain their rows and report the absence of visible fill, never claim missing values. Area boundaries and waterfall minimum-height marks remain represented cases.';
  }
  if (['composition', 'flow'].includes(profile.kind) && mutation === 'mixed-sign') {
    expected.render = 'partial';
    expected.reason = 'Positive magnitudes remain usable; non-positive composition/flow magnitudes are not representable.';
  }
  if (variant === 'manual-domain') {
    expected.render = 'partial';
    expected.reason = 'The caller deliberately clips observations with an explicit y domain; the harness must not silently remove that intent.';
    expected.diagnostics.push({ code: 'marks-clipped', reason: expected.reason, max: 1, required: true });
  }
  if (variant === 'log-y' && ['negatives', 'zero', 'mixed-sign'].includes(mutation)) {
    expected.render = mutation === 'mixed-sign' ? 'partial' : 'unrepresentable';
    expected.reason = 'The caller explicitly requested a logarithmic scale. Non-positive measures cannot be represented; positive rows must survive without changing scale or data.';
    if (type === 'area' && mutation === 'mixed-sign') {
      expected.render = 'partial';
      expected.reason = 'The non-positive middle observation splits this three-row logarithmic area into two isolated points. Preserve those points, but do not bridge the known gap or invent a filled area.';
    }
    expected.diagnostics.push({ code: 'unrepresented-data', reason: expected.reason, max: 1, required: true });
  }
  if (expected.render === 'unrepresentable' || expected.render === 'zero-extent' ||
      (profile.kind === 'control' && ['zero', 'all-equal', 'single-row', 'all-unusable'].includes(mutation))) {
    expected.diagnostics.push({ code: 'no-visible-marks', reason: expected.reason, max: 1 });
  }
  if (expected.render === 'unrepresentable' ||
      ['null-values', 'blank-values', 'partially-invalid', 'non-finite-strings', 'all-unusable', 'invalid-dates', 'heterogeneous-rows'].includes(mutation) ||
      (mutation === 'mixed-sign' && ['composition', 'flow'].includes(profile.kind)) ||
      (mutation === 'sparse' && ['pair', 'map'].includes(profile.kind))) {
    if (!expected.diagnostics.some(({ code }) => code === 'unrepresented-data')) {
      expected.diagnostics.push({
        code: 'unrepresented-data',
        reason: 'This named missing/invalid/nonrepresentable input explicitly permits omitted observations; complete row accounting is asserted independently.',
        max: 1,
      });
    }
  }
  if (mutation === 'long-labels' || mutation === 'unicode-labels') {
    expected.diagnostics.push({
      code: 'text-clipped',
      reason: 'The fixture deliberately supplies overlong/Unicode titles and category names; measured ellipsis is an explicit limitation, not a silently passing readability claim.',
      max: 1,
      maxAffected: 1 + Math.max(1, profile.nominal.length) * 12,
    });
  }
  if (sizeId === 'tile' && type === 'bar' && ['legend-left', 'legend-right', 'stacked', 'insights'].includes(variant)) {
    expected.diagnostics.push({
      code: 'axis-label-overlap',
      reason: 'Three categorical labels plus this explicit legend/annotation configuration cannot all fit a 240px tile; only diagnosed label thinning is permitted.',
      max: 1,
    });
  }
  const denseRows = mutation.startsWith('dense-') ? Number(mutation.slice(6).replace('k', '000')) : 0;
  const many = mutation === 'many-categories';
  const long = mutation === 'long-labels' || mutation === 'unicode-labels';
  const small = sizeId === 'tile' || sizeId === 'card';
  const suppress = (role: string, reason: string, maxAffected: number, explanation: string, max = 2) => {
    expected.diagnostics.push({ code: 'labels-suppressed', max, maxAffected, details: { role, reason }, reason: explanation });
  };
  const crowdedAxes = many || denseRows > 0 || (long && profile.nominal.length > 0) ||
    (type === 'bar' && sizeId === 'tile' && ['legend-left', 'legend-right'].includes(variant));
  if (crowdedAxes && ['bar', 'heatmap', 'waterfall', 'slope', 'dumbbell', 'box', 'violin'].includes(type)) {
    const count = denseRows ? 65 : many ? 44 : 8;
    const reason = 'The named high-cardinality/long-label fixture exceeds the finite categorical label band. Bounded identifying-label suppression must stay visible as a warning.';
    suppress('axis-label', 'collision', count, reason);
    suppress('axis-label', 'unreadable', count, reason);
    expected.diagnostics.push({ code: 'axis-label-overlap', max: 1, reason });
  }
  if ((many || long || ['skew', 'outlier'].includes(mutation) || (mutation === 'ordinary' && small)) &&
      ['pie', 'funnel', 'treemap'].includes(type)) {
    const count = many ? 44 : mutation === 'ordinary' ? 8 : 3;
    const reason = 'These explicit tiny shares/tiles, crowded stages, or long category names cannot all carry identifying text in the available area; the omission must be disclosed rather than counted as clean.';
    suppress('data-label', 'space', count, reason);
    suppress('data-label', 'unreadable', count, reason);
    if (type === 'treemap' && !long) expected.diagnostics.push({ code: 'text-clipped', max: 1, maxAffected: count, reason });
  }
  if (['table', 'matrix', 'list'].includes(type) && (many || denseRows || mutation === 'ordinary')) {
    const rows = denseRows || (many ? 44 : 12);
    const reason = 'A static table/list snapshot has no browser scroll affordance. Truncated rows/cells must be counted and disclosed; source data is retained unchanged.';
    suppress('data-label', 'static-viewport', rows * 2, reason);
    if (type === 'matrix') suppress('axis-label', 'static-viewport', rows * 2, reason);
    expected.diagnostics.push({ code: 'unrepresented-data', max: 1, reason });
  }
  if (type === 'matrix' && mutation === 'huge-numbers' && sizeId === 'tile') {
    const reason = 'Twelve-digit aggregates are shown at full precision (table values are never ellipsized), so a 240px static tile cannot hold every value column. The trailing column and its header are dropped and disclosed by the continuation cue; the browser table scrolls instead.';
    suppress('data-label', 'static-viewport', 2, reason, 1);
    suppress('axis-label', 'static-viewport', 1, reason, 1);
  }
  if (many && type === 'waterfall') expected.diagnostics.push({
    code: 'text-clipped', max: 1, maxAffected: 88,
    reason: 'Forty-four stages each have a category and signed-delta label. Both sets cannot retain full text in a finite band; every shortening must be disclosed.',
  });
  if (type === 'pie' && many) suppress('legend', 'space', 44,
    'Forty-four slices cannot all have a legend entry in this finite frame; the documented overflow cue and identifying-label omission remain observable.');
  if (['gantt', 'radialBar', 'sunburst'].includes(type) && (many || (mutation === 'ordinary' && sizeId === 'tile'))) {
    const measured = !many ? 6 : sizeId === 'tile' ? 38 : (type === 'gantt' ? { card: 33, full: 12, banner: 14 } : { card: 32, full: 25, banner: 32 })[sizeId as 'card' | 'full' | 'banner'];
    suppress('legend', 'space', measured,
      'Twelve (ordinary, 240×160 tile) or forty-four distinct groups/categories cannot all have a legend entry in this finite frame. The measured “+N more” overflow must stay disclosed; every bar, arc or ring is still drawn and hoverable.', 1);
  }
  if (type === 'radar' && many && sizeId !== 'full') {
    suppress('axis-label', 'collision', sizeId === 'tile' ? 13 : 4,
      'The forty-four-row fixture pairs into twenty-two spokes. Around a radar this compact their names cannot all sit at the rim without colliding, so at most the measured spoke names are hidden and disclosed; full-size coverage must retain every name.', 1);
  }
  if (type === 'combo' && (many || long)) {
    const reason = 'The named dual-axis fixture has 44 category positions or deliberately overlong category names. Its remaining categorical ticks may be thinned, with exact disclosed counts; mark-only layers must not double-count those omissions.';
    suppress('axis-label', 'unreadable', many ? 44 : 3, reason, 1);
    suppress('axis-label', 'collision', many ? 44 : 3, reason, 1);
  }
  if ((type === 'combo' || type === 'waterfall') && mutation === 'huge-numbers' && sizeId === 'tile') {
    suppress('axis-label', 'collision', 1,
      'This named extreme-magnitude tile reserves gutters for large numeric values (and preserves the combo layer’s explicit percent format). One categorical tick may be thinned to keep the remaining labels readable; full/card/banner cases have no such allowance.', 1);
  }
  if (type === 'slope' && ((mutation === 'long-labels' && small) || (mutation === 'unicode-labels' && sizeId === 'tile'))) {
    suppress('data-label', 'unreadable', 2,
      'Both deliberately long series identifiers exceed the bounded endpoint gutters at this size. Their loss must remain a warning; ordinary short names have no such allowance.', 1);
  }
  if (type === 'slope' && many && sizeId !== 'full') {
    const maximum = sizeId === 'tile' ? 16 : sizeId === 'card' ? 10 : 7;
    suppress('data-label', 'space', maximum,
      'This fixture contains 22 paired series. After prioritizing their names over optional values, the finite vertical label band still requires these measured omissions; full-height coverage must retain every name.', 1);
  }
  if (type === 'dumbbell' && long && sizeId === 'tile') {
    suppress('legend', 'space', 2,
      'The two deliberately long comparison-group names exceed the tile legend capacity; their counted omission and overflow cue must remain visible.', 1);
  }
  if (type === 'network' && sizeId === 'tile' && (long || many || mutation === 'ordinary')) {
    suppress('legend', 'space', long ? 3 : 2,
      'The tile has one legend row. Three deliberately long group names, or three ordinary ones plus “Ungrouped” for a node no row describes, cannot all sit in it; the counted “+N more” must remain visible.', 1);
  }
  if (type === 'sankey' && long) {
    if (mutation === 'long-labels' || sizeId !== 'banner') {
      suppress('data-label', 'unreadable', small ? 4 : 2,
        'Four deliberately long node names compete with the flow columns and bounded outer gutters. Only the named long-label fixture permits these counted identifying-label omissions.', 1);
    } else {
      suppress('data-label', 'collision', 1,
        'One long Unicode node label cannot be placed in the shallow banner without overlap; omit and disclose it rather than draw colliding text.', 1);
    }
  }
  if (type === 'sankey' && many && sizeId === 'tile') {
    suppress('data-label', 'unreadable', 23,
      'The 44-link fixture produces 59 nodes in four columns. Their names cannot all fit the 240×160 tile; at most the measured 23 omissions are permitted, never silent loss.', 1);
  }
  if (variant === 'facet') {
    const reason = 'These four explicitly one-column panels have compact per-panel heights even in the full/light outer frame. Default axes/automatic legend may be omitted with a warning; all four captions, positive plots, source rows, and explicit configuration must remain intact.';
    suppress('axis-title', 'frame', 8, reason);
    suppress('axis-label', 'space', 48, `${reason} Each of the four panels has at most twelve generated ticks per axis.`);
    suppress('legend', 'frame', 4, reason);
    suppress('legend', 'space', 4, reason);
  }
  if (['slope', 'dumbbell', 'heatmap', 'choropleth', 'radar'].includes(type) && mutation === 'duplicate-keys') expected.diagnostics.push({
    code: 'unrepresented-data', max: 1,
    reason: 'Repeated encoded positions/joins are an explicit unresolved data decision; discarded duplicates must be counted, never silently aggregated.',
  });
  if ((type === 'range' && ['null-values', 'blank-values', 'partially-invalid', 'non-finite-strings'].includes(mutation)) ||
      (type === 'dateRange' && ['null-values', 'blank-values', 'invalid-dates'].includes(mutation))) {
    expected.diagnostics.push({
      code: 'no-visible-marks', max: 1,
      reason: 'Only one usable bound remains, so no non-zero numeric/date range exists; the control must explain its unavailable range instead of inventing a bound.',
    });
  }
  return expected;
}
