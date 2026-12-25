/** One Vega-Lite mark and its encoding, as the chart that draws the same thing. */

import { aggregateRaw } from '../../pivot';
import type { FieldType } from '../../types';
import { accessor, inferType, toKey, uniqueValues } from '../../util/data';
import { getField } from '../../util/field';
import { dataFields } from '../../util/profile';
import { holdsYears } from '../../util/years';
import { applyTransforms, sortRows, type BinTransform } from '../transform';
import { groupRows } from '../transform/group';
import type { AxisConfig, CurveType, FieldDef, ScaleConfig } from '../types';
import { compact, dateFormat, either, formatHint, isObject, legend, number, object, objects, palette, read, schemeName, solidColor, text, type Drop, type Json } from './shared';
import { aggregateOp, binOptions, fieldName, literal, timeColumn, type Table } from './vegaData';
import { columnCode, quote, translateExpression } from './vegaExpression';

const MARKS: Record<string, string> = { circle: 'point', square: 'point', tick: 'point', image: 'point', trail: 'line' };
const TYPES: Record<string, FieldType> = { q: 'quantitative', t: 'temporal', o: 'ordinal', n: 'nominal' };

const CURVES: Record<string, CurveType> = {
  monotone: 'monotone', natural: 'monotone', basis: 'monotone', bundle: 'monotone', cardinal: 'catmullRom', 'catmull-rom': 'catmullRom',
  step: 'step', 'step-before': 'stepBefore', 'step-after': 'stepAfter',
};

/** Channels that split marks into groups, the most telling first. */
const GROUPS = ['color', 'fill', 'stroke', 'detail', 'strokeDash', 'shape'];
/** Panels abreast that still leave each of them wide enough. */
const MAX_COLUMNS = 4;

type Direction = 'ascending' | 'descending';

/**
 * A channel that depends on a selection, as it looks while nothing is selected: the
 * chart then dims the others itself. One that depends on a test keeps what it says otherwise.
 */
function settled(source: Json): Json {
  const [condition] = objects(source.condition);
  if (!condition) return source;
  const { condition: _condition, ...otherwise } = source;
  const { param, selection, test: _test, empty, ...then } = condition;
  // What only shows once something is selected starts out hidden.
  if (param !== undefined || selection !== undefined) return empty === false || otherwise.value === 0 ? otherwise : then;
  return source.field === undefined && then.field !== undefined ? { ...then, condition } : { ...otherwise, condition };
}

/** `month:T`, `mean(price)` or `count()` as a definition. */
function definition(source: unknown): Json | undefined {
  if (isObject(source)) return settled(source);
  if (Array.isArray(source)) return definition(source[0]);
  if (typeof source !== 'string') return undefined;
  const [, call, inner, plain, type] = /^(?:(\w+)\((.*)\)|(.*?))(?::([QTON]))?$/.exec(source) ?? [];
  return compact({ field: (call ? inner : plain) || undefined, ...(call ? { [aggregateOp(call) ? 'aggregate' : 'timeUnit']: call } : {}), type });
}

/** Labels that print each mark's value. */
export const valueLabels = (format: string | undefined): true | { format: string } => (format === undefined ? true : { format });

/** The two ends of a band or an error bar, with the center they are around where that had to be computed too. */
export interface Interval {
  low: FieldDef;
  high: FieldDef;
  center?: FieldDef;
}

export class Unit {
  readonly mark: string;
  readonly options: Json;
  readonly encoding: Record<string, Json> = {};
  /** The selection whose range the x-axis shows. */
  follows?: string;
  /** Whether an interval is drawn around its marks. */
  ranged = false;
  private readonly defined = new Map<string, FieldDef>();
  /** Channels that made it into the chart, or whose loss needs no mention. */
  private readonly used = new Set<string>();

  constructor(mark: unknown, encoding: Json, readonly table: Table, readonly path: string, private readonly drop: Drop, private readonly paged = false) {
    this.options = object(mark);
    const name = String(isObject(mark) ? mark.type : mark);
    for (const [channel, source] of Object.entries(encoding)) {
      const def = definition(source);
      if (def) this.encoding[channel] = def;
    }
    // A rule with a position and one value rises from the axis like a bar, as the stem of a lollipop does.
    const stem = name === 'rule' && this.has('x') && this.has('y') && !this.has('x2') && !this.has('y2');
    this.mark = stem ? 'bar' : (MARKS[name] ?? name);
  }

  /** Whether a channel reads a column or counts rows, rather than being constant. */
  has(channel: string): boolean {
    const def = this.encoding[channel];
    return def !== undefined && ((typeof def.field === 'string' && def.field !== '') || def.aggregate === 'count');
  }

  type(channel: string): FieldType {
    const { type, aggregate, timeUnit, bin, field } = this.encoding[channel] ?? {};
    const stated = TYPES[String(type ?? '').charAt(0).toLowerCase()];
    if (aggregate !== undefined) return stated === 'temporal' ? stated : 'quantitative';
    if (timeUnit !== undefined) return timeColumn(timeUnit, '')?.repeats ? 'ordinal' : 'temporal';
    return stated ?? (bin ? 'quantitative' : inferType(this.table.rows, fieldName(field)));
  }

