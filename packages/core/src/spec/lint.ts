/**
 * Dataviz linter — best-practice rules that encode the visualization expertise an
 * agent may lack. Each rule is pure and returns findings with a stable `rule` id
 * and a `severity` ('warning' | 'info'), so an agent can recognize, suppress, or
 * learn from a specific issue. Findings are surfaced through `validateSpec`'s
 * `warnings`, and directly via {@link lintSpec}.
 *
 * Rules lint the *effective* data (after `transform`), so cardinality reflects
 * what actually renders (e.g. pie slices after an `aggregate`). The linter never
 * throws and never blocks rendering — it is advisory only.
 */

import type { Datum, FieldType } from '../types';
import type { ChartSpec, ComboSpec, Encoding, FieldDef, ScaleType } from './types';
import { accessor, inferType, toKey, toNumber, uniqueValues } from '../util/data';
import { holdsYears } from '../util/years';
import { encodingAggregate } from './encodingAggregate';
import { unixTime } from './textValues';
import { applyTransforms } from './transform';
import type { ValidationError } from './validate';

/** A lint finding always carries a `rule` id and a non-error `severity`. */
export interface LintFinding extends ValidationError {
  rule: string;
  severity: 'warning' | 'info';
}

/** Thresholds, named so they are easy to tune and reference in messages. */
const MAX_PIE_SLICES = 7;
const MAX_SERIES = 12;
const MAX_DISCRETE_AXIS = 50;

/** Charts of raw observations, which an `aggregate` would flatten into single values. */
const DISTRIBUTIONS: ReadonlySet<string> = new Set(['histogram', 'box', 'violin']);

/** Channels that map to a positional/categorical axis on cartesian charts. */
const POSITIONAL_AXES: (keyof Encoding)[] = ['x', 'y'];
const SERIES_CHANNELS: (keyof Encoding)[] = ['series', 'color'];

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Read a channel as a {@link FieldDef} when it has a string `field`. */
function fieldDef(encoding: Encoding | undefined, channel: keyof Encoding): FieldDef | undefined {
  const def = encoding?.[channel];
  if (isObject(def) && typeof def.field === 'string' && def.field !== '') return def as FieldDef;
  return undefined;
}

/** Apply transforms defensively so a malformed pipeline never breaks linting. */
function effectiveData(spec: ChartSpec): Datum[] {
  const data = Array.isArray(spec.data) ? (spec.data as Datum[]) : [];
  if (!('transform' in spec) || !Array.isArray(spec.transform) || spec.transform.length === 0) return data;
  try {
    return applyTransforms(spec.transform, data);
  } catch {
    return data;
  }
}

function makeAdder(findings: LintFinding[]) {
  return (rule: string, path: string, message: string, severity: 'warning' | 'info' = 'warning') =>
    findings.push({ rule, path, message, severity });
}

/** Marks placed on a real time axis, so how an x or y field is typed changes where they land. */
function hasTimeAxis(spec: ChartSpec): boolean {
  if (spec.type === 'combo') return Array.isArray(spec.layers) && !spec.layers.some((layer) => isObject(layer) && layer.mark === 'bar');
  return spec.type === 'line' || spec.type === 'area' || spec.type === 'scatter';
}

/** Column names that say their numbers are points in time. */
const TIME_NAME = /(?:^|[^a-z])(?:time|date|datetime|timestamp|epoch|ts|at)(?:$|[^a-z])/i;

