/** Layered Vega-Lite views: marks around the same values become one chart, and marks for different measures a combo. */

import { aggregateRaw } from '../../pivot';
import { dataFields } from '../../util/profile';
import type { Datum } from '../../types';
import { accessor, toNumber } from '../../util/data';
import { measureTitle } from '../encodingAggregate';
import { applyTransforms } from '../transform';
import { groupRows } from '../transform/group';
import type { Annotation, ComboMark, FieldDef } from '../types';
import { plot, type Series } from './charts';
import { columnName, compact, either, list, object, plainValue, read, solidColor, text, type Drop, type Json } from './shared';
import { aggregateOp, fieldName, literal, type Table } from './vegaData';
import { Unit, valueLabels } from './vegaUnit';

/** More lines than this from a column are data rather than reference marks. */
const MAX_REFERENCES = 12;

const COMBO_MARKS: Record<string, ComboMark> = { bar: 'bar', line: 'line', area: 'area', point: 'scatter' };
/** What a chart is when several marks show the same values: the first of these that is among them. */
const LEADERS = ['boxplot', 'bar', 'rect', 'arc', 'area', 'line', 'point', 'rule'];

const isConstant = ({ encoding }: Unit, channel: string): boolean => encoding[channel]?.datum !== undefined;

/** Layers that only appear while pointing at the chart, which has a crosshair and tooltips of its own. */
const isHidden = ({ table, options, encoding }: Unit): boolean => table.selections.length > 0 || options.opacity === 0 || encoding.opacity?.value === 0;

/** Whether a mark sits at a fixed place on one axis and runs along the whole of the other. */
function isReference(unit: Unit): boolean {
  const { mark, encoding } = unit;
  if (mark !== 'rule' && mark !== 'rect' && mark !== 'text') return false;
  return isConstant(unit, 'x') || isConstant(unit, 'y') || (mark !== 'text' && (encoding.x === undefined) !== (encoding.y === undefined));
}

const isComputed = ({ encoding }: Unit): boolean => ['x', 'y'].some((channel) => encoding[channel]?.aggregate !== undefined);

/** The constant text of a text layer, or the text of each of its rows. */
function wordsOf({ options, encoding, table }: Unit): (string | undefined)[] {
  const fixed = text(either({ options, encoding }, 'encoding.text.value', 'encoding.text.datum', 'options.text'));
  const { field } = encoding.text ?? {};
  return fixed === undefined && field !== undefined ? table.rows.map(accessor(fieldName(field))).map(text) : [fixed];
}

/** Where a layer's marks are along one channel. */
function placesOf({ encoding, table: { rows } }: Unit, channel: string): unknown[] {
  const { datum, field, aggregate } = encoding[channel] ?? {};
  if (datum !== undefined) return [literal(datum)];
  if (field === undefined) return [];
  const values = rows.map(accessor(fieldName(field)));
  const op = aggregateOp(aggregate);
  if (!op) return values.map(plainValue);
  const value = aggregateRaw(values, op);
  // Nobody reads more digits off a line.
  return [typeof value === 'number' ? Number(value.toPrecision(6)) : plainValue(value)];
}

/** Lines, bands and points at fixed values. `flipped` charts have their values along x. */
function annotationsOf(unit: Unit, flipped: boolean): Annotation[] {
  const { mark, encoding, table, options } = unit;
  const color = unit.ink;
  const words = wordsOf(unit);
  const [xs, ys] = [placesOf(unit, 'x'), placesOf(unit, 'y')];
  if (mark !== 'rule' && mark !== 'rect' && !isReference(unit) && xs.length > 0 && ys.length > 0) {
    return xs.map((x, i) => compact({ type: 'point', x, y: ys[i], label: words[i] ?? words[0], color }) as Annotation);
  }
  const channel = isConstant(unit, 'y') || encoding.x === undefined ? 'y' : 'x';
  const [starts, ends] = [placesOf(unit, channel), placesOf(unit, `${channel}2`)];
  const { field } = encoding.color ?? {};
  const names = mark === 'rect' && field !== undefined ? table.rows.map(accessor(fieldName(field))).map(text) : words;
  const dash = list(options.strokeDash).filter((length): length is number => typeof length === 'number');
  return starts.map((value, i) => compact({
    axis: (channel === 'x') !== flipped ? 'x' as const : undefined,
    ...(ends.length > 0 ? { from: value, to: ends[i] ?? ends[0] } : { value, strokeDash: dash.length > 0 ? dash : undefined }),
    label: names[i] ?? (names.length === 1 ? names[0] : undefined),
    color,
  }) as Annotation);
}

