/**
 * A whole page from a table: filters for its categories and dates, a figure for each
 * measure, the main one over time and by category, how two measures relate, and the
 * rows themselves. Views of a page filter each other, so the reader can go on from there.
 */

import type { ChartSpec } from '../spec/types';
import type { DashboardSpec, DashboardView } from '../spec/dashboard';
import type { AggOp } from '../pivot';
import type { TimeUnit, Transform } from '../spec/transform/types';
import type { ThemeInput } from '../theme';
import type { Datum } from '../types';
import type { DataFinding, DetailedColumnProfile } from '../util/profile';
import { createRecommendContext, distinctDates, fieldTitle, type RecommendContext } from './recommend';
import { FRACTION_NAME, readTable, sharesAxis, unfoldTable, type ReadTable } from './tableShape';

export interface RecommendDashboardOptions {
  /** Page title. Defaults to what the rows are about ("Sales overview"). */
  title?: string;
  /** Color theme of the page. */
  theme?: ThemeInput;
  /** Leave out the table of rows at the end. */
  table?: boolean;
}

export interface RecommendedDashboard {
  spec: DashboardSpec;
  /** What the page assumes about the data, to confirm before relying on it. */
  findings: DataFinding[];
}

/** Quantities that are averaged: adding up prices or ratings says nothing. */
const AVERAGED_NAME =
  /(?:^|[^a-z])(?:avg|average|mean|median|price|score|rating|age|temperature|temp|index|latency|duration|speed|salary|level|rank|satisfaction)(?:$|[^a-z])/i;

/** Results a page is about when it has them, and quantities that come after everything else. */
const RESULT_NAME = /(?:^|[^a-z])(?:revenue|sales|turnover|bookings|gmv|arr|mrr|amount)(?:$|[^a-z])/i;
const QUANTITY_NAME = /(?:^|[^a-z])(?:quantity|qty|units|items|pieces|count)(?:$|[^a-z])/i;
/** A column that numbers the rows, and in its name what they are: `order_id`, `Invoice No`. */
const KEY_NAME = /^(.*[a-z].*?)[\s_.-]+(?:id|no|nr|number|key|code|ref)$/i;

const MAX_FIGURES = 4;
const MAX_FILTERS = 3;
/** A row of the page holds three narrow views, or a wide and a narrow one. */
const COLUMNS = 12;
const THIRDS = 3;
const CHART_HEIGHT = 4;
/** Values a menu lists without becoming a search. */
const MAX_OPTIONS = 40;
/** Categories a bar chart names; the rest are rolled into one. */
const MAX_BARS = 10;
const MAX_SERIES = 5;
const MAX_POINTS = 60;
const MAX_TABLE_COLUMNS = 8;
/** With fewer values than this, points of a scatter plot line up in stripes. */
const MIN_SPREAD = 12;

interface Measure {
  field: string;
  label: string;
  op: Extract<AggOp, 'sum' | 'mean'>;
  /** Whether its values can be stacked and shared out. */
  additive: boolean;
  /** Number of different values. */
  distinct: number;
  /** How its text was written. */
  exact?: string;
  /** The same for sums and averages, without cents where they are noise. */
  format?: string;
}

interface Time {
  field: string;
  /** Step that rounds dates to a period, when there are too many to plot. */
  bucket?: Transform;
  type: 'temporal' | 'ordinal' | 'quantitative';
}

const spaced = (name: string): string => name.replace(/([a-z])([A-Z])/g, '$1 $2');

function measureOf({ field, quantitative, cardinality }: DetailedColumnProfile, formats: ReadTable['formats']): Measure {
  const name = spaced(field);
  const fraction = FRACTION_NAME.test(name);
  const averaged = fraction || AVERAGED_NAME.test(name);
  const range = quantitative.range ?? [0, 0];
  const exact = formats[field] ?? (fraction && range[0] >= -1 && range[1] <= 1 ? '.1%' : undefined);
  const format = Math.max(-range[0], range[1]) >= 100 ? exact?.replace(/\.\d+f/, '.0f') : exact;
  return { field, label: fieldTitle(field), op: averaged ? 'mean' : 'sum', additive: !averaged && range[0] >= 0, distinct: cardinality, ...(exact ? { exact, format } : {}) };
}

