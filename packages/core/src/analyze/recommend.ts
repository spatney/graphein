import type { ChartSpec, ChartType, Encoding, FieldDef } from '../spec/types';
import { validateSpec } from '../spec/validate';
import { isCalendarNames, type Transform } from '../spec/transform';
import type { Datum, Size } from '../types';
import { getField, toDate, toNumber, uniqueValues } from '../util/data';
import { isMissingValue, profileData, profileEncoding } from '../util/profile';
import { holdsYears } from '../util/years';
import { measureSize, readTable, sharesAxis, unfoldTable, withFormats, type ReadTable, type UnfoldedTable } from './tableShape';
import type {
  ColumnProfile, DataFinding, DatasetProfile, DetailedColumnProfile, EncodingProfile, ProfileEncoding,
} from '../util/profile';

export { profileColumns, profileData } from '../util/profile';
export type {
  ColumnProfile, DataFinding, DatasetProfile, DetailedColumnProfile, EncodingProfile,
  NumericEvidence, ProfileEncoding, ProfileField, ProfileOptions, TemporalEvidence, TypeAmbiguity,
} from '../util/profile';

export interface RecommendationEvidence {
  columns: DetailedColumnProfile[];
  sampling: DatasetProfile['sampling'];
  encoding?: EncodingProfile;
  intent?: RecommendOptions['intent'];
  targetSize?: Size;
}

export interface RecommendedChart {
  spec: ChartSpec;
  score: number;
  rationale: string;
  /** A valid candidate can still need an explicit meaning/field decision. */
  status?: 'ready' | 'needs-decision';
  findings?: DataFinding[];
  evidence?: RecommendationEvidence;
  alternatives?: ChartType[];
}

export interface RecommendOptions {
  intent?: 'trend' | 'comparison' | 'distribution' | 'relationship' | 'composition';
  maxResults?: number;
  /** Layout guidance only; no data is filtered or grouped to fit this size. */
  targetSize?: Size;
}

export interface RecommendationResult {
  recommendations: RecommendedChart[];
  profile: DatasetProfile;
  findings: DataFinding[];
  status: 'ready' | 'needs-decision' | 'no-candidate';
}

type Intent = NonNullable<RecommendOptions['intent']>;
type Family = Intent | 'density' | 'value';

interface Candidate {
  spec: ChartSpec;
  score: number;
  rationale: string;
  family: Family;
}

/** A column's name as a person would write it: `order_date` is "Order Date". */
export function fieldTitle(text: string): string {
  return text
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

function fieldDef(profile: ColumnProfile): FieldDef {
  return { field: profile.field, type: profile.type };
}

/** A stated intent decides between families; the base scores only order charts within one. */
function boost(score: number, family: Family, intent?: Intent): number {
  if (!intent) return score;
  const matches =
    family === intent ||
    (intent === 'comparison' && family === 'density');
  return matches ? 0.7 + score * 0.3 : score * 0.75;
}

function pushValid(candidates: Candidate[], candidate: Candidate, intent?: Intent) {
  const score = Number(boost(candidate.score, candidate.family, intent).toFixed(3));
  // Fields come from the profile, so only the structure needs checking, not every row.
  const { data = [] } = candidate.spec;
  if (!validateSpec({ ...candidate.spec, data: data.slice(0, 1) }).valid) return;
  candidates.push({ ...candidate, score });
}

function firstLowCardNominal(profiles: DetailedColumnProfile[], exclude = new Set<string>()): DetailedColumnProfile | undefined {
  return profiles.find((p) => p.type === 'nominal' && p.valid > 0 && p.cardinality <= 12 && !exclude.has(p.field));
}

function numericValues(data: Datum[], field: string): number[] {
  return data
    .map((row) => toNumber(getField(row, field)))
    .filter((value) => Number.isFinite(value));
}

function stringValues(data: Datum[], field: string): string[] {
  return data
    .map((row) => getField(row, field))
    .filter((value) => !isMissingValue(value))
    .map((value) => String(value));
}

function hasPositiveValues(data: Datum[], field: string): boolean {
  const values = numericValues(data, field);
  return values.length === data.length && values.length > 0 && values.every((value) => value > 0);
}

/** Whether a column name contains one of `words` as a whole word: `order_from` has "from", `customer` has no "to". */
function fieldNameMatches(field: string, words: readonly string[]): boolean {
  const parts = field.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u);
  return parts.some((part) => words.includes(part) || words.includes(part.replace(/s$/, '')));
}

function hasConversionVocabulary(values: string[]): boolean {
  const vocabulary = [
    'visit',
    'lead',
    'signup',
    'sign up',
    'register',
    'activate',
    'subscribe',
    'convert',
    'purchase',
    'checkout',
    'renew',
    'trial',
    'demo',
    'onboard',
  ];
  return values.some((value) => {
    const normalized = value.toLowerCase();
    return vocabulary.some((word) => normalized.includes(word));
  });
}

function isNearMonotoneDecreasing(values: number[]): boolean {
  if (values.length < 3) return false;
  let decreases = 0;
  for (let i = 1; i < values.length; i++) {
    if (values[i] <= values[i - 1] * 1.05) decreases++;
  }
  return decreases / (values.length - 1) >= 0.8;
}

export function distinctDates(data: Datum[], field: string): Date[] {
  return uniqueValues(data, field)
    .map(toDate)
    .filter((value): value is Date => value !== null)
    .sort((a, b) => a.getTime() - b.getTime());
}

function groupsWithAllValues(data: Datum[], groupField: string, valueField: string, expected: Set<string>): number {
  const groups = new Map<string, Set<string>>();
  for (const row of data) {
    const group = getField(row, groupField);
    const value = getField(row, valueField);
    if (isMissingValue(group) || isMissingValue(value)) continue;
    const key = String(group);
    const values = groups.get(key) ?? new Set<string>();
    values.add(String(value));
    groups.set(key, values);
  }
  let complete = 0;
  for (const values of groups.values()) {
    if ([...expected].every((value) => values.has(value))) complete++;
  }
  return complete;
}

function profileByName<T extends ColumnProfile>(profiles: readonly T[], words: readonly string[]): T | undefined {
  return profiles.find((profile) => fieldNameMatches(profile.field, words));
}

function hasFlowCycle(data: Datum[], source: string, target: string): boolean {
  const edges = new Map<string, Set<string>>();
  const indegree = new Map<string, number>();
  for (const row of data) {
    const from = String(getField(row, source));
    const to = String(getField(row, target));
    const targets = edges.get(from) ?? new Set<string>();
    if (!targets.has(to)) {
      targets.add(to);
      indegree.set(to, (indegree.get(to) ?? 0) + 1);
    }
    edges.set(from, targets);
    if (!indegree.has(from)) indegree.set(from, 0);
  }
  const queue = [...indegree].filter(([, degree]) => degree === 0).map(([node]) => node);
  for (let i = 0; i < queue.length; i++) {
    for (const target of edges.get(queue[i]) ?? []) {
      const degree = indegree.get(target)! - 1;
      indegree.set(target, degree);
      if (degree === 0) queue.push(target);
    }
  }
  return queue.length < indegree.size;
}