/** Reference marks of all layers, with the text at the same place as their label. */
function annotate(units: readonly Unit[], flipped: boolean, split: boolean, lost: (unit: Unit) => void): Annotation[] {
  const made: Annotation[] = [];
  const seen = new Set<string>();
  for (const unit of [...units].sort((a, b) => Number(a.mark === 'text') - Number(b.mark === 'text'))) {
    // Each panel would need an average of its own.
    const own = (split && isComputed(unit) ? [] : annotationsOf(unit, flipped)).filter((one) => {
      const key = JSON.stringify(one);
      return (one.value ?? one.from ?? one.y) != null && !seen.has(key) && seen.add(key);
    });
    if (own.length === 0 || own.length > MAX_REFERENCES) {
      lost(unit);
      continue;
    }
    for (const one of own) {
      const marked = unit.mark === 'text' && one.type !== 'point' ? made.find((other) => other.value === one.value && other.axis === one.axis && !other.label) : undefined;
      if (marked) marked.label = one.label;
      else made.push(one);
    }
  }
  return made;
}

/** A thin rule from low to high behind a bar from open to close. */
function candlestick(units: readonly Unit[]): Json | undefined {
  const [wick, body] = ['rule', 'bar'].map((mark) => units.find((unit) => unit.mark === mark && unit.has('x') && unit.has('y') && unit.has('y2')));
  if (!wick || !body || wick.signature('x') !== body.signature('x')) return undefined;
  const ends = ['y', 'y2'].map((channel) => ({ ...wick.define(channel), title: undefined }));
  const [first = {}] = wick.table.rows;
  if (toNumber(first[ends[0].field]) > toNumber(first[ends[1].field])) ends.reverse();
  const [open, close] = [body.define('y'), body.define('y2')];
  const title = wick.define('y').title ?? open.title;
  return {
    type: 'candlestick',
    encoding: { x: body.define('x', true), open: { ...open, title: undefined, scale: undefined }, high: ends[1], low: ends[0], close: { ...close, scale: wick.define('y').scale } },
    axes: { y: { title } },
    ...body.table.source,
  };
}

/** Dots at both ends of a rule, which take a row each here. */
function dumbbell(units: readonly Unit[], drop: Drop): Json | undefined {
  const rule = units.find((unit) => unit.mark === 'rule' && unit.has('x2') && unit.has('y') && !unit.measures('y'));
  const dots = units.filter(({ mark }) => mark === 'point');
  if (!rule || dots.length !== 2 || units.length !== 3 || dots.some((unit) => unit.signature('y') !== rule.signature('y') || !unit.measures('x'))) return undefined;
  const { table } = rule;
  const ends = dots.map((unit) => unit.define('x').field);
  if (ends[0] === ends[1] || [rule.define('x').field, rule.define('x2').field].some((field) => !ends.includes(field))) return undefined;
  const { title, format, scale } = rule.define('x');
  const category = rule.define('y');
  const [group, value] = [columnName('measure', 'end', new Set(dataFields(table.rows))), columnName('value', 'amount', new Set(dataFields(table.rows)))];
  table.add({ fold: ends, as: [group, value] });
  const colors = dots.map(({ ink }) => ink);
  dots.forEach((unit) => unit.group && drop(`${unit.path}encoding.${unit.group}`));
  return {
    type: 'dumbbell',
    encoding: { category, value: { field: value, title, format, scale }, group: { field: group } },
    palette: colors.every((color) => color !== undefined) && colors[0] !== colors[1] ? colors : undefined,
    axes: { x: rule.axis('x'), y: rule.axis('y') },
    ...table.source,
  };
}