/** Dates typed as categories lose their spacing; year numbers typed as dates land in 1970, and untyped Unix time is a huge number. */
function lintTimeAxes(findings: LintFinding[], spec: ChartSpec, encoding: Encoding | undefined, data: Datum[]): void {
  if (!encoding) return;
  for (const channel of POSITIONAL_AXES) {
    const def = fieldDef(encoding, channel);
    if (!def) continue;
    const path = `encoding.${channel}.type`;
    if (!def.type) {
      if (!TIME_NAME.test(def.field.replace(/([a-z])([A-Z])/g, '$1 $2')) || !unixTime(data, def.field)) continue;
      findings.push({
        rule: 'unix-time-as-number',
        path,
        message: `Field "${def.field}" holds Unix time, which is drawn as a plain number unless you set type:"temporal".`,
        severity: 'warning',
        fixLevel: 'data',
        fix: [{ op: 'add', path: `/encoding/${channel}/type`, value: 'temporal' }],
      });
      continue;
    }
    if (!hasTimeAxis(spec)) continue;
    if ((def.type === 'nominal' || def.type === 'ordinal') && inferType(data, def.field) === 'temporal') {
      findings.push({
        rule: 'temporal-typed-as-categorical',
        path,
        message: `Field "${def.field}" looks temporal but is typed "${def.type}", so its dates are evenly spaced. Set type:"temporal" so it scales as time.`,
        severity: 'warning',
        // "ordinal" is how a spec asks for even spacing on purpose, so only "nominal" is corrected.
        ...(def.type === 'nominal' ? { fix: [{ op: 'replace', path: `/encoding/${channel}/type`, value: 'temporal' }] } : {}),
      });
    } else if (def.type === 'temporal' && holdsYears(data, def.field)) {
      findings.push({
        rule: 'year-typed-as-temporal',
        path,
        message: `Field "${def.field}" holds year numbers, but a temporal number is milliseconds since 1970, so every value would land in January 1970. Set type:"quantitative", or use strings such as "2024".`,
        severity: 'warning',
        fix: [{ op: 'replace', path: `/encoding/${channel}/type`, value: 'quantitative' }],
      });
    }
  }
}

/**
 * `aggregate` combines rows that agree on every other channel. A distribution needs
 * the raw rows, and a combo's layers share one table, so there it can go unused.
 */