function candidateEncoding(spec: ChartSpec): ProfileEncoding {
  const encoding = ('encoding' in spec ? spec.encoding : {}) as Record<string, FieldDef | undefined>;
  const values = Object.values(encoding).filter((ref): ref is FieldDef => !!ref?.field);
  const key = (channels: string[]) => channels.map((channel) => encoding[channel]).filter((ref): ref is FieldDef => !!ref);
  switch (spec.type) {
    case 'line': case 'area': case 'bar':
      return { keys: key(['x', 'series']), values };
    case 'scatter':
      return { keys: key(['x', 'y', 'color']), values };
    case 'candlestick':
      return { keys: key(['x']), values };
    case 'combo':
      return { keys: key(['x']), values: [...values, ...spec.layers.map((layer) => layer.encoding.y)] };
    case 'heatmap':
      return { keys: key(['x', 'y']), values, complete: true };
    case 'slope':
      return { keys: key(['x', 'series']), values, complete: true };
    case 'dumbbell':
      return { keys: key(['category', 'group']), values, complete: true };
    case 'pie':
      return { keys: key(['color']), values };
    case 'funnel':
      return { keys: key(['stage']), values };
    case 'treemap':
      return { keys: key(['group', 'category']), values };
    case 'sankey': case 'network':
      return { keys: key(['source', 'target']), values };
    case 'matrix':
      return {
        keys: [...spec.rows, ...(spec.columns ?? [])],
        values: spec.values.map((value) => ({ field: value.field, type: 'quantitative' as const })),
        complete: true,
      };
    case 'kpi': case 'gauge': case 'bullet':
      return {
        keys: [],
        values: [spec.value, 'target' in spec ? spec.target : undefined]
          .filter((ref): ref is FieldDef => typeof ref === 'object' && ref !== null)
          .map((ref) => ({ field: ref.field, type: 'quantitative' as const })),
      };
    default:
      return { keys: [], values };
  }
}

function explainCandidate(candidate: Candidate, ctx: RecommendContext): RecommendedChart | undefined {
  const { data, profile, opts, quantitative: measures } = ctx;
  const { spec } = candidate;
  const refs = candidateEncoding(spec);
  const selected = new Set([...refs.keys, ...(refs.values ?? [])].map((ref) => typeof ref === 'string' ? ref : ref.field));
  if (spec.type === 'table') {
    for (const column of spec.columns ?? []) selected.add(column.field);
  }
  const columns = profile.columns.filter((column) => selected.has(column.field));
  const findings = profile.findings.filter((finding) => !finding.fields || finding.fields.some((field) => selected.has(field)));
  const encoding = selected.size && spec.type !== 'table'
    ? profileEncoding(data, refs, profile.columns, true) : undefined;
  if (encoding && encoding.usableRows === 0) return undefined;
  const add = (code: string, message: string, fields: string[], requiresDecision = true, count?: number) => {
    findings.push({ code, message, fields, requiresDecision, severity: requiresDecision ? 'warning' : 'info', ...(count === undefined ? {} : { count }) });
  };
  const unusedMeasures = measures.filter((column) => !selected.has(column.field));
  if (unusedMeasures.length && spec.type !== 'table') {
    add('measure-choice', `Other quantitative fields are plausible measures: ${unusedMeasures.map((column) => column.field).join(', ')}. Confirm the selected field roles; column order does not establish intent.`, measures.map((column) => column.field));
  }
  const unusedPositions = profile.columns.filter((column) =>
    (column.type === 'temporal' || column.type === 'ordinal') && column.valid > 0 && !selected.has(column.field));
  if (unusedPositions.length && columns.some((column) => column.type === 'temporal' || column.type === 'ordinal') && spec.type !== 'table') {
    add('position-choice', `Other ordered fields are plausible positions: ${unusedPositions.map((column) => column.field).join(', ')}. Confirm which date/order answers the question.`, unusedPositions.map((column) => column.field));
  }
  const unusedCategories = profile.columns.filter((column) => column.type === 'nominal' && column.valid > 0 && !selected.has(column.field));
  if (unusedCategories.length && columns.some((column) => column.type === 'nominal') && spec.type !== 'table') {
    add('category-choice', `Confirm the category/series roles; ${unusedCategories.map((column) => column.field).join(', ')} are also plausible grouping fields.`, unusedCategories.map((column) => column.field));
  }
  if (encoding?.missingRows) {
    add('incomplete-observations', `${encoding.missingRows} rows lack at least one required encoded value. The candidate preserves these rows; missing values are not zero.`, [...selected], true, encoding.missingRows);
  }
  if (encoding?.invalidRows) {
    add('invalid-observations', `${encoding.invalidRows} rows have an invalid encoded value and cannot supply a complete mark.`, [...selected], true, encoding.invalidRows);
  }
  if (encoding?.duplicateRows) {
    if (['pie', 'funnel', 'treemap', 'matrix'].includes(spec.type)) {
      add('aggregation-choice', `${spec.type} combines repeated encoded keys using its aggregation behavior. Confirm that summing these observations is meaningful; no input rows were pre-aggregated.`, encoding.keys, true, encoding.duplicateRows);
    } else if (spec.type === 'scatter' || spec.type === 'sankey') {
      add('overlapping-observations', 'Repeated encoded positions/links remain separate observations and can overlap.', encoding.keys, false, encoding.duplicateRows);
    } else {
      add('duplicate-keys', 'Several observations share an encoded position. Set an aggregate on the measure, split with a series, or choose a row-preserving display; this candidate does not decide for you.', encoding.keys, true, encoding.duplicateRows);
    }
  }
  if (encoding?.missingCombinations) {
    add('sparse-combinations', 'Some combinations of the observed categories are absent. Confirm whether the comparison is intentionally sparse; no combinations are filled.', encoding.keys, true, encoding.missingCombinations);
  }
  if ((spec.type === 'kpi' || spec.type === 'matrix') && data.length > 1 &&
    !findings.some((finding) => finding.code === 'aggregation-choice')) {
    add('aggregation-choice', 'This candidate proposes a sum. Confirm the aggregation is meaningful for this measure, or choose a different one.', columns.filter((column) => column.type === 'quantitative').map((column) => column.field));
  }
  if (spec.type === 'waterfall') {
    add('delta-semantics', 'Signed values alone do not establish ordered changes. Confirm that these rows are deltas in the intended order before using a running total.', [spec.encoding.stage.field, spec.encoding.value.field]);
  }
  if (spec.type === 'calendarHeatmap') {
    const days = new Set<string>();
    let repeated = 0;
    for (const row of data) {
      const date = toDate(getField(row, spec.encoding.date.field));
      if (!date) continue;
      const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
      if (days.has(key)) repeated++;
      days.add(key);
    }
    if (repeated) add('aggregation-choice', 'Calendar heatmaps sum observations within each local calendar day. Confirm this daily aggregation is intended.', [spec.encoding.date.field], true, repeated);
  }
  const categoricalAxis = columns.find((column) => refs.keys.some((ref) =>
    (typeof ref === 'string' ? ref : ref.field) === column.field) &&
    (column.type === 'nominal' || column.type === 'ordinal'));
  if (categoricalAxis && ['bar', 'line', 'area', 'slope', 'dumbbell'].includes(spec.type)) {
    const count = categoricalAxis.nonMissingCardinality;
    const width = opts.targetSize?.width;
    if (count > 12 || (width && Number.isFinite(width) && count * 24 > width)) {
      add('size-cardinality', `${count} categories may not remain individually legible${width ? ` at ${width}px wide` : ''}. Consider more space, orientation, or a table; filtering/grouping requires your explicit choice.`, [categoricalAxis.field], true, count);
    }
  }
  const decisions = findings.filter((finding) => finding.requiresDecision).length;
  const score = Math.max(0, Number((candidate.score - Math.min(0.3, decisions * 0.06)).toFixed(3)));
  return {
    spec, score, rationale: candidate.rationale,
    status: decisions ? 'needs-decision' : 'ready', findings,
    evidence: {
      columns, sampling: profile.sampling, ...(encoding ? { encoding } : {}),
      ...(opts.intent ? { intent: opts.intent } : {}),
      ...(opts.targetSize ? { targetSize: { ...opts.targetSize } } : {}),
    },
  };
}