const leaderOf = (group: readonly Unit[]): Unit => {
  const ranked = [...group].sort((a, b) => LEADERS.indexOf(a.mark) - LEADERS.indexOf(b.mark));
  // Dots joined by a line for each name are a chart of their own, drawn from the dots.
  const dots = ranked[0].mark === 'line' && ranked[0].sideways ? group.find(({ mark }) => mark === 'point') : undefined;
  return dots ?? ranked[0];
};

/** Marks with the same position and value, layer by layer. */
function groupsOf(units: readonly Unit[]): Unit[][] {
  const groups = new Map<string, Unit[]>();
  for (const unit of units) {
    const key = ['x', 'y', 'theta'].map((channel) => unit.signature(channel)).join();
    groups.set(key, [...(groups.get(key) ?? []), unit]);
  }
  return [...groups.values()];
}

/** The channel a chart measures along, and the one it lists positions on. */
const axesOf = (unit: Unit): [along: string, across: string] => (unit.sideways ? ['y', 'x'] : ['x', 'y']);

const isStacked = (unit: Unit, across: string): boolean => {
  const { stack } = unit.encoding[across] ?? {};
  return unit.group !== undefined && (unit.mark === 'bar' || unit.mark === 'area') && stack !== null && stack !== false;
};

const nameOf = (unit: Unit, y: FieldDef): string => text(unit.encoding.color?.datum) ?? (measureTitle(y) || y.field);

/** A layer's rows as one series for each of its groups, for layers whose rows don't come from one table. */
function seriesOf(unit: Unit, along: string, across: string, right: boolean): Series[] {
  const [x, y, group] = [unit.define(along, true), unit.value(across), unit.group && unit.define(unit.group)];
  const value = '#value';
  const rows = y.aggregate
    ? applyTransforms([{ aggregate: [{ op: y.aggregate, field: y.field, as: value }], groupby: [...new Set([x.field, ...(group ? [group.field] : [])])] }], unit.table.rows)
    : unit.table.rows;
  const [readX, readY] = [accessor(x.field), accessor(y.aggregate ? value : y.field)];
  return groupRows(rows, group ? [group.field] : []).map(({ keys, rows: own }): Series => ({
    name: group ? text(plainValue(keys[0])) : nameOf(unit, y),
    mark: COMBO_MARKS[unit.mark],
    points: own.map((row: Datum) => ({ x: plainValue(readX(row)), y: plainValue(readY(row)) })),
    stack: isStacked(unit, across) ? '' : undefined,
    color: group ? undefined : unit.ink,
    curve: unit.curve,
    markers: unit.markers,
    right,
  }));
}