function lintIgnoredAggregates(findings: LintFinding[], spec: ChartSpec, encoding: Encoding | undefined): void {
  if (spec.type === 'combo') {
    const asks = spec.layers.map((layer) => fieldDef(layer?.encoding, 'y')?.aggregate);
    const first = asks.findIndex((op) => op !== undefined);
    if (first < 0 || encodingAggregate(spec)) return;
    findings.push({
      rule: 'aggregate-ignored',
      path: `layers[${first}].encoding.y.aggregate`,
      severity: 'warning',
      message: asks.includes(undefined)
        ? 'The layers of a combo chart are drawn from one table, so "aggregate" applies only when every layer sets it. Give the other layers one too ("max" keeps a value that repeats at each x).'
        : 'A combo chart with a layer split into "series" cannot aggregate, so every row draws its own mark. Group the rows with an "aggregate" transform instead.',
    });
    return;
  }
  if (!DISTRIBUTIONS.has(spec.type) || !encoding) return;
  for (const channel of Object.keys(encoding) as (keyof Encoding)[]) {
    if (!fieldDef(encoding, channel)?.aggregate) continue;
    findings.push({
      rule: 'aggregate-ignored',
      path: `encoding.${channel}.aggregate`,
      severity: 'warning',
      message: `"${spec.type}" shows how raw observations are distributed, so "aggregate" is ignored.`,
      fix: [{ op: 'remove', path: `/encoding/${channel}/aggregate` }],
    });
  }
}
  function lintPieSlices(
    spec: ChartSpec,
    encoding: Encoding | undefined,
    data: Datum[],
    add: ReturnType<typeof makeAdder>,
  ): void {
    if (spec.type !== 'pie') return;
    const def = fieldDef(encoding, 'color') ?? fieldDef(encoding, 'theta');
    const slices = def ? uniqueValues(data, def.field).length : data.length;
    if (slices > MAX_PIE_SLICES) {
      add(
        'pie-too-many-slices',
        'encoding.color',
        `Pie has ${slices} slices (> ${MAX_PIE_SLICES}); proportions get hard to compare. Use a bar chart, or group small slices into "Other".`,
      );
    }
  }

  function lintSeriesCardinality(encoding: Encoding | undefined, data: Datum[], add: ReturnType<typeof makeAdder>): void {
    for (const channel of SERIES_CHANNELS) {
      const def = fieldDef(encoding, channel);
      if (!def) continue;
      if (inferType(data, def.field) === 'quantitative' && channel === 'color') continue; // continuous color is fine
      const count = uniqueValues(data, def.field).length;
      if (count > MAX_SERIES) {
        add(
          'too-many-series',
          `encoding.${channel}`,
          `"${def.field}" has ${count} distinct values (> ${MAX_SERIES}); the legend/colors become hard to tell apart. Filter, group, or facet instead.`,
        );
        break; // one finding is enough
      }
    }
  }

  function lintBarBaseline(spec: ChartSpec, encoding: Encoding | undefined, add: ReturnType<typeof makeAdder>): void {
    if (spec.type !== 'bar') return;
    const y = fieldDef(encoding, 'y');
    const scale = y?.scale;
    if (scale?.zero === false) {
      add(
        'bar-nonzero-baseline',
        'encoding.y.scale.zero',
        'Bar lengths encode magnitude, so a non-zero baseline exaggerates differences. Remove scale.zero:false (bars should start at 0).',
      );
    } else if (Array.isArray(scale?.domain) && typeof scale.domain[0] === 'number' && Math.min(scale.domain[0], Number(scale.domain[1])) > 0) {
      add(
        'bar-nonzero-baseline',
        'encoding.y.scale.domain',
        `Bar y-domain starts at ${Math.min(scale.domain[0], Number(scale.domain[1]))} (> 0); a truncated baseline exaggerates differences. Start the domain at 0.`,
      );
    }
  }

  function lintLogScales(encoding: Encoding | undefined, data: Datum[], add: ReturnType<typeof makeAdder>): void {
    if (!encoding) return;
    for (const channel of POSITIONAL_AXES) {
      const def = fieldDef(encoding, channel);
      if ((def?.scale?.type as ScaleType | undefined) !== 'log') continue;
      const read = accessor(def!.field);
      const hasNonPositive = data.some((d) => {
        const n = toNumber(read(d));
        return Number.isFinite(n) && n <= 0;
      });
      if (hasNonPositive) {
        add(
          'log-nonpositive-data',
          `encoding.${channel}.scale`,
          `"${def!.field}" has values ≤ 0, which a log scale cannot plot. Use a linear scale or filter non-positive values.`,
        );
      }
    }
  }

  function lintHighCardinalityAxis(
    spec: ChartSpec,
    encoding: Encoding | undefined,
    data: Datum[],
    add: ReturnType<typeof makeAdder>,
  ): void {
    if (spec.type !== 'bar' && spec.type !== 'line' && spec.type !== 'area') return;
    for (const channel of POSITIONAL_AXES) {
      const def = fieldDef(encoding, channel);
      if (!def) continue;
      const t = (def.type as FieldType | undefined) ?? inferType(data, def.field);
      const discrete = t === 'nominal' || t === 'ordinal' || def.scale?.type === 'band' || def.scale?.type === 'point';
      if (!discrete) continue;
      const count = uniqueValues(data, def.field).length;
      if (count > MAX_DISCRETE_AXIS) {
        add(
          'high-cardinality-axis',
          `encoding.${channel}`,
          `"${def.field}" has ${count} categories on the ${channel}-axis (> ${MAX_DISCRETE_AXIS}); labels will be unreadable. Aggregate, filter to a top-N, or use a different chart.`,
        );
      }
    }
  }

  function lintHistogram(spec: ChartSpec, encoding: Encoding | undefined, data: Datum[], add: ReturnType<typeof makeAdder>): void {
    if (spec.type !== 'histogram') return;
    const def = fieldDef(encoding, 'x');
    if (!def) return;
    const t = (def.type as FieldType | undefined) ?? inferType(data, def.field);
    if (t !== 'quantitative') {
      add(
        'histogram-nonnumeric-field',
        'encoding.x',
        `Histogram field "${def.field}" is ${t}, not quantitative — binning needs numbers. Use a numeric field, or a bar chart for categories.`,
      );
    }
  }

/** A total draws the sum of the steps before it, so a value of its own (0 stands for none) that says otherwise is worth a look. */
function lintWaterfallTotals(spec: ChartSpec, encoding: Encoding | undefined, data: Datum[], add: ReturnType<typeof makeAdder>): void {
  const [stage, value] = [fieldDef(encoding, 'stage' as keyof Encoding), fieldDef(encoding, 'value' as keyof Encoding)];
  if (spec.type !== 'waterfall' || !Array.isArray(spec.totals) || !stage || !value) return;
  const [readStage, readValue] = [accessor(stage.field), accessor(value.field)];
  const totals = new Set(spec.totals.map(toKey));
  let running = 0;
  for (const [i, row] of data.entries()) {
    const own = toNumber(readValue(row));
    const name = toKey(readStage(row));
    if (!totals.has(name) || i === 0) {
      running += own;
      if (!Number.isFinite(running)) return;
    } else if (Number.isFinite(own) && own !== 0 && Math.abs(own - running) > Math.max(1, Math.abs(running)) * 1e-6) {
      const [says, sum] = [own, running].map((number) => Number(number.toPrecision(12)).toLocaleString('en-US'));
      add('waterfall-total-differs', 'totals', `"${name}" has the value ${says}, but the steps before it add up to ${sum}, which is what its bar shows. Check for a missing step, or leave its value out.`);
      return;
    }
  }
}