/** Measures in the order a reader cares about them. */
function byImportance(a: Measure, b: Measure): number {
  const rank = ({ field }: Measure): number => (RESULT_NAME.test(spaced(field)) ? 0 : QUANTITY_NAME.test(spaced(field)) ? 2 : 1);
  return rank(a) - rank(b);
}

/** What the rows are, by the column that numbers them: `Orders`. */
function rowsName(columns: readonly DetailedColumnProfile[], count: number): string | undefined {
  const key = columns.find(({ field, cardinality }) => cardinality === count && KEY_NAME.test(spaced(field)));
  const name = key && fieldTitle(KEY_NAME.exec(spaced(key.field))![1]);
  return name && (/[^aeiou]y$/i.test(name) ? `${name.slice(0, -1)}ies` : /(?:s|x|z|ch|sh)$/i.test(name) ? `${name}es` : `${name}s`);
}

/** How many days each unit lasts, and the longest span it still draws in a readable number of points. */
const UNITS: readonly (readonly [unit: TimeUnit, days: number, longest: number])[] = [
  ['hour', 1 / 24, 3], ['day', 1, 62], ['week', 7, 210], ['month', 30.4, 366 * 5], ['quarter', 91.3, 366 * 15], ['year', 365.25, Infinity],
];
/** A period says something about events that happen at odd times once it holds a few of them. */
const EVENTS_PER_PERIOD = 2;
const MIN_PERIODS = 4;

/** A title within a sentence. Acronyms stay as they are. */
const inSentence = (title: string): string => title.replace(/\b[A-Z][a-z]+\b/g, (word) => word.toLowerCase());

/** A chart and how many thirds of a row it can take; the one with the most `pull` gets what is left over. */
interface Slot {
  view: DashboardView;
  min: number;
  max: number;
  pull: number;
}

/** The thirds each view takes so that every row is full, in as few rows as possible; null when they cannot fill them. */
function fillRows(slots: readonly Slot[]): number[] | null {
  if (slots.length === 0) return [];
  for (let count = Math.min(THIRDS, slots.length); count > 0; count--) {
    const row = slots.slice(0, count);
    const thirds = row.map(({ min }) => min);
    let left = THIRDS - thirds.reduce((sum, third) => sum + third, 0);
    for (const slot of [...row].sort((a, b) => b.pull - a.pull)) {
      const extra = Math.max(0, Math.min(left, slot.max - slot.min));
      thirds[row.indexOf(slot)] += extra;
      left -= extra;
    }
    const rest = left === 0 ? fillRows(slots.slice(count)) : null;
    if (rest) return [...thirds, ...rest];
  }
  return null;
}

/** Whether dates follow each other in even steps, give or take a weekend or the length of a month. */
function evenlySpaced(dates: readonly Date[]): boolean {
  const gaps = dates.slice(1).map((date, i) => date.getTime() - dates[i].getTime()).sort((a, b) => a - b);
  const usual = gaps[gaps.length >> 1];
  return gaps.filter((gap) => Math.abs(gap - usual) <= usual / 4).length >= gaps.length * 0.75;
}

/** The time axis. `added` says that rows add up, so that a day without any is a gap in a chart of days. */
function timeOf(column: DetailedColumnProfile | undefined, rows: Datum[], added: boolean): Time | undefined {
  if (!column) return undefined;
  const { field, type } = column;
  if (type !== 'temporal') return { field, type: type === 'quantitative' ? 'quantitative' : 'ordinal' };
  const dates = distinctDates(rows, field);
  const few = dates.length <= MAX_POINTS;
  if (few && (!added || evenlySpaced(dates))) return { field, type };
  const span = (dates[dates.length - 1].getTime() - dates[0].getTime()) / 86_400_000;
  const units = UNITS.filter(([, , longest]) => span <= longest);
  const [unit] = units.find(([, days]) => span / days >= MIN_PERIODS && rows.length * days >= span * EVENTS_PER_PERIOD) ?? (few ? [] : units[0]);
  return unit ? { field: unit, type, bucket: { timeUnit: unit, field, as: unit } } : { field, type };
}