/** Layers for different measures over one position. */
function combine(groups: readonly Unit[][], view: Json, lost: (unit: Unit) => void): Json | undefined {
  const [lead] = groups.map(leaderOf);
  const [along, across] = axesOf(lead);
  const independent = read(view, 'resolve.scale.y') === 'independent';
  const layers = groups.flatMap((group) => {
    const unit = leaderOf(group);
    const fits = COMBO_MARKS[unit.mark] !== undefined && unit.signature(along) === lead.signature(along);
    if (!fits) group.forEach(lost);
    return fits ? [{ unit, dotted: unit.mark === 'line' && group.some(({ mark }) => mark === 'point') }] : [];
  });
  if (layers.length < 2) return undefined;
  const drawn = layers.map(({ unit, dotted }, i) => {
    const [x, y] = [unit.define(along, true), unit.value(across)];
    return { unit, x, y, right: independent && i > 0, series: unit.group ? unit.define(unit.group) : undefined, points: dotted || unit.markers ? true : undefined };
  });
  const right = drawn.find((layer) => layer.right);
  // One title for several layers is the axis's, and none of them can have it as its name.
  const onLeft = drawn.filter((layer) => !layer.right);
  const shared = onLeft.length > 1 && onLeft.every(({ y }) => y.title === onLeft[0].y.title) ? onLeft[0].y.title : undefined;
  if (shared !== undefined) for (const layer of onLeft) layer.y = { ...layer.y, title: undefined };
  const axes = { x: lead.axis(along), y: { title: shared, ...lead.axis(across) }, y2: right?.unit.axis(across) };
  const aggregated = drawn.filter(({ y }) => y.aggregate).length;
  const facet = lead.facet();
  if (drawn.every(({ unit }) => unit.table.equals(lead.table)) && (aggregated === 0 || (aggregated === drawn.length && drawn.every(({ series }) => !series)))) {
    return {
      type: 'combo',
      encoding: { x: drawn[0].x },
      layers: drawn.map(({ unit, y, series, right: onRight, points }) => compact({
        mark: COMBO_MARKS[unit.mark],
        axis: onRight ? 'right' : undefined,
        encoding: { y, series },
        stack: isStacked(unit, across) ? true : undefined,
        curve: unit.curve,
        points,
        name: text(unit.encoding.color?.datum),
        color: series ? undefined : unit.ink,
      })),
      axes,
      facet,
      ...lead.table.source,
    };
  }
  const [{ x, y }] = drawn;
  return plot({
    series: drawn.flatMap(({ unit, right: onRight }) => seriesOf(unit, along, across, onRight)),
    x: { name: x.field, title: x.title, format: x.format, type: x.type === 'temporal' ? 'temporal' : lead.measures(along) ? undefined : 'category', scale: x.scale, options: axes.x },
    y: { name: y.field, title: shared ?? measureTitle(y), format: y.format, scale: y.scale, options: lead.axis(across) },
    right: right && { name: right.y.field, title: measureTitle(right.y), format: right.y.format, scale: right.y.scale, options: axes.y2 },
    names: { series: drawn.find(({ series }) => series)?.series?.field },
  });
}

/** Print what a text layer says about each mark: its value, its group's name, or another column. */
function label(chart: Json, unit: Unit, words: Unit, table: Table): Json {
  const said = words.signature('text');
  const [, across] = axesOf(unit);
  const def = words.define('text');
  const type = String(chart.type);
  if (type === 'heatmap') return { labels: valueLabels(def.format) };
  if (type === 'pie') {
    const content = said === words.signature('color') || said === unit.signature('color') ? 'category' : said === unit.signature('theta') ? 'value' : undefined;
    return content ? { labels: { content } } : {};
  }
  if (!['bar', 'line', 'area', 'scatter'].includes(type)) return {};
  const value = unit.encoding[across] ?? {};
  if (said === unit.signature(across) || (def.aggregate === 'count' && value.aggregate === 'count')) return { labels: valueLabels(def.format) };
  if (unit.group && said === unit.signature(unit.group)) return type === 'scatter' ? {} : { labels: { content: 'series', ...(type === 'bar' ? {} : { points: 'last' }) }, legend: false };
  // A column that only the text layer computes.
  if (table.data === words.table.data && words.table.steps.length > table.steps.length) table.add(...words.table.steps.slice(table.steps.length));
  return { encoding: { ...object(chart.encoding), label: def } };
}

/** The unit over the table that the ends of its interval were computed in, which has its center as a column. */
function recentered(unit: Unit, span: Unit, center: FieldDef, drop: Drop): Unit {
  const [along, across] = axesOf(unit);
  const { field, type } = span.define(along);
  const plain = { timeUnit: undefined, bin: undefined, aggregate: undefined };
  const encoding = { ...unit.encoding, [along]: { ...unit.encoding[along], ...plain, field, type }, [across]: { ...unit.encoding[across], ...plain, field: center.field } };
  return new Unit({ ...unit.options, type: unit.mark }, encoding, span.table, unit.path, drop);
}