  private isBinned(channel: string): boolean {
    const bin = this.encoding[channel]?.bin;
    return bin === true || (isObject(bin) && bin.binned !== true);
  }

  /** Whether a channel holds amounts to read off an axis, not positions along one. */
  measures(channel: string): boolean {
    return this.has(channel) && this.type(channel) === 'quantitative' && !this.encoding[channel].bin;
  }

  /** Whether a channel holds names, which have no place on a value axis. */
  private names(channel: string): boolean {
    return this.has(channel) && (this.type(channel) === 'nominal' || this.type(channel) === 'ordinal');
  }

  /** Whether two channels show the same thing. */
  private same(one: string, other: string): boolean {
    return this.signature(one) === this.signature(other);
  }

  /** What tells the content of a channel from that of another. */
  signature(channel: string): string {
    const { field, aggregate, timeUnit, bin } = this.encoding[channel] ?? {};
    return JSON.stringify([field, aggregate, timeUnit, bin]);
  }

  /** The channel that splits the marks into groups, if any does. */
  get group(): string | undefined {
    return GROUPS.find((channel) => this.has(channel) && this.encoding[channel].aggregate === undefined && (channel !== 'shape' || this.mark === 'point') && (channel !== 'strokeDash' || this.mark === 'line'));
  }

  /** The one color all marks have. */
  get ink(): string | undefined {
    return solidColor(either(this, 'encoding.color.value', 'encoding.fill.value', 'encoding.stroke.value', 'options.color', 'options.fill', 'options.stroke'));
  }

  get curve(): CurveType | undefined {
    return this.mark === 'line' || this.mark === 'area' ? CURVES[String(this.options.interpolate)] : undefined;
  }

  /** Whether a line shows its points. */
  get markers(): boolean {
    const { point } = this.options;
    return this.mark === 'line' && !!point && point !== 'transparent' && read(point, 'opacity') !== 0;
  }

  /** The channel as a field definition, once the steps that compute its column are in place. `stated` keeps a type that differs from what the data suggests. */
  define(channel: string, stated = false): FieldDef {
    const known = this.defined.get(channel);
    if (known) return known;
    this.used.add(channel);
    const source = this.encoding[channel];
    const { timeUnit, aggregate, bin } = source;
    const from = fieldName(source.field);
    const op = aggregate === undefined ? undefined : aggregateOp(aggregate);
    if (aggregate !== undefined && !op) this.drop(`${this.path}encoding.${channel}.aggregate`);
    const time = timeUnit === undefined ? undefined : timeColumn(timeUnit, from);
    let type: FieldType | undefined = this.type(channel);
    let format = formatHint(either(source, 'axis.format', 'legend.format', 'header.format', 'format'));
    let field = from;
    if (time) {
      field = this.table.derive(JSON.stringify([from, timeUnit]), time.name, `${from} ${time.name}`, time.steps);
      // A repeating unit comes out as its name, or as a small number.
      if (time.repeats) [type, format] = [undefined, undefined];
    } else if (this.isBinned(channel)) {
      field = this.table.derive(JSON.stringify([from, bin]), `${from} (binned)`, `${from} bin`, (as) => [{ bin: from, as, ...binOptions(bin) } as BinTransform]);
    } else if (op === 'count' && source.field === undefined) field = this.filled(channel);
    if (op && type !== 'temporal') type = undefined;
    // The title of a group belongs to its legend.
    const title = GROUPS.includes(channel) && !this.measures(channel) ? undefined : this.title(channel, this.anonymous(channel) ? from : undefined);
    const def: FieldDef = compact({ field, type: type && this.statedType(type, field, stated), aggregate: op, title, format, scale: this.scale(channel) });
    if (def.type === 'temporal' && !op) def.format = dateFormat(def.format, this.table.rows.map(accessor(field)));
    this.defined.set(channel, def);
    return def;
  }

  /** Dates always say so, which formats them. Other types do where the data suggests another that is drawn differently. */
  private statedType(type: FieldType, field: string, stated: boolean): FieldType | undefined {
    const { rows } = this.table;
    if (type === 'temporal') return holdsYears(rows, field) ? undefined : type;
    if (rows.length === 0 || !stated) return undefined;
    const inferred = inferType(rows, field);
    const isName = (one: FieldType): boolean => one === 'nominal' || one === 'ordinal';
    return inferred === type || (isName(inferred) && isName(type)) ? undefined : type;
  }

  /** A title the view asks for, or `otherwise`. An empty one takes away the one an aggregated channel gets by itself. */
  private title(channel: string, otherwise?: string): string | undefined {
    const source = this.encoding[channel];
    const guide = ['axis', 'legend', 'header'].map((part) => object(source[part])).find((part) => 'title' in part);
    const title = guide ? guide.title : source.title;
    if (title === undefined) return source.axis === null ? undefined : otherwise;
    return title === null || title === '' ? (source.aggregate !== undefined && (channel === 'x' || channel === 'y') ? '' : undefined) : text(title);
  }