interface PageData {
  rows: Datum[];
  measures: readonly Measure[];
  time: Time | undefined;
  /** Columns to group by, the most telling number of values first. */
  categories: readonly DetailedColumnProfile[];
  /** The column that is filled in most, whose values are counted to count rows. */
  filled: string;
  /** Whether each row is something to count, rather than a period or a cell of a wide table. */
  countable: boolean;
  /** What the rows are, for titles. */
  name: string;
}

class Page {
  readonly views: DashboardView[] = [];
  private readonly charts: Slot[] = [];
  private readonly rows: Datum[];
  private readonly measures: readonly Measure[];
  private readonly time: Time | undefined;
  private readonly categories: readonly DetailedColumnProfile[];

  constructor(private readonly page: PageData) {
    ({ rows: this.rows, measures: this.measures, time: this.time, categories: this.categories } = page);
  }

  /** The main measure, or the number of rows when nothing is measured. */
  private get main(): Measure {
    return this.measures[0] ?? { field: this.page.filled, label: this.page.name, op: 'sum', additive: true, distinct: 1 };
  }

  private value({ field, op, format, label }: Measure): { field: string; aggregate: AggOp; format?: string; title: string } {
    return { field, aggregate: this.measures.length ? op : 'count', ...(format ? { format } : {}), title: label };
  }

  private chart(id: string, title: string | undefined, [min, max, pull]: readonly [min: number, max: number, pull: number], spec: object): void {
    this.charts.push({ view: { id, ...(title ? { title } : {}), h: CHART_HEIGHT, spec: spec as ChartSpec }, min, max, pull });
  }

  /** Put the charts on the page, each row filled from side to side. */
  arrange(): void {
    const thirds = fillRows(this.charts);
    this.charts.forEach(({ view }, i) => this.views.push({ ...view, w: ((thirds?.[i] ?? THIRDS) * COLUMNS) / THIRDS }));
  }

  filters(date: string | undefined): void {
    for (const { field, cardinality } of this.categories.filter((column) => column.cardinality <= MAX_OPTIONS).slice(0, MAX_FILTERS)) {
      if (cardinality > 1) this.views.push({ id: `filter-${field}`, spec: { type: 'dropdown', field, label: fieldTitle(field), multiple: true } });
    }
    if (date) this.views.push({ id: `filter-${date}`, spec: { type: 'dateRange', field: date, label: fieldTitle(date) } });
  }

  figures(): void {
    const { time, page: { filled, countable, name } } = this;
    // The sparkline follows the periods, not the rows.
    const perPeriod = (op: AggOp, field: string, as: string): object =>
      (time ? { transform: [{ aggregate: [{ op, field, as }], groupby: [time.field] }], sparkline: true } : {});
    const figures: { id: string; spec: object }[] = this.measures.slice(0, MAX_FIGURES).map(({ field, op, format, label }) => ({
      id: `total-${field}`,
      spec: {
        type: 'kpi',
        label: /^(?:total|sum|number|average|avg|mean|count)\b/i.test(label) ? label : `${op === 'mean' ? 'Average' : 'Total'} ${inSentence(label)}`,
        value: { field, aggregate: op }, ...(format ? { format } : {}), ...perPeriod(op, field, field),
      },
    }));
    if (figures.length < MAX_FIGURES && (countable || !figures.length)) {
      const value = time ? { field: 'rows', aggregate: 'sum' } : { field: filled, aggregate: 'count' };
      figures.push({ id: 'row-count', spec: { type: 'kpi', label: name, value, ...perPeriod('count', filled, 'rows') } });
    }
    const alone = figures.length === 1;
    for (const { id, spec } of figures) {
      this.views.push({ id, w: COLUMNS / figures.length, h: alone ? 1 : 2, spec: { ...spec, ...(alone ? { sparkline: false } : {}), labelPosition: 'above' } as ChartSpec });
    }
  }