export function drawLayers(units: readonly Unit[], view: Json, drop: Drop): Json | undefined {
  const lost = ({ path }: Unit): void => drop(path.replace(/\.$/, ''));
  const shown = units.filter((unit) => !isHidden(unit));
  const whole = candlestick(shown) ?? dumbbell(shown, drop);
  if (whole) return whole;

  const roles: Record<'main' | 'reference' | 'words' | 'span' | 'trend', Unit[]> = { main: [], reference: [], words: [], span: [], trend: [] };
  for (const unit of shown) {
    const ranged = unit.mark.startsWith('error') || (unit.has('y2') && ['area', 'rule', 'bar', 'rect'].includes(unit.mark)) || (unit.has('x2') && unit.mark === 'rule');
    const role = unit.table.trend ? 'trend' : isReference(unit) ? 'reference' : unit.mark === 'text' ? 'words' : ranged ? 'span' : 'main';
    roles[role].push(unit);
  }
  // Intervals with nothing inside them are the chart.
  if (roles.main.length === 0) roles.main.push(...roles.span.splice(0, 1));
  if (roles.main.length === 0) roles.main.push(...roles.words.splice(0, 1));
  const [first] = roles.main;
  if (!first) return undefined;
  // A few points or words with data of their own are notes on the chart.
  for (const role of ['main', 'words'] as const) {
    const notes = roles[role].filter((unit) => unit !== first && (unit.mark === 'point' || unit.mark === 'text') && unit.table.data !== first.table.data && unit.table.rows.length <= MAX_REFERENCES);
    roles[role] = roles[role].filter((unit) => !notes.includes(unit));
    roles.reference.push(...notes);
  }

  const groups = groupsOf(roles.main);
  const lead = leaderOf(groups[0]);
  let unit = lead;
  let chart = groups.length > 1 ? combine(groups, view, lost) : undefined;
  const isCombo = chart !== undefined;
  if (!chart) {
    const [span, ...spare] = roles.span.filter((one) => one.signature(axesOf(lead)[0]) === lead.signature(axesOf(lead)[0]));
    [...spare, ...roles.span.filter((one) => one !== span && !spare.includes(one))].forEach(lost);
    const interval = span?.interval();
    if (interval?.center && span.table.steps.length > lead.table.steps.length) unit = recentered(lead, span, interval.center, drop);
    unit.ranged = interval !== undefined;
    chart = unit.chart();
    if (!chart) return undefined;
    if (interval) chart.encoding = { ...object(chart.encoding), yMin: interval.low, yMax: interval.high };
    if (chart.type === 'line' && groups[0].some(({ mark }) => mark === 'point')) chart.points = true;
    for (const other of groups[0]) {
      if (other.mark === lead.mark && other !== lead) lost(other);
      else if (other.group && !lead.group) drop(`${other.path}encoding.${other.group}`);
    }
    for (const words of roles.words) Object.assign(chart, label(chart, unit, words, unit.table));
    chart = { ...chart, ...unit.table.source };
  } else {
    roles.span.forEach(lost);
    roles.words.forEach(lost);
  }

  const [trend, ...moreTrends] = roles.trend;
  moreTrends.forEach(lost);
  if (trend && !isCombo && ['scatter', 'line', 'area'].includes(String(chart.type))) {
    const config = compact({ ...trend.table.trend!.config, color: solidColor(trend.ink) });
    chart.trendline = Object.keys(config).length > 0 ? config : true;
  } else if (trend) lost(trend);
  const annotations = annotate(roles.reference, unit.sideways && chart.orientation === 'horizontal', chart.facet !== undefined, lost);
  return annotations.length > 0 ? { ...chart, annotations } : chart;
}