/** A node takes its group from a row that starts at it, so one that links only lead to has none. */
function lintNetworkGroups(spec: ChartSpec, data: Datum[], add: ReturnType<typeof makeAdder>): void {
  if (spec.type !== 'network' || !spec.encoding?.group?.field) return;
  const { source, target, group } = spec.encoding;
  const [readSource, readTarget, readGroup] = [source, target, group].map(({ field }) => accessor(field));
  const grouped = new Set(data.filter((row) => toKey(readGroup(row)) !== '').map((row) => toKey(readSource(row))));
  const bare = [...new Set(data.map((row) => toKey(readTarget(row))))].filter((key) => key !== '' && !grouped.has(key));
  if (!grouped.size || !bare.length) return;
  const names = bare.slice(0, 3).map((name) => `"${name}"`).join(', ');
  add('network-ungrouped-nodes', 'encoding.group',
    `${bare.length} node${bare.length === 1 ? ' has' : 's have'} no color of ${bare.length === 1 ? 'its' : 'their'} own (${names}${bare.length > 3 ? ', …' : ''}), because "${group.field}" is read from the rows that have a node in "${source.field}". Add a row for each with only "${source.field}" and "${group.field}".`, 'info');
}

function lintComboAxis(spec: ChartSpec, add: ReturnType<typeof makeAdder>): void {
    if (spec.type !== 'combo' || !Array.isArray((spec as ComboSpec).layers)) return;
    const layers = (spec as ComboSpec).layers;
    const hasRight = layers.some((l) => isObject(l) && l.axis === 'right');
    const hasLeft = layers.some((l) => isObject(l) && l.axis !== 'right');
    if (hasRight && hasLeft) {
      add(
        'combo-dual-axis',
        'layers',
        'Dual-axis combo: a secondary y-axis can suggest correlations that are not real. Use it only for genuinely different units/scales, and label both axes clearly.',
        'info',
      );
  }
}

/**
 * Lint a (structurally valid) chart spec for best-practice issues. Returns an
 * empty array for slicers/dashboards or when no rule fires. Pure and total.
 */
export function lintSpec(spec: ChartSpec): LintFinding[] {
  return lintRows(spec, effectiveData(spec));
}

/** {@link lintSpec} over rows the caller already transformed. */
export function lintRows(original: ChartSpec, rows: Datum[]): LintFinding[] {
  const findings: LintFinding[] = [];
  const add = makeAdder(findings);
  if (!isObject(original) || rows.length === 0) return findings; // nothing to measure against
  const grouping = encodingAggregate(original);
  const spec = grouping?.spec ?? original;
  const data = grouping ? applyTransforms(grouping.steps, rows) : rows;
  const { encoding } = spec as { encoding?: Encoding };

  // --- Rules: dates typed as categories, year numbers typed as dates -------
  lintTimeAxes(findings, spec, encoding, data);

  // --- Rule: aggregate where nothing applies it ----------------------------
  lintIgnoredAggregates(findings, spec, encoding);

  // --- Rule: pie / donut with too many slices -----------------------------
  lintPieSlices(spec, encoding, data, add);

  // --- Rule: too many series / legend colors ------------------------------
  lintSeriesCardinality(encoding, data, add);

  // --- Rule: bar baseline not at zero -------------------------------------
  lintBarBaseline(spec, encoding, add);

  // --- Rule: log scale with non-positive data -----------------------------
  lintLogScales(encoding, data, add);

  // --- Rule: high-cardinality categorical axis ----------------------------
  lintHighCardinalityAxis(spec, encoding, data, add);

  // --- Rule: histogram on a non-numeric field ----------------------------
  // A histogram bins a quantitative measure; a nominal/temporal field can't be
  // binned meaningfully. Warn so the agent picks a numeric field (or a bar chart).
  lintHistogram(spec, encoding, data, add);

  // --- Rule: a total that contradicts its steps ---------------------------
  lintWaterfallTotals(spec, encoding, data, add);

  // --- Rule: network nodes that no row gives a group -----------------------
  lintNetworkGroups(spec, data, add);

  // --- Rule: dual-axis combo advisory -------------------------------------
  // A secondary y-axis can imply a correlation that isn't there; only use it for
  // genuinely different units. Advisory (info), fires only when both axes are used.
  lintComboAxis(spec, add);

  return findings;
}