  trend(together: readonly string[]): void {
    if (!this.time) return;
    const { field, type } = this.time;
    const x = { field, type, title: '' };
    const { main } = this;
    if (together.length > 1) {
      const [first, ...others] = together.map(fieldTitle);
      const names = [first, ...others.map(inSentence)];
      this.chart('trend', `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} over time`, [2, 3, 3], {
        type: 'line', transform: [{ fold: [...together], as: ['measure', 'value'] }],
        encoding: { x, y: { field: 'value', aggregate: main.op, title: '', ...(main.format ? { format: main.format } : {}) }, series: { field: 'measure' } },
      });
      return;
    }
    const split = this.categories.find(({ cardinality }) => cardinality > 1 && cardinality <= MAX_SERIES);
    this.chart('trend', `${main.label} over time`, [2, 3, 3], {
      type: split && main.additive ? 'area' : 'line', ...(split && main.additive ? { stack: true } : {}),
      encoding: { x, y: { ...this.value(main), title: '' }, ...(split ? { series: { field: split.field } } : {}) },
    });
  }

  /** The main measure by each of the first categories: ranked bars, then shares where there are few enough. */
  breakdowns(): void {
    const { main } = this;
    this.categories.filter(({ cardinality }) => cardinality > 1).slice(0, this.time ? 2 : 3).forEach(({ field, cardinality }, i) => {
      const title = `${main.label} by ${inSentence(fieldTitle(field))}`;
      const width = [1, 2, i ? 0 : 1] as const;
      if (i > 0 && cardinality <= 6 && main.additive) {
        this.chart(`by-${field}`, title, width, { type: 'pie', donut: true, legend: false, labels: { content: 'category-percent' }, encoding: { theta: this.value(main), color: { field } } });
        return;
      }
      const crowded = cardinality > MAX_BARS && this.measures.length > 0;
      this.chart(`by-${field}`, title, width, {
        type: 'bar', orientation: 'horizontal', sort: 'descending',
        ...(crowded ? { transform: [{ top: MAX_BARS - 1, field, by: main.field, op: main.op, ...(main.additive ? {} : { other: false }) }] } : {}),
        encoding: { x: { field, title: '' }, y: { ...this.value(main), title: '' } },
      });
    });
  }

  /** How the two leading measures go together, or two categories when there are not that many. */
  relation(): void {
    const { main } = this;
    const [first, second] = this.measures.filter(({ distinct }) => distinct >= Math.min(MIN_SPREAD, this.rows.length / 2));
    const [row, column] = this.categories.filter(({ cardinality }) => cardinality > 1 && cardinality <= 15);
    if (first && second && this.rows.length >= 12) {
      const color = this.categories.find(({ cardinality }) => cardinality > 1 && cardinality <= MAX_SERIES + 1);
      const axis = ({ field, label, format }: Measure): object => ({ field, title: label, ...(format ? { format } : {}) });
      this.chart('relation', `${first.label} and ${inSentence(second.label)}`, [1, 2, 2], {
        type: 'scatter', encoding: { x: axis(first), y: axis(second), ...(color ? { color: { field: color.field } } : {}) },
      });
    } else if (row && column) {
      this.chart('relation', `${main.label} by ${inSentence(fieldTitle(row.field))} and ${inSentence(fieldTitle(column.field))}`, [1, 2, 2], {
        type: 'heatmap', labels: true, encoding: { x: { field: column.field, title: '' }, y: { field: row.field, title: '' }, color: this.value(main) },
      });
    }
  }

  detail(columns: readonly string[]): void {
    const spec: object = {
      type: 'table',
      columns: columns.slice(0, MAX_TABLE_COLUMNS).map((field) => {
        const format = this.measures.find((measure) => measure.field === field)?.exact;
        return { field, title: fieldTitle(field), ...(format ? { format } : {}) };
      }),
      ...(this.measures[0] ? { sort: { field: this.measures[0].field, order: 'desc' } } : {}),
    };
    this.views.push({ id: 'rows', title: this.page.name, w: COLUMNS, h: CHART_HEIGHT, spec: spec as ChartSpec });
  }
}

/** Categories that split the page into a few comparable parts come before long lists. */
function byUsefulness(a: DetailedColumnProfile, b: DetailedColumnProfile): number {
  const rank = ({ cardinality }: DetailedColumnProfile): number => (cardinality < 2 ? 3 : cardinality <= 12 ? 0 : cardinality <= MAX_OPTIONS ? 1 : 2);
  return rank(a) - rank(b);
}

/** What the page is about: the things it has a row for, else its main measure. */
function titleOf([main]: readonly Measure[], subject: string | undefined): string {
  const topic = subject ?? main?.label;
  return topic ? `${topic} overview` : 'Overview';
}