  /** Whether nothing but its title says what an axis measures: the other one has a measure too, or the chart is one of many. */
  private anonymous(channel: string): boolean {
    const measured = (one: string): boolean => this.measures(one) && this.encoding[one].aggregate === undefined;
    return (channel === 'x' || channel === 'y') && measured(channel) && (this.paged || measured(channel === 'x' ? 'y' : 'x'));
  }

  private scale(channel: string): ScaleConfig {
    const source = object(this.encoding[channel].scale);
    const type = /^(?:log|sqrt|pow|symlog)$/.exec(String(source.type))?.[0] as ScaleConfig['type'];
    const continuous = this.type(channel) === 'quantitative' || this.type(channel) === 'temporal';
    const domain = Array.isArray(source.domain) ? source.domain.map(literal).filter((end) => end !== undefined && end !== null) : [];
    const follows = either(source, 'domain.param', 'domain.selection');
    if (typeof follows === 'string' && channel === 'x') this.follows = follows;
    else if (source.domain !== undefined && domain.length === 0) this.drop(`${this.path}encoding.${channel}.scale.domain`);
    const ends = domain.length > 1 ? [domain[0], domain[domain.length - 1]] : undefined;
    const fromZero = this.mark === 'bar' || this.mark === 'area';
    const loose = domain.length === 0;
    return compact({
      type,
      base: type === 'log' && source.base !== 10 ? number(source.base) : undefined,
      exponent: type === 'pow' ? number(source.exponent) : undefined,
      constant: type === 'symlog' ? number(source.constant) : undefined,
      domain: (continuous ? ends : loose ? undefined : domain.map(String)) as ScaleConfig['domain'],
      zero: loose && typeof source.zero === 'boolean' && source.zero !== fromZero ? source.zero : undefined,
      nice: loose && source.nice === false ? false : undefined,
      clamp: source.clamp === true ? true : undefined,
      reverse: source.reverse === true || (continuous && this.encoding[channel].sort === 'descending') ? true : undefined,
    });
  }

  /** A column with a value in every row, which is what counting rows takes. */
  private filled(channel: string): string {
    const { rows } = this.table;
    const others = Object.keys(this.encoding).filter((other) => other !== channel && other !== 'tooltip' && other !== 'order' && this.has(other) && this.encoding[other].aggregate === undefined);
    const fields = [...others.map((other) => this.define(other).field), ...dataFields(rows)];
    return fields.find((field) => rows.every((row) => getField(row, field) != null)) ?? fields[0] ?? 'count';
  }

  /** The value axis, which counts rows when the view has none. */
  value(channel: string): FieldDef {
    return this.has(channel) ? this.define(channel) : { field: this.filled(channel), aggregate: 'count' };
  }

  /** The category axis, or a single category that takes the measure's name when the view has none. */
  private category(channel: string, value: FieldDef): FieldDef {
    if (this.has(channel)) return this.define(channel);
    const name = value.title || value.field;
    value.title = value.aggregate ? '' : undefined;
    return { field: this.table.derive('only', 'measure', 'only measure', (as) => [{ calculate: quote(name), as }]) };
  }

  axis(channel: string): AxisConfig | undefined {
    const source = this.encoding[channel];
    if (!source || source.axis === undefined) return undefined;
    if (source.axis === null) return { show: false };
    const { grid, labels, labelAngle, labelExpr, tickCount, values } = object(source.axis);
    if (labelExpr !== undefined) this.drop(`${this.path}encoding.${channel}.axis.labelExpr`);
    // -45, 315 and 45 are equally steep.
    const angle = Math.abs(((((number(labelAngle) ?? 0) + 90) % 180) + 180) % 180 - 90);
    const continuous = this.measures(channel) || (this.type(channel) === 'temporal' && this.mark !== 'bar');
    const ticks = Array.isArray(values) ? values.map(literal).filter((value): value is string | number => typeof value === 'string' || typeof value === 'number') : [];
    return compact({
      grid: grid === false && continuous ? false : undefined,
      labels: labels === false ? false : undefined,
      ticks: number(tickCount),
      tickValues: ticks.length > 0 ? ticks : undefined,
      labelAngle: channel === 'x' && angle > 0 ? Math.round(angle) : undefined,
    });
  }

  /** The legend of a group, or of a ramp, which shows the title of its channel unless told otherwise. */
  private legend(channel: string | undefined, ramp = false): ReturnType<typeof legend> {
    if (channel === undefined || !this.has(channel)) return undefined;
    const source = this.encoding[channel].legend;
    if (source === null) return false;
    return legend(undefined, String(read(source, 'orient')).split('-')[0], ramp || !this.measures(channel) ? this.title(channel) : undefined);
  }

