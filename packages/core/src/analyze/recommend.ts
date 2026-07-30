import type { ChartSpec, Encoding, FieldDef } from '../spec/types';
import { validateSpec } from '../spec/validate';
import type { Datum } from '../types';
import { inferType, uniqueValues } from '../util/data';

export interface ColumnProfile {
  field: string;
  type: 'quantitative' | 'temporal' | 'nominal' | 'ordinal';
  cardinality: number;
}

export interface RecommendedChart {
  spec: ChartSpec;
  score: number;
  rationale: string;
}

export interface RecommendOptions {
  intent?: 'trend' | 'comparison' | 'distribution' | 'relationship' | 'composition';
  maxResults?: number;
}

type Intent = NonNullable<RecommendOptions['intent']>;
type Family = Intent | 'density' | 'value';

interface Candidate {
  spec: ChartSpec;
  score: number;
  rationale: string;
  family: Family;
}

export function profileColumns(data: Datum[]): ColumnProfile[] {
  const fields = new Set<string>();
  for (const row of data) {
    for (const field of Object.keys(row)) fields.add(field);
  }
  return [...fields].map((field) => ({
    field,
    type: inferType(data, field),
    cardinality: uniqueValues(data, field).length,
  }));
}

function title(text: string): string {
  return text
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

function fieldDef(profile: ColumnProfile): FieldDef {
  return { field: profile.field, type: profile.type };
}

function boost(score: number, family: Family, intent?: Intent): number {
  if (!intent) return score;
  const matches =
    family === intent ||
    (intent === 'composition' && family === 'comparison') ||
    (intent === 'comparison' && family === 'density');
  return Math.min(1, score + (matches ? 0.12 : 0));
}

function pushValid(candidates: Candidate[], candidate: Candidate, intent?: Intent) {
  const score = Number(boost(candidate.score, candidate.family, intent).toFixed(3));
  const spec = candidate.spec;
  if (!validateSpec(spec).valid) return;
  candidates.push({ ...candidate, score });
}

function firstLowCardNominal(profiles: ColumnProfile[], exclude = new Set<string>()): ColumnProfile | undefined {
  return profiles.find((p) => p.type === 'nominal' && p.cardinality <= 12 && !exclude.has(p.field));
}

function numericValues(data: Datum[], field: string): number[] {
  return data
    .map((row) => Number(row[field]))
    .filter((value) => Number.isFinite(value));
}

function stringValues(data: Datum[], field: string): string[] {
  return data
    .map((row) => row[field])
    .filter((value) => value != null && value !== '')
    .map((value) => String(value));
}

function hasPositiveValues(data: Datum[], field: string): boolean {
  const values = numericValues(data, field);
  return values.length > 0 && values.every((value) => value > 0);
}

function fieldNameMatches(field: string, words: string[]): boolean {
  const normalized = field.toLowerCase();
  return words.some((word) => normalized.includes(word));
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

function distinctDates(data: Datum[], field: string): Date[] {
  return uniqueValues(data, field)
    .map((value) => {
      if (value instanceof Date) return value;
      if (typeof value === 'string' || typeof value === 'number') return new Date(value);
      return null;
    })
    .filter((value): value is Date => value instanceof Date && !Number.isNaN(value.getTime()))
    .sort((a, b) => a.getTime() - b.getTime());
}

function groupsWithAllValues(data: Datum[], groupField: string, valueField: string, expected: Set<string>): number {
  const groups = new Map<string, Set<string>>();
  for (const row of data) {
    const group = row[groupField];
    const value = row[valueField];
    if (group == null || value == null) continue;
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

function profileByName(profiles: ColumnProfile[], words: string[]): ColumnProfile | undefined {
  return profiles.find((profile) => fieldNameMatches(profile.field, words));
}

export function recommendChart(data: Datum[], opts: RecommendOptions = {}): RecommendedChart[] {
  if (!Array.isArray(data) || data.length === 0) return [];

  const profiles = profileColumns(data);
  const quantitative = profiles.filter((p) => p.type === 'quantitative');
  const ordered = profiles.filter((p) => p.type === 'temporal' || p.type === 'ordinal');
  const nominal = profiles.filter((p) => p.type === 'nominal');
  const lowNominal = nominal.filter((p) => p.cardinality <= 12);
  const manyNominal = nominal.filter((p) => p.cardinality > 12);
  const candidates: Candidate[] = [];
  const measure = quantitative.find((p) => p.cardinality > 2) ?? quantitative[0];

  if (measure) {
    const stage = profiles.find(
      (p) =>
        (p.type === 'nominal' || p.type === 'ordinal') &&
        p.cardinality >= 3 &&
        p.cardinality <= 12 &&
        p.cardinality === data.length,
    );
    if (stage && hasPositiveValues(data, measure.field)) {
      const values = numericValues(data, measure.field);
      const stages = stringValues(data, stage.field);
      const stageLike = fieldNameMatches(stage.field, ['stage', 'step', 'funnel', 'phase', 'status']);
      const conversionLike = hasConversionVocabulary(stages);
      if (isNearMonotoneDecreasing(values) && (stageLike || conversionLike)) {
        pushValid(
          candidates,
          {
            spec: {
              type: 'funnel',
              data,
              encoding: { stage: fieldDef(stage), value: fieldDef(measure) },
              title: `${title(measure.field)} funnel by ${title(stage.field)}`,
              percent: 'first',
            } as ChartSpec,
            score: 0.88,
            family: 'composition',
            rationale: `${title(stage.field)} looks like ordered funnel stages and ${title(measure.field)} mostly decreases, so a funnel shows conversion drop-off.`,
          },
          opts.intent,
        );
      }
    }
  }

  if (measure) {
    const stage = profiles.find(
      (p) =>
        (p.type === 'nominal' || p.type === 'ordinal') &&
        p.cardinality >= 3 &&
        p.cardinality <= 20 &&
        p.cardinality === data.length,
    );
    if (stage) {
      const values = numericValues(data, measure.field);
      const hasIncrease = values.some((value) => value > 0);
      const hasDecrease = values.some((value) => value < 0);
      if (values.length === data.length && hasIncrease && hasDecrease) {
        pushValid(
          candidates,
          {
            spec: {
              type: 'waterfall',
              data,
              encoding: { stage: fieldDef(stage), value: fieldDef(measure) },
              title: `${title(measure.field)} bridge by ${title(stage.field)}`,
              showTotal: true,
            } as ChartSpec,
            score: 0.87,
            family: 'comparison',
            rationale: `${title(measure.field)} contains signed positive and negative steps, so a waterfall shows how each ${title(stage.field)} changes the running total.`,
          },
          opts.intent,
        );
      }
    }
  }

  if (nominal.length >= 2 && measure && hasPositiveValues(data, measure.field)) {
    const source =
      profileByName(nominal, ['source', 'from', 'origin', 'upstream']) ??
      nominal.find((profile) => profile.cardinality >= 2 && profile.cardinality <= 30);
    const target =
      profileByName(nominal.filter((profile) => profile.field !== source?.field), [
        'target',
        'to',
        'destination',
        'downstream',
      ]) ?? nominal.find((profile) => profile.field !== source?.field && profile.cardinality >= 2 && profile.cardinality <= 30);
    if (source && target) {
      const sourceNames = new Set(stringValues(data, source.field));
      const targetNames = new Set(stringValues(data, target.field));
      const sharedNodes = [...sourceNames].filter((value) => targetNames.has(value)).length;
      const namedFlow =
        fieldNameMatches(source.field, ['source', 'from', 'origin', 'upstream']) ||
        fieldNameMatches(target.field, ['target', 'to', 'destination', 'downstream']);
      if (namedFlow || sharedNodes > 0) {
        pushValid(
          candidates,
          {
            spec: {
              type: 'sankey',
              data,
              encoding: { source: fieldDef(source), target: fieldDef(target), value: fieldDef(measure) },
              title: `${title(measure.field)} flow from ${title(source.field)} to ${title(target.field)}`,
            } as ChartSpec,
            score: 0.82,
            family: 'relationship',
            rationale: `${title(source.field)} and ${title(target.field)} form source and target entities with positive ${title(measure.field)}, so a sankey shows flow magnitude.`,
          },
          opts.intent,
        );
      }
    }
  }

  if (measure && hasPositiveValues(data, measure.field)) {
    const category = nominal.find((profile) => profile.cardinality > 7);
    if (category) {
      const group = firstLowCardNominal(profiles, new Set([category.field, measure.field]));
      pushValid(
        candidates,
        {
          spec: {
            type: 'treemap',
            data,
            encoding: {
              category: fieldDef(category),
              value: fieldDef(measure),
              ...(group ? { group: fieldDef(group) } : {}),
            },
            title: `${title(measure.field)} by ${title(category.field)}`,
          } as ChartSpec,
          score: 0.7,
          family: 'composition',
          rationale: `${title(category.field)} has ${category.cardinality} categories, too many for a clear pie, so a treemap shows part-to-whole area by ${title(measure.field)}.`,
        },
        opts.intent,
      );
    }
  }

  if (measure) {
    const category = lowNominal.find((profile) => {
      const counts = new Map<string, number>();
      for (const row of data) {
        const value = row[profile.field];
        if (value == null) continue;
        const key = String(value);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return counts.size >= 2 && [...counts.values()].every((count) => count >= 5);
    });
    if (category) {
      pushValid(
        candidates,
        {
          spec: {
            type: 'box',
            data,
            encoding: { x: fieldDef(category), y: fieldDef(measure) },
            title: `${title(measure.field)} distribution by ${title(category.field)}`,
          } as ChartSpec,
          score: 0.81,
          family: 'distribution',
          rationale: `${title(category.field)} repeats with many ${title(measure.field)} observations per category, so a box plot summarizes spread and outliers.`,
        },
        opts.intent,
      );
    }
  }

  if (measure) {
    const date = profiles.find((profile) => profile.type === 'temporal');
    if (date) {
      const dates = distinctDates(data, date.field);
      const spanDays = dates.length > 1 ? (dates[dates.length - 1].getTime() - dates[0].getTime()) / 86400000 : 0;
      const density = spanDays > 0 ? dates.length / spanDays : 0;
      if (dates.length >= 180 && spanDays >= 300 && density >= 0.45) {
        pushValid(
          candidates,
          {
            spec: {
              type: 'calendarHeatmap',
              data,
              encoding: { date: fieldDef(date), color: fieldDef(measure) },
              title: `${title(measure.field)} by day`,
            } as ChartSpec,
            score: 0.72,
            family: 'density',
            rationale: `${title(date.field)} is daily temporal data spanning about a year, so a calendar heatmap shows day-by-day ${title(measure.field)} intensity.`,
          },
          opts.intent,
        );
      }
    }
  }

  if (measure) {
    const x = profiles.find(
      (profile) =>
        (profile.type === 'temporal' || profile.type === 'nominal' || profile.type === 'ordinal') &&
        profile.cardinality === 2,
    );
    const series = nominal.find((profile) => profile.field !== x?.field && profile.cardinality >= 2);
    if (x && series) {
      const xValues = new Set(stringValues(data, x.field));
      if (groupsWithAllValues(data, series.field, x.field, xValues) >= 2) {
        pushValid(
          candidates,
          {
            spec: {
              type: 'slope',
              data,
              encoding: { x: fieldDef(x), y: fieldDef(measure), series: fieldDef(series) },
              title: `${title(measure.field)} change by ${title(series.field)}`,
              colorByChange: true,
            } as ChartSpec,
            score: 0.79,
            family: 'trend',
            rationale: `${title(x.field)} has exactly two positions for each ${title(series.field)}, so a slope chart emphasizes before-and-after change in ${title(measure.field)}.`,
          },
          opts.intent,
        );
      }
    }
  }

  if (measure && nominal.length >= 1) {
    const group = profiles.find((profile) => profile.field !== measure.field && profile.cardinality === 2);
    const category = nominal.find((profile) => profile.field !== group?.field && profile.cardinality >= 2);
    if (group && category) {
      const groupValues = new Set(stringValues(data, group.field));
      if (groupsWithAllValues(data, category.field, group.field, groupValues) >= 2) {
        pushValid(
          candidates,
          {
            spec: {
              type: 'dumbbell',
              data,
              encoding: { category: fieldDef(category), value: fieldDef(measure), group: fieldDef(group) },
              title: `${title(measure.field)} gap by ${title(category.field)}`,
              sort: 'gap',
            } as ChartSpec,
            score: 0.78,
            family: 'comparison',
            rationale: `${title(group.field)} has exactly two groups within each ${title(category.field)}, so a dumbbell chart makes the ${title(measure.field)} gap easy to compare.`,
          },
          opts.intent,
        );
      }
    }
  }

  if (data.length === 1 && quantitative.length >= 2) {
    const value =
      profileByName(quantitative, ['value', 'actual', 'current', 'sales', 'revenue']) ?? quantitative[0];
    const target = profileByName(
      quantitative.filter((profile) => profile.field !== value.field),
      ['target', 'goal', 'budget', 'plan', 'quota'],
    );
    const max = profileByName(
      quantitative.filter((profile) => profile.field !== value.field && profile.field !== target?.field),
      ['max', 'total', 'limit', 'capacity'],
    );
    const valueNumber = numericValues(data, value.field)[0];
    const targetNumber = target ? numericValues(data, target.field)[0] : undefined;
    const maxNumber = max ? numericValues(data, max.field)[0] : undefined;
    if (target && Number.isFinite(targetNumber)) {
      pushValid(
        candidates,
        {
          spec: {
            type: 'bullet',
            data,
            value: { field: value.field },
            target: { field: target.field },
            max: Number.isFinite(maxNumber) ? maxNumber : undefined,
            label: title(value.field),
            title: `${title(value.field)} vs ${title(target.field)}`,
          } as ChartSpec,
          score: 0.86,
          family: 'value',
          rationale: `${title(value.field)} is a single value with ${title(target.field)} as a target, so a bullet graph shows compact KPI attainment.`,
        },
        opts.intent,
      );
    }
    if ((max || target) && typeof valueNumber === 'number' && Number.isFinite(valueNumber)) {
      const numericTarget =
        typeof targetNumber === 'number' && Number.isFinite(targetNumber) ? targetNumber : valueNumber;
      const gaugeMax =
        typeof maxNumber === 'number' && Number.isFinite(maxNumber)
          ? maxNumber
          : Math.max(valueNumber, numericTarget) * 1.2;
      if (gaugeMax > 0 && gaugeMax > valueNumber) {
        pushValid(
          candidates,
          {
            spec: {
              type: 'gauge',
              data,
              value: { field: value.field },
              max: gaugeMax,
              target: target ? { field: target.field } : undefined,
              label: title(value.field),
              title: `${title(value.field)} attainment`,
            } as ChartSpec,
            score: 0.84,
            family: 'value',
            rationale: `${title(value.field)} is a single value against ${target ? title(target.field) : title(max?.field ?? 'Maximum')}, so a gauge shows progress on a bounded scale.`,
          },
          opts.intent,
        );
      }
    }
  }

  if (ordered.length > 0 && measure) {
    const x = ordered[0];
    const encoding: Encoding & { x: FieldDef; y: FieldDef } = { x: fieldDef(x), y: fieldDef(measure) };
    const series = firstLowCardNominal(profiles, new Set([x.field, measure.field]));
    if (series) encoding.series = fieldDef(series);
    pushValid(
      candidates,
      {
        spec: {
          type: 'line',
          data,
          encoding,
          title: `${title(measure.field)} over ${title(x.field)}`,
        } as ChartSpec,
        score: 0.92,
        family: 'trend',
        rationale: `${title(x.field)} is ${x.type}, so a line chart shows how ${title(measure.field)} changes over ordered rows${series ? `, split by low-cardinality ${title(series.field)}` : ''}.`,
      },
      opts.intent,
    );
  }

  if (measure) {
    const category = lowNominal[0];
    if (category) {
      pushValid(
        candidates,
        {
          spec: {
            type: 'bar',
            data,
            encoding: { x: fieldDef(category), y: fieldDef(measure) },
            title: `${title(measure.field)} by ${title(category.field)}`,
          } as ChartSpec,
          score: 0.84,
          family: 'comparison',
          rationale: `${title(category.field)} has ${category.cardinality} categories, making bars a good comparison of ${title(measure.field)}.`,
        },
        opts.intent,
      );
      if (category.cardinality <= 7) {
        pushValid(
          candidates,
          {
            spec: {
              type: 'pie',
              data,
              encoding: { theta: fieldDef(measure), color: fieldDef(category) },
              title: `${title(measure.field)} share by ${title(category.field)}`,
            } as ChartSpec,
            score: 0.58,
            family: 'composition',
            rationale: `${title(category.field)} has ${category.cardinality} slices, so a pie can show part-to-whole share for ${title(measure.field)}.`,
          },
          opts.intent,
        );
      }
    } else if (manyNominal.length > 0) {
      const wideCategory = manyNominal[0];
      pushValid(
        candidates,
        {
          spec: {
            type: 'bar',
            data,
            encoding: { x: fieldDef(wideCategory), y: fieldDef(measure) },
            title: `${title(measure.field)} by ${title(wideCategory.field)}`,
          } as ChartSpec,
          score: 0.62,
          family: 'comparison',
          rationale: `${title(wideCategory.field)} has ${wideCategory.cardinality} categories; use this bar chart with top-N filtering or grouping to keep labels readable.`,
        },
        opts.intent,
      );
    }
  }

  if (quantitative.length >= 2) {
    const [x, y] = quantitative;
    const encoding: Encoding & { x: FieldDef; y: FieldDef } = { x: fieldDef(x), y: fieldDef(y) };
    const size = quantitative[2];
    const color = firstLowCardNominal(profiles, new Set([x.field, y.field]));
    if (size) encoding.size = fieldDef(size);
    if (color) encoding.color = fieldDef(color);
    pushValid(
      candidates,
      {
        spec: {
          type: 'scatter',
          data,
          encoding,
          title: `${title(y.field)} vs ${title(x.field)}`,
        } as ChartSpec,
        score: 0.86,
        family: 'relationship',
        rationale: `${title(x.field)} and ${title(y.field)} are quantitative, so scatter reveals their relationship${size ? ` with ${title(size.field)} as bubble size` : ''}${color ? ` and ${title(color.field)} as color` : ''}.`,
      },
      opts.intent,
    );
  }

  if (quantitative.length === 1) {
    const q = quantitative[0];
    pushValid(
      candidates,
      {
        spec: {
          type: 'histogram',
          data,
          encoding: { x: fieldDef(q) },
          title: `${title(q.field)} distribution`,
        } as ChartSpec,
        score: 0.78,
        family: 'distribution',
        rationale: `${title(q.field)} is the only quantitative field, so a histogram shows its distribution.`,
      },
      opts.intent,
    );
    pushValid(
      candidates,
      {
        spec: {
          type: 'kpi',
          data,
          value: { field: q.field, aggregate: 'sum' },
          label: `Total ${title(q.field)}`,
          title: `Total ${title(q.field)}`,
        } as ChartSpec,
        score: 0.62,
        family: 'value',
        rationale: `${title(q.field)} is the only quantitative field, so a KPI summarizes it as a total.`,
      },
      opts.intent,
    );
  }

  if (lowNominal.length >= 2 && measure) {
    const [x, y] = lowNominal;
    pushValid(
      candidates,
      {
        spec: {
          type: 'heatmap',
          data,
          encoding: { x: fieldDef(x), y: fieldDef(y), color: fieldDef(measure) },
          title: `${title(measure.field)} by ${title(x.field)} and ${title(y.field)}`,
        } as ChartSpec,
        score: 0.76,
        family: 'density',
        rationale: `${title(x.field)} and ${title(y.field)} are low-cardinality categories, so a heatmap shows ${title(measure.field)} across their combinations.`,
      },
      opts.intent,
    );
    pushValid(
      candidates,
      {
        spec: {
          type: 'matrix',
          data,
          rows: [y.field],
          columns: [x.field],
          values: [{ field: measure.field, op: 'sum' }],
          title: `${title(measure.field)} matrix`,
        } as ChartSpec,
        score: 0.68,
        family: 'density',
        rationale: `A matrix summarizes ${title(measure.field)} by ${title(y.field)} rows and ${title(x.field)} columns.`,
      },
      opts.intent,
    );
  }

  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.maxResults ?? 5)
    .map(({ spec, score, rationale }) => ({ spec, score, rationale }));
}