function assumptions(measures: readonly Measure[]): DataFinding[] {
  const listed = (op: Measure['op']): string[] => measures.filter((measure) => measure.op === op).map(({ label }) => label);
  const [added, averaged] = [listed('sum'), listed('mean')];
  if (!measures.length) return [];
  const parts = [added.length ? `adds up ${added.join(', ')}` : '', averaged.length ? `averages ${averaged.join(', ')}` : ''].filter(Boolean);
  return [{
    code: 'aggregation-choice', severity: 'warning', fields: measures.map(({ field }) => field), requiresDecision: true,
    message: `The page ${parts.join(' and ')}. Confirm that this is meaningful, or change "aggregate" in the views that show them.`,
  }];
}

/**
 * Compose an interactive dashboard from rows alone. Null when there is nothing in them
 * to group or measure. The rows go into the spec as they are; text that holds numbers
 * or dates, and columns that are periods, are read by its `transform`.
 */
export function recommendDashboard(data: readonly Datum[], options: RecommendDashboardOptions = {}): RecommendedDashboard | null {
  const source = (Array.isArray(data) ? data : []) as Datum[];
  if (source.length === 0) return null;
  const table = readTable(source, createRecommendContext(source, {}).profiles);
  let formats = table.formats;
  const steps: Transform[] = table.step ? [table.step] : [];
  let ctx: RecommendContext = createRecommendContext(table.rows, {}, { formats });
  const others = new Map([...ctx.nominal, ...ctx.ordered].map((column) => [column.field, column]));
  const unfolded = unfoldTable(ctx.data, ctx.quantitative, [...others.values()], formats);
  if (unfolded?.periods) {
    steps.push(unfolded.step);
    formats = unfolded.format ? { [unfolded.step.as![1]]: unfolded.format } : {};
    ctx = createRecommendContext(unfolded.rows, {}, { period: unfolded.key, formats });
  }

  const measures = ctx.quantitative.map((column) => measureOf(column, formats)).sort(byImportance);
  const time = timeOf(ctx.ordered[0], ctx.data, measures[0]?.op !== 'mean');
  if (time?.bucket) steps.push(time.bucket);
  const named = ctx.nominal.filter(({ field, valid }) => valid > 0 && field !== ctx.ordered[0]?.field);
  // A column that tells nearly every row apart names the rows; there is nothing to group by it.
  const categories = named.filter(({ cardinality }) => cardinality <= 12 || cardinality * 2 <= ctx.data.length).sort(byUsefulness);
  if (measures.length === 0 && categories.length === 0) return null;

  const { columns } = ctx.profile;
  const name = unfolded?.periods ? undefined : rowsName(columns, ctx.data.length);
  const page = new Page({
    rows: ctx.data, measures, time, categories, name: name ?? 'Rows',
    filled: columns.reduce((best, column) => (column.missing < best.missing ? column : best)).field,
    // Rows that each have a period of their own are points in time.
    countable: !unfolded?.periods && !(ctx.ordered[0] && ctx.ordered[0].cardinality === ctx.data.length),
  });
  const dated = ctx.ordered[0]?.type === 'temporal' && ctx.ordered[0].cardinality > 2 ? ctx.ordered[0].field : undefined;
  const together = !unfolded?.periods && categories.length === 0 && measures.length > 1
    ? sharesAxis(ctx.quantitative, formats).map(({ field }) => field).slice(0, MAX_SERIES) : [];
  page.filters(dated);
  page.figures();
  page.trend(together);
  page.breakdowns();
  page.relation();
  page.arrange();
  if (options.table !== false) {
    const listed = [...named].sort((a, b) => b.cardinality - a.cardinality);
    page.detail([...(ctx.ordered[0] ? [ctx.ordered[0].field] : []), ...listed.map(({ field }) => field), ...measures.map(({ field }) => field)]);
  }

  return {
    spec: {
      type: 'dashboard', title: options.title ?? titleOf(measures, unfolded?.periods && categories[0] ? fieldTitle(categories[0].field) : name), data: source,
      ...(options.theme ? { theme: options.theme } : {}), ...(steps.length ? { transform: steps } : {}),
      filterBar: true, views: page.views,
    },
    findings: assumptions(measures),
  };
}