  /** Colors listed for a group's values. They go to the values in sorted order, so that order is stated where the data has another. */
  private groupColors(channel: string, def: FieldDef): string[] | undefined {
    const { range } = object(this.encoding[channel].scale);
    const colors = Array.isArray(range) ? palette(range) : undefined;
    if (!colors || def.scale?.domain) return colors;
    const keys = (rows: typeof this.table.rows): string[] => uniqueValues(rows, def.field).map(toKey);
    const sorted = keys(sortRows(this.table.rows, { field: def.field }));
    if (keys(this.table.rows).join('\u0000') !== sorted.join('\u0000')) def.scale = { ...def.scale, domain: sorted };
    return colors;
  }

  /** How a numeric color channel shades the marks. */
  private shading(channel: string): { scheme?: string; midpoint?: number } {
    const { scheme, domainMid, domain } = object(this.encoding[channel].scale);
    const own = schemeName(isObject(scheme) ? scheme.name : scheme);
    const middle = Array.isArray(domain) && domain.length === 3 ? domain[1] : domainMid;
    return { scheme: own, midpoint: own && /red|spectral/.test(own) ? number(middle) : undefined };
  }

  /**
   * Put categories in the order the view asks for, which is by name unless it says
   * otherwise. Returns the direction, without changing anything, when that is by the
   * marks' own values and the chart `sorts` by those itself.
   */
  private arrange(channel: string, def: FieldDef, value: string, sorts = false): Direction | undefined {
    const { sort } = this.encoding[channel] ?? {};
    if (!this.has(channel) || sort === null || sort === false || def.scale?.domain) return undefined;
    const { rows } = this.table;
    if (Array.isArray(sort)) {
      const listed = sort.map(literal).map(String);
      const present = uniqueValues(rows, def.field).map(toKey).filter((key) => key !== '');
      const domain = [...listed, ...present.filter((key) => !listed.includes(key))];
      if (domain.join('\u0000') !== present.join('\u0000')) def.scale = { ...def.scale, domain };
      return undefined;
    }
    const by = object(sort);
    const [, minus, named] = /^(-?)(\w+)$/.exec(String(isObject(sort) ? by.encoding : sort)) ?? [];
    const order: Direction = sort === 'descending' || minus || by.order === 'descending' ? 'descending' : 'ascending';
    const other = named !== undefined && named !== channel && this.has(named) ? this.encoding[named] : by;
    const field = typeof other.field === 'string' ? fieldName(other.field) : undefined;
    const op = aggregateOp(other === by ? by.op : other.aggregate);
    if (field === undefined && op !== 'count') {
      this.reorder(def.field, def.field, order);
      return undefined;
    }
    const own = this.encoding[value] ?? {};
    const ownOp = aggregateOp(own.aggregate);
    if (sorts && (other === own || (field === (own.field === undefined ? undefined : fieldName(own.field)) && (op === ownOp || op === undefined || (op === 'sum' && !ownOp))))) return order;
    const groups = groupRows(rows, [def.field]);
    if (field !== undefined && (op === undefined || groups.every((group) => group.rows.length === 1))) this.reorder(def.field, field, order);
    else {
      const scored = groups.map((group) => ({ key: toKey(group.keys[0]), score: aggregateRaw(field === undefined ? group.rows : group.rows.map(accessor(field)), op ?? 'sum') }));
      def.scale = { ...def.scale, domain: sortRows(scored, { field: 'score', order }).map(({ key }) => key) };
    }
    return undefined;
  }

  /** Sort the rows by `field`, unless their categories come in that order anyway. */
  private reorder(category: string, field: string, order: Direction): void {
    const step = { sort: { field, ...(order === 'descending' ? { order } : {}) } };
    const { rows } = this.table;
    const keys = (sorted: typeof rows): string => uniqueValues(sorted, category).map(toKey).join('\u0000');
    if (keys(rows) !== keys(applyTransforms([step], rows))) this.table.add(step);
  }

  /** Whether the measure runs along x, as in horizontal bars. */
  get sideways(): boolean {
    const [x, y] = [this.measures('x'), this.measures('y')];
    if (x !== y) return x;
    const { orient } = this.options;
    if (orient === 'horizontal' || orient === 'vertical') return orient === 'horizontal';
    const aggregated = (channel: string): boolean => this.encoding[channel].aggregate !== undefined;
    return x ? aggregated('x') && !aggregated('y') : !this.has('x') && this.has('y');
  }

  /** The channels for position and value of a line: values go on y, whichever axis the view has them on. */
  private get upright(): [along: string, across: string] {
    return this.measures('x') && this.has('y') && !this.measures('y') ? ['y', 'x'] : ['x', 'y'];
  }

  /** The chart this mark draws, or undefined when there is none. */
  chart(): Json | undefined {
    const panels = this.facet();
    const drawn = this.draw();
    if (!drawn) return undefined;
    for (const [channel, source] of Object.entries(this.encoding)) {
      if (this.has(channel) && !this.used.has(channel)) this.drop(`${this.path}encoding.${channel}`);
      else for (const option of ['condition', 'impute']) if (source[option] !== undefined) this.drop(`${this.path}encoding.${channel}.${option}`);
    }
    return panels ? { ...drawn, facet: panels } : drawn;
  }