export interface RecommendContext {
  data: Datum[];
  opts: RecommendOptions & { detailed?: boolean };
  profile: DatasetProfile;
  profiles: DetailedColumnProfile[];
  /** Columns that measure something: numbers other than years, identifiers and coordinates. */
  quantitative: DetailedColumnProfile[];
  /** Columns that order the rows: dates, year numbers, month or weekday names, ordinals. */
  ordered: DetailedColumnProfile[];
  nominal: DetailedColumnProfile[];
  lowNominal: DetailedColumnProfile[];
  manyNominal: DetailedColumnProfile[];
  candidates: Candidate[];
  guidance: DataFinding[];
  measure?: DetailedColumnProfile;
  /** How the text that some columns were read from was written. */
  formats: ReadTable['formats'];
}

const LATITUDE = ['lat', 'latitude'];
const LONGITUDE = ['lon', 'lng', 'long', 'longitude'];
const ROW_NUMBER = /^(?:unnamed: ?\d+|index|row|row_?(?:num|number|id)|#|)$/i;

/** How a column reads to a person, where that differs from how its values parse. */
type Role = 'year' | 'identifier' | 'coordinate' | 'row-number' | undefined;

function roleOf(column: DetailedColumnProfile, data: Datum[]): Role {
  if (column.type !== 'quantitative') {
    return column.cardinality === data.length && fieldNameMatches(column.field, ['id', 'uuid', 'guid']) ? 'identifier' : undefined;
  }
  if (holdsYears(data, column.field)) return 'year';
  const range = column.quantitative.range;
  if (range && ((fieldNameMatches(column.field, LATITUDE) && range[0] >= -90 && range[1] <= 90) ||
    (fieldNameMatches(column.field, LONGITUDE) && range[0] >= -180 && range[1] <= 180))) return 'coordinate';
  if (ROW_NUMBER.test(column.field) && column.cardinality === data.length) return 'row-number';
  return column.ambiguity.includes('numeric-identifier') ? 'identifier' : undefined;
}

/** Text such as "Q1 2024" or "Jan 2024" that stands for a date, in the order the rows are in. */
function holdsPeriods(data: Datum[], field: string): boolean {
  const times = uniqueValues(data, field).map((value) => toDate(value)?.getTime() ?? NaN);
  return times.length > 1 && times.every((time, i) => !Number.isNaN(time) && (i === 0 || time > times[i - 1]));
}

export function createRecommendContext(
  data: Datum[], opts: RecommendOptions & { detailed?: boolean }, { period, formats = {} }: { period?: string; formats?: ReadTable['formats'] } = {},
): RecommendContext {
  const profile = profileData(data);
  const roles = new Map(profile.columns.map((column) => [column.field, roleOf(column, data)]));
  // An identifier names things even when it is written with digits.
  const profiles = profile.columns.map((column) =>
    roles.get(column.field) === 'identifier' ? { ...column, type: 'nominal' as const, valid: column.nonMissingCardinality ? column.inspectedRows - column.missing : 0 } : column);
  const usable = profiles.filter((p) => p.valid > 0 && roles.get(p.field) !== 'row-number');
  const quantitative = usable.filter((p) => p.type === 'quantitative' && p.quantitative.valid > 0 && !roles.get(p.field));
  const periods = usable
    .filter((p) => p.type === 'nominal' && (p.field === period || holdsPeriods(data, p.field) ||
      (p.cardinality > 2 && p.cardinality <= 13 && isCalendarNames(uniqueValues(data, p.field)))))
    .map((p) => ({ ...p, type: 'ordinal' as const }));
  const named = usable.filter((p) => p.type === 'nominal');
  // Grouping by an identifier says little, so use one only when there is nothing else to group by.
  const categories = named.filter((p) => roles.get(p.field) !== 'identifier');
  const nominal = categories.length ? categories : named;
  const measure = quantitative.find((p) => p.cardinality > 2) ?? quantitative[0];
  return {
    data, opts, profile, profiles, quantitative, formats,
    ordered: [
      ...usable.filter((p) => p.type === 'temporal' || p.type === 'ordinal'),
      ...usable.filter((p) => roles.get(p.field) === 'year' && p.nonMissingCardinality > 1),
      ...periods,
    ],
    nominal,
    lowNominal: nominal.filter((p) => p.cardinality <= 12),
    manyNominal: nominal.filter((p) => p.cardinality > 12),
    candidates: [],
    guidance: [],
    ...(measure ? { measure } : {}),
  };
}

function finishRecommendations(ctx: RecommendContext, recommendations: RecommendedChart[], extra: DataFinding[] = []): RecommendedChart[] | RecommendationResult {
  if (!ctx.opts.detailed) return recommendations;
  const findings = [...new Set([...ctx.profile.findings, ...(recommendations[0]?.findings ?? []), ...extra])];
  if (!recommendations.length) findings.push({
    code: ctx.data.length ? 'no-usable-candidate' : 'empty-data', severity: 'warning', requiresDecision: true,
    message: ctx.data.length ? 'No candidate can represent the available fields. Supply usable observations or specify the intended field types/roles.' : 'No observations were supplied; no data or chart values were invented.',
  });
  return {
    recommendations, profile: ctx.profile, findings,
    status: !recommendations.length ? 'no-candidate'
      : findings.some((finding) => finding.requiresDecision) || recommendations[0].status === 'needs-decision' ? 'needs-decision' : 'ready',
  };
}

function addGuidance(ctx: RecommendContext): void {
  const { opts, measure, guidance } = ctx;
  if (opts.intent === 'composition' && measure && measure.quantitative.negative > 0) {
    guidance.push({
      code: 'signed-composition', severity: 'warning', fields: [measure.field], requiresDecision: true,
      message: `"${measure.field}" contains negative values. A pie/treemap cannot faithfully show signed composition; choose a signed comparison or explicitly define a different measure.`,
    });
  }
}

function addFunnelCandidate(ctx: RecommendContext): void {
  const { data, profiles, candidates, opts, measure } = ctx;
  if (!measure) return;
  const stage = profiles.find((p) => (p.type === 'nominal' || p.type === 'ordinal') &&
    p.cardinality >= 3 && p.cardinality <= 12 && p.cardinality === data.length);
  if (!stage || !hasPositiveValues(data, measure.field)) return;
  const values = numericValues(data, measure.field);
  const stages = stringValues(data, stage.field);
  const stageLike = fieldNameMatches(stage.field, ['stage', 'step', 'funnel', 'phase', 'status']);
  const conversionLike = hasConversionVocabulary(stages);
  if (!isNearMonotoneDecreasing(values) || (!stageLike && !conversionLike)) return;
  pushValid(candidates, {
    spec: {
      type: 'funnel', data,
      encoding: { stage: fieldDef(stage), value: fieldDef(measure) },
      title: `${fieldTitle(measure.field)} funnel by ${fieldTitle(stage.field)}`,
      percent: 'first',
    } as ChartSpec,
    score: 0.88, family: 'composition',
    rationale: `${fieldTitle(stage.field)} looks like ordered funnel stages and ${fieldTitle(measure.field)} mostly decreases, so a funnel shows conversion drop-off.`,
  }, opts.intent);
}

function addWaterfallCandidate(ctx: RecommendContext): void {
  const { data, profiles, candidates, opts, measure } = ctx;
  if (!measure) return;
  const stage = profiles.find((p) => (p.type === 'nominal' || p.type === 'ordinal') &&
    p.cardinality >= 3 && p.cardinality <= 20 && p.cardinality === data.length);
  if (!stage) return;
  const values = numericValues(data, measure.field);
  const hasIncrease = values.some((value) => value > 0);
  const hasDecrease = values.some((value) => value < 0);
  if (values.length !== data.length || !hasIncrease || !hasDecrease) return;
  pushValid(candidates, {
    spec: {
      type: 'waterfall', data,
      encoding: { stage: fieldDef(stage), value: fieldDef(measure) },
      title: `${fieldTitle(measure.field)} bridge by ${fieldTitle(stage.field)}`,
      showTotal: true,
    } as ChartSpec,
    score: 0.87, family: 'comparison',
    rationale: `${fieldTitle(measure.field)} contains signed positive and negative steps, so a waterfall shows how each ${fieldTitle(stage.field)} changes the running total.`,
  }, opts.intent);
}

const FLOW_SOURCE = ['source', 'src', 'from', 'origin', 'upstream', 'sender', 'payer'];
const FLOW_TARGET = ['target', 'dst', 'to', 'destination', 'dest', 'downstream', 'receiver', 'recipient', 'payee'];

function addSankeyCandidate(ctx: RecommendContext): void {
  const { data, nominal, candidates, guidance, opts, measure } = ctx;
  if (nominal.length < 2 || !measure || !hasPositiveValues(data, measure.field)) return;
  const small = (profile: ColumnProfile): boolean => profile.cardinality >= 2 && profile.cardinality <= 30;
  const namedSource = profileByName(nominal, FLOW_SOURCE);
  const namedTarget = profileByName(nominal.filter((profile) => profile !== namedSource), FLOW_TARGET);
  const namedFlow = namedSource !== undefined && namedTarget !== undefined;
  const source = namedFlow ? namedSource : nominal.find(small);
  const target = namedFlow ? namedTarget : nominal.find((profile) => profile !== source && small(profile));
  if (!source || !target) return;
  const targets = new Set(stringValues(data, target.field));
  const chained = stringValues(data, source.field).some((value) => targets.has(value));
  // Two unrelated categories are a cross-tab, not a flow: links need the names or a node on both sides.
  if (!namedFlow && !chained) return;
  if (!hasFlowCycle(data, source.field, target.field)) {
    pushValid(candidates, {
      spec: {
        type: 'sankey', data,
        encoding: { source: fieldDef(source), target: fieldDef(target), value: fieldDef(measure) },
        title: `${fieldTitle(measure.field)} flow from ${fieldTitle(source.field)} to ${fieldTitle(target.field)}`,
      } as ChartSpec,
      score: namedFlow ? 0.93 : 0.82, family: 'relationship',
      rationale: `${fieldTitle(source.field)} and ${fieldTitle(target.field)} form source and target entities with positive ${fieldTitle(measure.field)}, so a sankey shows flow magnitude.`,
    }, opts.intent);
  } else if (namedFlow) {
    guidance.push({
      code: 'flow-cycle', severity: 'warning', fields: [source.field, target.field], requiresDecision: true,
      message: 'Source/target rows contain a cycle or self-link. Sankey layouts cannot preserve every such link; choose a network, which can, or explicitly resolve the flow model.',
    });
    pushValid(candidates, {
      spec: {
        type: 'network', data,
        encoding: { source: fieldDef(source), target: fieldDef(target), value: fieldDef(measure) },
        title: `${fieldTitle(measure.field)} between ${fieldTitle(source.field)} and ${fieldTitle(target.field)}`,
        directed: true,
      } as ChartSpec,
      score: 0.82, family: 'relationship',
      rationale: `${fieldTitle(source.field)} and ${fieldTitle(target.field)} link back to each other, which a network shows with arrows in both directions and a sankey cannot.`,
    }, opts.intent);
  }
}

/** Prices, schedules and coordinates announce themselves by column names; nothing else fits them as well. */
function addNamedShapeCandidates(ctx: RecommendContext): void {
  const { data, profiles, quantitative, ordered, nominal, candidates, opts } = ctx;
  const [open, high, low, close] = ['open', 'high', 'low', 'close'].map((name) => profileByName(quantitative, [name]));
  if (open && high && low && close && ordered[0]) {
    pushValid(candidates, {
      spec: {
        type: 'candlestick', data,
        encoding: { x: fieldDef(ordered[0]), open: fieldDef(open), high: fieldDef(high), low: fieldDef(low), close: fieldDef(close) },
        title: `Price by ${fieldTitle(ordered[0].field)}`,
      } as ChartSpec,
      score: 0.97, family: 'trend',
      rationale: `Each row carries open, high, low and close, so a candlestick shows the range and direction of every ${fieldTitle(ordered[0].field)}.`,
    }, opts.intent);
  }

  const dates = profiles.filter((p) => p.type === 'temporal' && p.valid > 0);
  const start = profileByName(dates, ['start', 'begin', 'from', 'started']);
  const end = profileByName(dates.filter((p) => p !== start), ['end', 'finish', 'to', 'due', 'ended', 'finished']);
  const task = nominal.find((p) => p.cardinality >= 2);
  if (start && end && task) {
    const group = firstLowCardNominal(profiles, new Set([task.field]));
    pushValid(candidates, {
      spec: {
        type: 'gantt', data,
        encoding: { task: fieldDef(task), start: fieldDef(start), end: fieldDef(end), ...(group ? { group: fieldDef(group) } : {}) },
        title: `${fieldTitle(task.field)} schedule`,
      } as ChartSpec,
      score: 0.96, family: 'trend',
      rationale: `${fieldTitle(start.field)} and ${fieldTitle(end.field)} bound every ${fieldTitle(task.field)}, so a Gantt chart shows durations and overlaps.`,
    }, opts.intent);
  }

  const latitude = profileByName(profiles.filter((p) => p.type === 'quantitative' && !quantitative.includes(p)), LATITUDE);
  const longitude = profileByName(profiles.filter((p) => p.type === 'quantitative' && !quantitative.includes(p)), LONGITUDE);
  if (latitude && longitude) {
    const size = quantitative.find((p) => p.quantitative.negative === 0 && p.quantitative.positive > 0);
    const name = nominal[0];
    pushValid(candidates, {
      spec: {
        type: 'bubbleMap', data,
        encoding: {
          longitude: fieldDef(longitude), latitude: fieldDef(latitude),
          ...(size ? { size: fieldDef(size) } : {}), ...(name ? { label: fieldDef(name) } : {}),
        },
        title: `${size ? fieldTitle(size.field) : 'Locations'} by location`,
      } as ChartSpec,
      score: 0.96, family: 'density',
      rationale: `${fieldTitle(latitude.field)} and ${fieldTitle(longitude.field)} are coordinates, so a bubble map places every row${size ? ` and sizes it by ${fieldTitle(size.field)}` : ''}.`,
    }, opts.intent);
  }
}

function addTreemapCandidate(ctx: RecommendContext): void {
  const { data, nominal, profiles, candidates, opts, measure } = ctx;
  if (!measure || !hasPositiveValues(data, measure.field)) return;
  const category = nominal.find((profile) => profile.cardinality > 7);
  if (!category) return;
  const group = firstLowCardNominal(profiles, new Set([category.field, measure.field]));
  pushValid(candidates, {
    spec: {
      type: 'treemap', data,
      encoding: {
        category: fieldDef(category),
        value: fieldDef(measure),
        ...(group ? { group: fieldDef(group) } : {}),
      },
      title: `${fieldTitle(measure.field)} by ${fieldTitle(category.field)}`,
    } as ChartSpec,
    score: 0.7, family: 'composition',
    rationale: `${fieldTitle(category.field)} has ${category.cardinality} categories, too many for a clear pie, so a treemap shows part-to-whole area by ${fieldTitle(measure.field)}.`,
  }, opts.intent);
}

function addBoxCandidate(ctx: RecommendContext): void {
  const { data, lowNominal, candidates, opts, measure } = ctx;
  if (!measure) return;
  const category = lowNominal.find((profile) => {
    const counts = new Map<string, number>();
    for (const row of data) {
      const value = getField(row, profile.field);
      if (isMissingValue(value)) continue;
      const key = String(value);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts.size >= 2 && [...counts.values()].every((count) => count >= 5);
  });
  if (!category) return;
  pushValid(candidates, {
    spec: {
      type: 'box', data,
      encoding: { x: fieldDef(category), y: fieldDef(measure) },
      title: `${fieldTitle(measure.field)} distribution by ${fieldTitle(category.field)}`,
    } as ChartSpec,
    score: 0.81, family: 'distribution',
    rationale: `${fieldTitle(category.field)} repeats with many ${fieldTitle(measure.field)} observations per category, so a box plot summarizes spread and outliers.`,
  }, opts.intent);
}

function addCalendarHeatmapCandidate(ctx: RecommendContext): void {
  const { data, profiles, candidates, opts, measure } = ctx;
  if (!measure) return;
  const date = profiles.find((profile) => profile.type === 'temporal');
  if (!date) return;
  const dates = distinctDates(data, date.field);
  const spanDays = dates.length > 1 ? (dates[dates.length - 1].getTime() - dates[0].getTime()) / 86400000 : 0;
  const density = spanDays > 0 ? dates.length / spanDays : 0;
  if (dates.length < 180 || spanDays < 300 || density < 0.45) return;
  pushValid(candidates, {
    spec: {
      type: 'calendarHeatmap', data,
      encoding: { date: fieldDef(date), color: fieldDef(measure) },
      title: `${fieldTitle(measure.field)} by day`,
    } as ChartSpec,
    score: 0.72, family: 'density',
    rationale: `${fieldTitle(date.field)} is daily temporal data spanning about a year, so a calendar heatmap shows day-by-day ${fieldTitle(measure.field)} intensity.`,
  }, opts.intent);
}

function addSlopeCandidate(ctx: RecommendContext): void {
  const { data, profiles, nominal, candidates, opts, measure } = ctx;
  if (!measure) return;
  const x = profiles.find((profile) =>
    (profile.type === 'temporal' || profile.type === 'nominal' || profile.type === 'ordinal') &&
    profile.cardinality === 2);
  const series = nominal.find((profile) => profile.field !== x?.field && profile.cardinality >= 2);
  if (!x || !series) return;
  const xValues = new Set(stringValues(data, x.field));
  if (groupsWithAllValues(data, series.field, x.field, xValues) < 2) return;
  pushValid(candidates, {
    spec: {
      type: 'slope', data,
      encoding: { x: fieldDef(x), y: fieldDef(measure), series: fieldDef(series) },
      title: `${fieldTitle(measure.field)} change by ${fieldTitle(series.field)}`,
      colorByChange: true,
    } as ChartSpec,
    score: 0.79, family: 'trend',
    rationale: `${fieldTitle(x.field)} has exactly two positions for each ${fieldTitle(series.field)}, so a slope chart emphasizes before-and-after change in ${fieldTitle(measure.field)}.`,
  }, opts.intent);
}

function addDumbbellCandidate(ctx: RecommendContext): void {
  const { data, profiles, nominal, candidates, opts, measure } = ctx;
  if (!measure || nominal.length < 1) return;
  const group = profiles.find((profile) => profile.field !== measure.field && profile.cardinality === 2);
  const category = nominal.find((profile) => profile.field !== group?.field && profile.cardinality >= 2);
  if (!group || !category) return;
  const groupValues = new Set(stringValues(data, group.field));
  if (groupsWithAllValues(data, category.field, group.field, groupValues) < 2) return;
  pushValid(candidates, {
    spec: {
      type: 'dumbbell', data,
      encoding: { category: fieldDef(category), value: fieldDef(measure), group: fieldDef(group) },
      title: `${fieldTitle(measure.field)} gap by ${fieldTitle(category.field)}`,
      sort: 'gap',
    } as ChartSpec,
    score: 0.78, family: 'comparison',
    rationale: `${fieldTitle(group.field)} has exactly two groups within each ${fieldTitle(category.field)}, so a dumbbell chart makes the ${fieldTitle(measure.field)} gap easy to compare.`,
  }, opts.intent);
}

function addSingleValueCandidates(ctx: RecommendContext): void {
  const { data, quantitative, candidates, guidance, opts } = ctx;
  if (data.length !== 1 || quantitative.length < 2) return;
  const value = profileByName(quantitative, ['value', 'actual', 'current', 'sales', 'revenue']) ?? quantitative[0];
  const target = profileByName(quantitative.filter((profile) => profile.field !== value.field), ['target', 'goal', 'budget', 'plan', 'quota']);
  const max = profileByName(
    quantitative.filter((profile) => profile.field !== value.field && profile.field !== target?.field),
    ['max', 'maximum', 'total', 'limit', 'capacity'],
  );
  const valueNumber = numericValues(data, value.field)[0];
  const targetNumber = target ? numericValues(data, target.field)[0] : undefined;
  const maxNumber = max ? numericValues(data, max.field)[0] : undefined;
  if (target && Number.isFinite(targetNumber)) {
    pushValid(candidates, {
      spec: { type: 'bullet', data, value: { field: value.field }, target: { field: target.field }, max: Number.isFinite(maxNumber) ? maxNumber : undefined, label: fieldTitle(value.field), title: `${fieldTitle(value.field)} vs ${fieldTitle(target.field)}` } as ChartSpec,
      score: 0.86, family: 'value',
      rationale: `${fieldTitle(value.field)} is a single value with ${fieldTitle(target.field)} as a target, so a bullet graph shows compact KPI attainment.`,
    }, opts.intent);
  }
  if (max && Number.isFinite(maxNumber) && typeof valueNumber === 'number' && Number.isFinite(valueNumber)) {
    const gaugeMax = maxNumber!;
    if (gaugeMax > 0 && gaugeMax > valueNumber) pushValid(candidates, {
      spec: { type: 'gauge', data, value: { field: value.field }, max: gaugeMax, target: target ? { field: target.field } : undefined, label: fieldTitle(value.field), title: `${fieldTitle(value.field)} attainment` } as ChartSpec,
      score: 0.84, family: 'value',
      rationale: `${fieldTitle(value.field)} is a single value against ${target ? fieldTitle(target.field) : fieldTitle(max?.field ?? 'Maximum')}, so a gauge shows progress on a bounded scale.`,
    }, opts.intent);
  } else if (target && !max) {
    guidance.push({
      code: 'missing-maximum', severity: 'info', fields: [value.field, target.field], requiresDecision: true,
      message: 'A target does not establish a gauge maximum. Supply an explicit maximum to recommend a gauge; a bullet chart is available without inventing one.',
    });
  }
}

function addTrendCandidate(ctx: RecommendContext): void {
  const { data, ordered, profiles, candidates, opts, measure } = ctx;
  if (ordered.length === 0 || !measure) return;
  const x = ordered[0];
  const encoding: Encoding & { x: FieldDef; y: FieldDef } = { x: fieldDef(x), y: fieldDef(measure) };
  const series = firstLowCardNominal(profiles, new Set([x.field, measure.field]));
  if (series) encoding.series = fieldDef(series);
  if (series && hasPositiveValues(data, measure.field)) {
    pushValid(candidates, {
      spec: {
        type: 'area', data, encoding, stack: true,
        title: `${fieldTitle(measure.field)} by ${fieldTitle(series.field)} over ${fieldTitle(x.field)}`,
      } as ChartSpec,
      score: 0.72, family: 'composition',
      rationale: `${fieldTitle(measure.field)} splits by ${fieldTitle(series.field)} at every ${fieldTitle(x.field)}, so stacked areas show how the parts make up the total over time.`,
    }, opts.intent);
  }
  pushValid(candidates, {
    spec: {
      type: 'line', data, encoding,
      title: `${fieldTitle(measure.field)} over ${fieldTitle(x.field)}`,
    } as ChartSpec,
    // Named periods compare well as bars too; real dates and years are first of all a trend.
    score: x.type === 'ordinal' ? 0.85 : 0.92, family: 'trend',
    rationale: `${fieldTitle(x.field)} ${x.type === 'quantitative' ? 'holds years' : `is ${x.type}`}, so a line chart shows how ${fieldTitle(measure.field)} changes over ordered rows${series ? `, split by low-cardinality ${fieldTitle(series.field)}` : ''}.`,
  }, opts.intent);
}

function addBarAndPieCandidates(ctx: RecommendContext): void {
  const { data, ordered, lowNominal, manyNominal, candidates, opts, measure } = ctx;
  if (!measure) return;
  const [category, part] = lowNominal;
  // Side by side, bars need one row for each pair, and few enough parts to tell apart.
  if (category && part) {
    const [wide, narrow] = category.cardinality >= part.cardinality ? [category, part] : [part, category];
    const pairs = new Set(data.map((row) => JSON.stringify([getField(row, wide.field), getField(row, narrow.field)])));
    const repeats = data.length > wide.cardinality && pairs.size === data.length;
    const periods = ordered.some((column) => column.field === wide.field || column.field === narrow.field);
    if (narrow.cardinality > 1 && narrow.cardinality <= 6 && repeats) {
      pushValid(candidates, {
        spec: {
          type: 'bar', data,
          encoding: { x: fieldDef(wide), y: fieldDef(measure), series: fieldDef(narrow) },
          title: `${fieldTitle(measure.field)} by ${fieldTitle(wide.field)} and ${fieldTitle(narrow.field)}`,
        } as ChartSpec,
        // Over periods, lines come first.
        score: periods ? 0.83 : 0.86, family: 'comparison',
        rationale: `Every ${fieldTitle(wide.field)} has one ${fieldTitle(measure.field)} per ${fieldTitle(narrow.field)}, so grouped bars compare both side by side.`,
      }, opts.intent);
    }
  }
  if (category && part && hasPositiveValues(data, measure.field)) {
    pushValid(candidates, {
      spec: {
        type: 'bar', data, stack: true,
        encoding: { x: fieldDef(category), y: fieldDef(measure), series: fieldDef(part) },
        title: `${fieldTitle(measure.field)} by ${fieldTitle(category.field)} and ${fieldTitle(part.field)}`,
      } as ChartSpec,
      score: 0.66, family: 'composition',
      rationale: `${fieldTitle(measure.field)} splits by ${fieldTitle(part.field)} within each ${fieldTitle(category.field)}, so stacked bars show both the totals and their parts.`,
    }, opts.intent);
  }
  if (category) {
    pushValid(candidates, {
      spec: {
        type: 'bar', data,
        encoding: { x: fieldDef(category), y: fieldDef(measure) },
        title: `${fieldTitle(measure.field)} by ${fieldTitle(category.field)}`,
      } as ChartSpec,
      score: 0.84, family: 'comparison',
      rationale: `${fieldTitle(category.field)} has ${category.cardinality} categories, making bars a good comparison of ${fieldTitle(measure.field)}.`,
    }, opts.intent);
    if (category.cardinality <= 7 && measure.quantitative.negative === 0 &&
      measure.quantitative.positive > 0 && measure.quantitative.valid === data.length) {
      pushValid(candidates, {
        spec: {
          type: 'pie', data,
          encoding: { theta: fieldDef(measure), color: fieldDef(category) },
          title: `${fieldTitle(measure.field)} share by ${fieldTitle(category.field)}`,
        } as ChartSpec,
        score: 0.58, family: 'composition',
        rationale: `${fieldTitle(category.field)} has ${category.cardinality} slices, so a pie can show part-to-whole share for ${fieldTitle(measure.field)}.`,
      }, opts.intent);
    }
  } else if (manyNominal.length > 0) {
    const wideCategory = manyNominal[0];
    pushValid(candidates, {
      spec: {
        type: 'bar', data,
        encoding: { x: fieldDef(wideCategory), y: fieldDef(measure) },
        title: `${fieldTitle(measure.field)} by ${fieldTitle(wideCategory.field)}`,
      } as ChartSpec,
      score: 0.62, family: 'comparison',
      rationale: `${fieldTitle(wideCategory.field)} has ${wideCategory.cardinality} categories. This bar preserves every row; consider more space or a table, and explicitly choose any filtering or grouping.`,
    }, opts.intent);
  }
}

/** Two measures too different for one axis, such as revenue and a margin: bars and a line with an axis each. */
function addComboCandidate(ctx: RecommendContext): void {
  const { data, quantitative, ordered, lowNominal, candidates, opts } = ctx;
  const x = ordered[0] ?? lowNominal[0];
  if (quantitative.length !== 2 || !x || x.cardinality !== data.length || data.length < 2) return;
  const [large, small] = [...quantitative].sort((a, b) => measureSize(b) - measureSize(a));
  if (sharesAxis(quantitative, ctx.formats).length === 2) return;
  pushValid(candidates, {
    spec: {
      type: 'combo', data,
      encoding: { x: fieldDef(x) },
      layers: [
        { mark: 'bar', encoding: { y: fieldDef(large) } },
        { mark: 'line', axis: 'right', encoding: { y: fieldDef(small) } },
      ],
      title: `${fieldTitle(large.field)} and ${fieldTitle(small.field)} by ${fieldTitle(x.field)}`,
    } as ChartSpec,
    score: 0.9, family: ordered.length ? 'trend' : 'comparison',
    rationale: `${fieldTitle(large.field)} and ${fieldTitle(small.field)} are on very different scales, so bars and a line with an axis each show both for every ${fieldTitle(x.field)}.`,
  }, opts.intent);
}

function addScatterCandidate(ctx: RecommendContext): void {
  const { data, profiles, quantitative, candidates, opts } = ctx;
  if (quantitative.length < 2) return;
  const [x, y] = quantitative;
  const encoding: Encoding & { x: FieldDef; y: FieldDef } = { x: fieldDef(x), y: fieldDef(y) };
  const color = firstLowCardNominal(profiles, new Set([x.field, y.field]));
  if (color) encoding.color = fieldDef(color);
  pushValid(candidates, {
    spec: {
      type: 'scatter', data, encoding,
      title: `${fieldTitle(y.field)} vs ${fieldTitle(x.field)}`,
    } as ChartSpec,
    score: 0.86, family: 'relationship',
    rationale: `${fieldTitle(x.field)} and ${fieldTitle(y.field)} are quantitative, so scatter reveals their relationship${color ? ` with ${fieldTitle(color.field)} as color` : ''}. Additional measures are not silently assigned to bubble size.`,
  }, opts.intent);
}

function addSingleMeasureCandidates(ctx: RecommendContext): void {
  const { data, quantitative, nominal, ordered, candidates, opts, measure } = ctx;
  const only = quantitative.length === 1;
  const q = only ? quantitative[0] : measure;
  if (!q) return;
  const alone = only && nominal.length + ordered.length === 0;
  pushValid(candidates, {
    spec: {
      type: 'histogram', data,
      encoding: { x: fieldDef(q) },
      title: `${fieldTitle(q.field)} distribution`,
    } as ChartSpec,
    score: alone ? 0.78 : only ? 0.6 : 0.5, family: 'distribution',
    rationale: `${fieldTitle(q.field)} is ${only ? 'the only' : 'a'} quantitative field, so a histogram shows its distribution.`,
  }, opts.intent);
  if (!only) return;
  pushValid(candidates, {
    spec: {
      type: 'kpi', data,
      value: { field: q.field, aggregate: 'sum' },
      label: `Total ${fieldTitle(q.field)}`,
      title: `Total ${fieldTitle(q.field)}`,
    } as ChartSpec,
    score: 0.62, family: 'value',
    rationale: `${fieldTitle(q.field)} is the only quantitative field, so a KPI summarizes it as a total.`,
  }, opts.intent);
}

function addHeatmapAndMatrixCandidates(ctx: RecommendContext): void {
  const { data, lowNominal, candidates, opts, measure } = ctx;
  if (lowNominal.length < 2 || !measure) return;
  const [x, y] = lowNominal;
  pushValid(candidates, {
    spec: {
      type: 'heatmap', data,
      encoding: { x: fieldDef(x), y: fieldDef(y), color: fieldDef(measure) },
      title: `${fieldTitle(measure.field)} by ${fieldTitle(x.field)} and ${fieldTitle(y.field)}`,
    } as ChartSpec,
    score: 0.76, family: 'density',
    rationale: `${fieldTitle(x.field)} and ${fieldTitle(y.field)} are low-cardinality categories, so a heatmap shows ${fieldTitle(measure.field)} across their combinations.`,
  }, opts.intent);
  pushValid(candidates, {
    spec: {
      type: 'matrix', data,
      rows: [y.field],
      columns: [x.field],
      values: [{ field: measure.field, op: 'sum' }],
      title: `${fieldTitle(measure.field)} matrix`,
    } as ChartSpec,
    score: 0.68, family: 'density',
    rationale: `A matrix summarizes ${fieldTitle(measure.field)} by ${fieldTitle(y.field)} rows and ${fieldTitle(x.field)} columns.`,
  }, opts.intent);
}

function addTableCandidate(ctx: RecommendContext): void {
  const { data, profiles, candidates, opts } = ctx;
  if (!profiles.some((column) => column.valid > 0)) return;
  pushValid(candidates, {
    spec: {
      type: 'table', data,
      // Columns named with a number, such as years, always come first in an object.
      columns: [...profiles].sort((a, b) => Number(/^\d+$/.test(a.field)) - Number(/^\d+$/.test(b.field))).map((column) => ({ field: column.field })),
      title: 'Data detail',
    },
    score: 0.4, family: 'comparison',
    rationale: 'A table retains individual observations without choosing an aggregate, ordering, or quantitative meaning for an identifier. Browser tables can scroll; static exports have finite space.',
  }, opts.intent);
}

function buildCandidates(ctx: RecommendContext): void {
  addGuidance(ctx);
  addFunnelCandidate(ctx);
  addWaterfallCandidate(ctx);
  addSankeyCandidate(ctx);
  addNamedShapeCandidates(ctx);
  addTreemapCandidate(ctx);
  addBoxCandidate(ctx);
  addCalendarHeatmapCandidate(ctx);
  addSlopeCandidate(ctx);
  addDumbbellCandidate(ctx);
  addSingleValueCandidates(ctx);
  addTrendCandidate(ctx);
  addBarAndPieCandidates(ctx);
  addComboCandidate(ctx);
  addScatterCandidate(ctx);
  addSingleMeasureCandidates(ctx);
  addHeatmapAndMatrixCandidates(ctx);
  addTableCandidate(ctx);
}

/** Every candidate of a table, each with what speaks for and against it. */
function explainCandidates(ctx: RecommendContext): RecommendedChart[] {
  buildCandidates(ctx);
  return ctx.candidates
    .map((candidate) => explainCandidate(candidate, ctx))
    .filter((candidate): candidate is RecommendedChart => candidate !== undefined);
}

/** Charts that tell unfolded measures apart. Others would add up or mix quantities that have nothing to do with each other. */
const COMPARES_MEASURES: ReadonlySet<ChartSpec['type']> = new Set(['line', 'bar', 'slope', 'dumbbell']);
/** Charts of one quantity over periods. */
const COMPARES_PERIODS: ReadonlySet<ChartSpec['type']> = new Set(['line', 'bar', 'slope', 'dumbbell', 'heatmap', 'area', 'matrix']);

/** Recommendations for a table whose measures were unfolded into rows, worded with the names of its columns. */
function unfoldedCharts(table: UnfoldedTable, opts: RecommendContext['opts']): RecommendedChart[] {
  const ctx = createRecommendContext(table.rows, opts, table.periods ? { period: table.key } : {});
  const names = table.fields.map(fieldTitle);
  const list = `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const worded = (text: string): string => (table.periods ? text : text.replace(/\bValue\b/g, list).replace(/ by Measure\b| and Measure\b/g, ''));
  const allowed = table.periods ? COMPARES_PERIODS : COMPARES_MEASURES;
  const unit: DataFinding = {
    code: 'shared-unit', severity: 'warning', fields: table.fields, requiresDecision: true,
    message: `${list} share one axis, which assumes they are measured in the same unit. Confirm that, or compare fewer of them.`,
  };
  return explainCandidates(ctx)
    // Several values share every position of a chart that leaves either column out.
    .filter(({ spec }) => {
      const used = JSON.stringify({ ...spec, data: [] });
      // A slope goes from one unfolded column to the other.
      return allowed.has(spec.type) && (spec.type !== 'slope' || spec.encoding.x.field === table.key) &&
        [table.key, table.by].every((name) => used.includes(JSON.stringify(name)));
    })
    .map(({ findings = [], ...rest }) => ({
      ...rest,
      spec: { ...rest.spec, title: worded(String(rest.spec.title)) } as ChartSpec,
      rationale: worded(rest.rationale),
      findings: table.periods ? findings : [...findings, unit],
      status: table.periods ? rest.status : 'needs-decision',
    }));
}

/** How sure a chart of unfolded columns is to be what the table is about, against one that picks a single column. */
const UNFOLDED_BONUS = 0.05;

function selectRecommendations(ctx: RecommendContext, source: Datum[], table: ReadTable): RecommendedChart[] {
  const max = ctx.opts.maxResults === undefined || !Number.isFinite(ctx.opts.maxResults)
    ? 5 : Math.max(0, Math.floor(ctx.opts.maxResults));
  // A period such as "Jan 2024" both orders the rows and names them.
  const others = new Map([...ctx.nominal, ...ctx.ordered].map((column) => [column.field, column]));
  const unfolded = unfoldTable(ctx.data, ctx.quantitative, [...others.values()], table.formats);
  const inSource = (recommendation: RecommendedChart, steps: Transform[], formats: ReadTable['formats']): RecommendedChart => {
    const all = [...(table.step ? [table.step] : []), ...steps];
    const spec = { ...recommendation.spec, data: source, ...(all.length ? { transform: all } : {}) } as ChartSpec;
    return { ...recommendation, spec: withFormats(spec, formats) };
  };
  const direct = explainCandidates(ctx).filter(({ spec }) => !unfolded?.periods || spec.type === 'table');
  const results = [
    ...direct.map((recommendation) => inSource(recommendation, [], table.formats)),
    ...(unfolded ? unfoldedCharts(unfolded, ctx.opts) : []).map((recommendation) => inSource(
      { ...recommendation, score: Number(Math.min(1, recommendation.score + UNFOLDED_BONUS).toFixed(3)) },
      [unfolded!.step], unfolded!.format ? { [unfolded!.step.as![1]]: unfolded!.format } : {},
    )),
  ].sort((a, b) => b.score - a.score).slice(0, max);
  for (const result of results) {
    result.alternatives = [...new Set(results.filter((other) => other !== result).map((other) => other.spec.type))];
  }
  return results;
}

/** Return ranked valid candidates, without applying any proposed data decisions. */
export function recommendChart(data: readonly Datum[], opts: RecommendOptions & { detailed: true }): RecommendationResult;
export function recommendChart(data: readonly Datum[], opts?: RecommendOptions): RecommendedChart[];
export function recommendChart(
  input: readonly Datum[], opts: RecommendOptions & { detailed?: boolean } = {},
): RecommendedChart[] | RecommendationResult {
  const source = (Array.isArray(input) ? input : []) as Datum[];
  const sent = createRecommendContext(source, opts);
  if (source.length === 0) return finishRecommendations(sent, []);
  const table = readTable(source, sent.profiles);
  const ctx = table.step ? createRecommendContext(table.rows, opts, { formats: table.formats }) : sent;
  const recommendations = selectRecommendations(ctx, source, table);
  // What the profile says is about the data as it was sent.
  return finishRecommendations({ ...ctx, profile: sent.profile }, recommendations, ctx.guidance);
}