  private draw(): Json | undefined {
    if (this.has('longitude') && this.has('latitude')) return this.map();
    switch (this.mark) {
      case 'bar':
        return this.bars();
      case 'line':
        return this.lines();
      case 'area':
        return this.areas();
      case 'point':
        return this.points();
      case 'text':
        return this.words();
      case 'rect':
        return this.cells();
      case 'arc':
        return this.slices();
      case 'boxplot':
        return this.boxes();
      case 'errorbar':
      case 'errorband':
        return this.uncertainty();
      case 'rule':
        return this.has('x2') || this.has('y2') ? this.bars() : undefined;
      default:
        return undefined;
    }
  }

  private bars(): Json | undefined {
    const ranged = ['x', 'y'].find((channel) => this.has(channel) && this.has(`${channel}2`) && this.encoding[channel].bin === undefined);
    const sideways = ranged ? ranged === 'x' : this.sideways;
    const [along, across] = sideways ? ['y', 'x'] : ['x', 'y'];
    if (!this.has(along) && !this.has(across)) return undefined;
    // The end of a bin that came with the data; its start says enough.
    this.used.add(`${along}2`);
    if (ranged && this.type(ranged) === 'temporal') return this.schedule(along, across);

    const shade = ['color', 'fill'].find((channel) => this.measures(channel));
    const offset = this.has(`${along}Offset`) ? `${along}Offset` : undefined;
    const color = shade ? undefined : this.group;
    const group = offset ?? color;
    const { stack } = this.encoding[across] ?? {};
    const apart = stack === null || stack === false || offset !== undefined || ranged !== undefined;
    const splits = group !== undefined && !this.same(group, along);
    const counts = !this.has(across) || this.encoding[across].aggregate === 'count';
    if (counts && !sideways && this.isBinned(along) && !shade && !offset && stack !== 'normalize' && !this.facetChannel) {
      return this.distribution(along, across, group, splits && !apart);
    }
    // Groups side by side whose bars are stacked themselves take a panel for each category.
    const towers = offset !== undefined && color !== undefined && !this.same(color, offset);
    if (color && !towers) this.used.add(color);
    const value = this.value(across);
    const category = this.category(along, value);
    const position = towers ? this.define(offset) : category;
    const marked = group || shade ? undefined : this.exception();
    const series = marked?.def ?? (towers ? this.define(color) : group && this.define(group));
    if (stack === 'center') this.drop(`${this.path}encoding.${across}.stack`);
    const sort = this.arrange(along, category, across, !towers);
    const panels = towers ? uniqueValues(this.table.rows, category.field).length : 0;
    return {
      type: 'bar',
      encoding: { x: position, y: value, y2: ranged && this.define(`${ranged}2`), series, color: shade && this.define(shade) },
      orientation: sideways ? 'horizontal' : undefined,
      stack: towers || (splits && !apart) ? (stack === 'normalize' ? stack : true) : undefined,
      sort,
      facet: towers ? { field: category.field, sort: 'none', columns: panels > 0 && panels <= MAX_COLUMNS ? panels : undefined } : undefined,
      ...(shade ? this.shading(shade) : {}),
      palette: marked?.colors ?? (series ? this.groupColors(towers ? color : group!, series) : shade ? undefined : this.plain),
      cornerRadius: number(either(this.options, 'cornerRadius', 'cornerRadiusEnd', 'cornerRadiusTopLeft')),
      axes: { x: this.axis(along), y: this.axis(across) },
      legend: marked ? false : this.legend(shade ?? group),
    };
  }

  /** Marks that pass a test and so have another color: a column that tells them apart, with the colors of its values. */
  private exception(): { def: FieldDef; colors: string[] } | undefined {
    const { color } = this.encoding;
    const [condition] = objects(color?.condition);
    const test = typeof condition?.test === 'string' ? translateExpression(condition.test, new Map()) : undefined;
    const [then, otherwise] = [solidColor(condition?.value), this.ink ?? 'steelblue'];
    if (test === undefined || then === undefined || this.has('color')) return undefined;
    delete color.condition;
    const field = this.table.derive(test, 'highlight', 'set apart', (as) => [{ calculate: test, as }]);
    const [first] = uniqueValues(this.table.rows, field);
    return { def: { field }, colors: first === true ? [then, otherwise] : [otherwise, then] };
  }

  /** A palette of the one color all marks have. */
  private get plain(): string[] | undefined {
    return this.ink === undefined ? undefined : [this.ink];
  }

  /** Bars that count the rows of each bin: a histogram, which bins on its own. */
  private distribution(along: string, across: string | undefined, group: string | undefined, stacked: boolean): Json {
    const source = this.encoding[along];
    this.used.add(along);
    if (across) this.used.add(across);
    const series = group && this.define(group);
    return {
      type: 'histogram',
      encoding: { x: { field: fieldName(source.field), title: this.title(along, fieldName(source.field)), format: formatHint(read(source, 'axis.format')) }, series },
      bin: binOptions(source.bin),
      stack: stacked ? true : undefined,
      color: series ? undefined : this.ink,
      palette: series && this.groupColors(group!, series),
      axes: { x: this.axis(along), y: across && this.has(across) ? { title: this.title(across), ...this.axis(across) } : undefined },
      legend: this.legend(group),
    };
  }

  /** Bars between two dates, with a lane for each category. */
  private schedule(along: string, across: string): Json | undefined {
    const lane = [along, this.group, 'text'].find((channel) => channel !== undefined && this.has(channel));
    if (!lane) return undefined;
    const group = this.group && !this.same(this.group, lane) ? this.group : undefined;
    const task = this.define(lane);
    const color = group && this.define(group);
    this.used.add(this.group ?? '');
    const encoding = { task, start: this.define(across), end: this.define(`${across}2`), group: color };
    this.arrange(lane, task, across);
    return { type: 'gantt', encoding, palette: color && this.groupColors(group!, color), axes: { x: this.axis(across), y: this.axis(along) }, legend: this.legend(group) };
  }

  private lines(): Json | undefined {
    const [along, across] = this.upright;
    if (!this.has(along)) return undefined;
    // Points joined in the order of a third column wander back and forth, which a line along x can't.
    if (this.has('order') && this.measures('x') && this.measures('y') && !this.same('order', 'x')) return this.points();
    this.used.add('order');
    return this.series('line', along, across, { points: this.markers ? true : undefined });
  }

  private areas(): Json | undefined {
    const [along, across] = this.upright;
    if (!this.has(along)) return undefined;
    const end = this.has(`${across}2`) ? this.define(`${across}2`) : undefined;
    const { stack } = this.encoding[across] ?? {};
    if (stack === 'center') this.drop(`${this.path}encoding.${across}.stack`);
    const stacked = this.group !== undefined && stack !== null && stack !== false && !end;
    const chart = this.series('area', along, across, { stack: stacked ? (stack === 'normalize' ? stack : true) : undefined });
    return end ? { ...chart, encoding: { ...object(chart.encoding), y2: end } } : chart;
  }

  /** What lines and areas have in common. */
  private series(type: 'line' | 'area', along: string, across: string, own: Json): Json {
    // Without the finer split, a line would run back and forth between the groups it leaves together.
    const group = this.has('detail') && !this.same('detail', this.group!) ? 'detail' : this.group;
    const y = this.value(across);
    const x = this.define(along, true);
    const series = group && this.define(group);
    if (this.names(along)) this.arrange(along, x, across);
    return {
      type,
      encoding: { x, y, series },
      curve: this.curve,
      ...own,
      palette: series && group !== 'detail' ? this.groupColors(group!, series) : this.plain,
      axes: { x: this.axis(along), y: this.axis(across) },
      legend: group === 'detail' ? false : this.legend(group),
    };
  }

  private points(): Json | undefined {
    const [x, y] = [this.has('x'), this.has('y')];
    if (!x && !y) return undefined;
    // One measure on its own shows how it is spread.
    if (!(x && y)) return this.measures(x ? 'x' : 'y') ? this.distribution(x ? 'x' : 'y', undefined, undefined, false) : this.bars();
    if (this.names('x') && this.names('y')) return this.cells();
    const swapped = !this.measures('y') && !this.isBinned('y') && (this.measures('x') || this.isBinned('x'));
    const [along, across] = swapped ? ['y', 'x'] : ['x', 'y'];
    const dots = swapped && this.names('y') && !this.ranged ? this.dots() : undefined;
    if (dots) return dots;
    const color = this.has('color') ? 'color' : this.group;
    // Which row a point is needs no channel, as every row is a point.
    this.used.add('detail');
    const shade = color !== undefined && this.measures(color) ? color : undefined;
    const marked = color ? undefined : this.exception();
    const encoding = {
      x: this.define(along, true),
      y: this.value(across),
      size: this.measures('size') ? this.define('size') : undefined,
      color: marked?.def ?? (color && color !== 'detail' ? this.define(color, true) : undefined),
      label: this.has('text') ? this.define('text') : undefined,
    };
    if (this.names(along)) this.arrange(along, encoding.x, across);
    return {
      type: 'scatter',
      encoding,
      ...(shade ? this.shading(shade) : {}),
      palette: marked?.colors ?? (encoding.color ? (shade ? undefined : this.groupColors(color!, encoding.color)) : this.plain),
      axes: { x: this.axis(along), y: this.axis(across) },
      legend: marked ? false : this.legend(color),
    };
  }

  /** Dots along x for named rows: joined up where groups share a row, and bars where each has a single one. */
  private dots(): Json | undefined {
    const { group } = this;
    if (group && this.measures(group)) return undefined;
    const split = group !== undefined && !this.same(group, 'y') ? group : undefined;
    const rowsOf = (channels: readonly string[]): number => groupRows(this.table.rows, channels.map((channel) => this.define(channel, channel === 'y').field)).length;
    const total = this.encoding.x.aggregate === undefined ? this.table.rows.length : split ? rowsOf(['y', split]) : rowsOf(['y']);
    if (total === rowsOf(['y'])) return this.bars();
    if (!split || total !== rowsOf(['y', split])) return undefined;
    const encoding = { category: this.define('y'), value: this.define('x'), group: this.define(split) };
    const sort = this.arrange('y', encoding.category, 'x', true);
    return { type: 'dumbbell', encoding, sort, palette: this.groupColors(split, encoding.group), axes: { x: this.axis('x'), y: this.axis('y') }, legend: this.legend(split) };
  }

  /** Text alone: names beside points, or the numbers of a cross table. */
  private words(): Json | undefined {
    if (!this.has('text') || !this.has('x') || !this.has('y')) return undefined;
    if (!this.names('x') || !this.names('y')) return this.points();
    const [column, row, value] = [this.define('x'), this.define('y'), this.define('text')];
    return { type: 'matrix', rows: [row.field], columns: [column.field], values: [compact({ field: value.field, op: value.aggregate ?? 'sum', format: value.format })] };
  }

  /** A grid of cells shaded by a measure; a calendar when it is weekdays by weeks. */
  private cells(): Json | undefined {
    if (!this.has('x') || !this.has('y') || this.has('x2') || this.has('y2')) return undefined;
    const shade = ['color', 'fill', 'size'].find((channel) => this.has(channel));
    if (shade && !this.measures(shade)) return undefined;
    const { x, y } = this.encoding;
    if (shade && x.field === y.field && /week$/.test(String(x.timeUnit)) && /^(?:utc)?day$/.test(String(y.timeUnit))) {
      this.used.add('x').add('y');
      return { type: 'calendarHeatmap', encoding: { date: { field: fieldName(x.field), type: 'temporal' }, color: this.define(shade) }, scheme: this.shading(shade).scheme, legend: this.legend(shade, true) };
    }
    const encoding = { x: this.define('x'), y: this.define('y'), color: shade ? this.define(shade) : { field: this.filled('color'), aggregate: 'count' as const } };
    // Amounts and dates climb from the bottom there, but run down from the top here.
    if (!this.names('y') && !encoding.y.scale?.domain) encoding.y.scale = compact({ ...encoding.y.scale, reverse: encoding.y.scale?.reverse ? undefined : true });
    for (const channel of ['x', 'y'] as const) if (this.names(channel)) this.arrange(channel, encoding[channel], shade ?? 'color');
    return {
      type: 'heatmap',
      encoding,
      ...(shade ? this.shading(shade) : {}),
      labels: this.has('text') ? valueLabels(this.define('text').format) : undefined,
      axes: { x: this.axis('x'), y: this.axis('y') },
      legend: this.legend(shade, true),
    };
  }

  private slices(): Json | undefined {
    const color = this.group ?? ['text', 'theta', 'x', 'y'].find((channel) => this.names(channel));
    if (!color) return undefined;
    const measure = ['theta', 'radius'].find((channel) => this.measures(channel));
    const value = measure ? this.define(measure) : this.value('theta');
    const slice = this.define(color);
    const colors = this.groupColors(color, slice);
    if (measure === 'radius') {
      if (this.has('theta') && this.same('theta', color)) this.used.add('theta');
      return { type: 'radialBar', layout: 'polar', encoding: { category: slice, value }, palette: colors };
    }
    const [inner = 0, outer] = [number(this.options.innerRadius), number(this.options.outerRadius)];
    const byValue = this.has('order') && this.same('order', 'theta');
    if (byValue) this.used.add('order');
    if (Array.isArray(this.encoding[color].sort)) this.arrange(color, slice, 'theta');
    return {
      type: 'pie',
      encoding: { theta: value, color: slice },
      donut: inner > 0 ? (outer && outer > inner ? Math.round((inner / outer) * 100) / 100 : true) : undefined,
      sort: byValue ? (this.encoding.order.sort === 'descending' ? 'descending' : 'ascending') : undefined,
      palette: colors,
      legend: this.legend(color),
    };
  }

  private boxes(): Json | undefined {
    const [along, across] = this.sideways ? ['y', 'x'] : ['x', 'y'];
    if (!this.measures(across)) return undefined;
    const y = this.define(across);
    const x = this.category(along, y);
    const group = this.group && !this.same(this.group, along) ? this.group : undefined;
    this.used.add(this.group ?? '');
    const series = group && this.define(group);
    this.arrange(along, x, across);
    return {
      type: 'box',
      encoding: { x, y, series },
      whisker: this.options.extent === 'min-max' ? 'minMax' : undefined,
      outliers: this.options.outliers === false ? false : undefined,
      palette: series ? this.groupColors(group!, series) : this.plain,
      axes: { x: this.axis(along), y: this.axis(across) },
      legend: this.legend(group),
    };
  }

  private map(): Json {
    const color = this.has('color') ? this.define('color', true) : undefined;
    return {
      type: 'bubbleMap',
      encoding: {
        longitude: this.define('longitude'),
        latitude: this.define('latitude'),
        size: this.measures('size') ? this.define('size') : undefined,
        color,
        label: this.has('text') ? this.define('text') : undefined,
      },
      scheme: color && this.measures('color') ? this.shading('color').scheme : undefined,
      palette: color ? undefined : this.plain,
      labels: this.mark === 'text' ? true : undefined,
      legend: this.legend('color'),
    };
  }

  /** The channel whose values an error bar, a band or a ranged rule spans. */
  get spanned(): string | undefined {
    return ['y', 'x'].find((channel) => this.has(channel) && (this.has(`${channel}2`) || this.has(`${channel}Error`) || (this.mark.startsWith('error') && this.measures(channel))));
  }

  /** Both ends of what an error bar or a band covers: columns, or aggregates of the raw rows. */
  interval(): Interval | undefined {
    const across = this.spanned;
    if (!across) return undefined;
    if (this.has(`${across}2`)) return { low: this.define(across), high: this.define(`${across}2`) };
    const field = fieldName(this.encoding[across].field);
    this.used.add(across);
    const ends = (low: string, high: string): Interval => ({
      low: { field: this.table.derive(`low ${low}`, 'lower', `${field} lower`, (as) => [{ calculate: low, as }]) },
      high: { field: this.table.derive(`high ${high}`, 'upper', `${field} upper`, (as) => [{ calculate: high, as }]) },
      center: { field },
    });
    const center = columnCode(field);
    if (this.has(`${across}Error`)) {
      const below = columnCode(this.define(`${across}Error`).field);
      // The second of two errors is given as a negative number.
      const above = this.has(`${across}Error2`) ? `abs(${columnCode(this.define(`${across}Error2`).field)})` : below;
      return ends(`${center} - ${below}`, `${center} + ${above}`);
    }
    const extent = String(this.options.extent ?? 'stderr');
    if (extent === 'iqr') return { low: { field, aggregate: 'p25' }, high: { field, aggregate: 'p75' }, center: { field, aggregate: 'median' } };
    const groupby = [across === 'y' ? 'x' : 'y', this.group].flatMap((channel) => (channel !== undefined && this.has(channel) ? [this.define(channel).field] : []));
    this.table.add({ aggregate: [{ op: 'mean', field, as: field }, { op: 'stdev', field, as: 'deviation' }, { op: 'count', field, as: 'n' }], groupby });
    // 95% of a normal distribution lies within 1.96 standard errors of its mean.
    const spread = extent === 'stdev' ? 'datum.deviation' : `${extent === 'ci' ? '1.96 * ' : ''}datum.deviation / sqrt(datum.n)`;
    return ends(`${center} - ${spread}`, `${center} + ${spread}`);
  }

  /** Error bars or a band drawn without the marks they are around. */
  private uncertainty(): Json | undefined {
    const across = this.spanned;
    const along = across === 'y' ? 'x' : 'y';
    if (!across || !this.has(along)) return undefined;
    const { group } = this;
    const x = this.define(along, true);
    const series = group && this.define(group);
    const { low, high, center } = this.interval()!;
    const middle = `(${columnCode(low.field)} + ${columnCode(high.field)}) / 2`;
    const y = center ?? { field: this.table.derive('middle', 'middle', 'middle of range', (as) => [{ calculate: middle, as }]) };
    const band = this.mark === 'errorband';
    return {
      type: band ? 'line' : 'scatter',
      encoding: { x, y: { title: this.title(across), ...y }, yMin: low, yMax: high, [band ? 'series' : 'color']: series },
      axes: { x: this.axis(along), y: this.axis(across) },
      legend: this.legend(group),
    };
  }

  private get facetChannel(): string | undefined {
    return ['facet', 'column', 'row'].find((channel) => this.has(channel));
  }

  /** The panels of a trellis. Rows and columns together become one field, read across and then down. */
  facet(): Json | undefined {
    const channel = this.facetChannel;
    if (!channel) return undefined;
    const def = this.define(channel);
    const source = this.encoding[channel];
    const across = uniqueValues(this.table.rows, def.field).length;
    if (channel === 'column' && this.has('row')) {
      const row = columnCode(this.define('row').field);
      const field = this.table.derive('panel', 'panel', 'row and column', (as) => [{ calculate: `${row} + ' · ' + ${columnCode(def.field)}`, as }]);
      return { field, columns: across || undefined };
    }
    return {
      field: def.field,
      format: def.format,
      columns: channel === 'row' ? 1 : channel === 'facet' ? number(source.columns) : across > 0 && across <= MAX_COLUMNS ? across : undefined,
      sort: source.sort === null ? 'none' : source.sort === 'descending' ? 'descending' : undefined,
    };
  }
}
