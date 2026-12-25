/** Vega-Lite specs: single views, layers of marks over one another, and pages of views next to each other. */

import type { Datum } from '../../types';
import { uniqueValues } from '../../util/data';
import { chartTypesWhere } from '../chartDefinitions';
import { applyTransforms, type Transform } from '../transform';
import type { ChartType } from '../types';
import { speaksVega } from './detect';
import { DEFAULT_ROWS, page, PAGE_COLUMNS, pageSize, ROW_HEIGHT, shares, type Tile } from './page';
import { columnName, compact, dimensions, isObject, list, number, object, objects, plainValue, read, text, titled, type Drop, type Json } from './shared';
import { Table, transformRows, type Source } from './vegaData';
import { drawLayers } from './vegaLayers';
import { Unit } from './vegaUnit';

/** What a view inherits from those around it. */
interface Scope {
  table: Table;
  encoding: Json;
  /** Where the view is in the original, ready to be continued: `hconcat[0].`. */
  path: string;
  /** Whether it shares a page with others. */
  paged?: boolean;
}

interface Selection {
  name: string;
  type: 'point' | 'interval';
  /** Whether it follows the pointer, as tooltips and crosshairs do by themselves here. */
  hovers: boolean;
  bind: unknown;
  fields?: string[];
  path: string;
}

/** Views side by side before a row wraps. */
const MAX_ABREAST = 4;
/** A repeat over many columns asks for more views than anyone could look at. */
const MAX_VIEWS = 36;
/** Grid rows of a panel. */
const PANEL_ROWS = 3;

const FACETABLE = chartTypesWhere(({ facetable }) => facetable);
const ZOOMABLE: readonly unknown[] = ['line', 'area', 'scatter'];
const LAYOUTS = ['hconcat', 'vconcat', 'concat'] as const;

/** Properties of a view that are read here or mean nothing here. Anything else in a spec that mixes the two is Graphein's own. */
const VIEW_PROPERTY = /^(?:\$schema|type|data|datasets|mark|layer|facet|spec|repeat|[hv]?concat|columns|encoding|width|height|title|description|background|config|autosize|padding|params|selection|transform|view|name|usermeta|resolve|projection|bounds|center|spacing|align)$/;
const ownOptions = (view: Json): Json => Object.fromEntries(Object.entries(view).filter(([key]) => !VIEW_PROPERTY.test(key)));
/** Graphein's chart types on specs that mix the two, as marks. */
const MARK_OF_TYPE: Record<string, string> = { bar: 'bar', line: 'line', area: 'area', scatter: 'point', pie: 'arc', heatmap: 'rect', box: 'boxplot' };

/** `value` with every `{ repeat: 'column' }` replaced by the column it stands for. */
function substitute(value: unknown, fields: Record<string, string>): unknown {
  if (Array.isArray(value)) return value.map((one) => substitute(one, fields));
  if (!isObject(value)) return value;
  if (typeof value.repeat === 'string' && fields[value.repeat] !== undefined) return fields[value.repeat];
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, key === 'data' ? one : substitute(one, fields)]));
}

/** Whether a view holds others next to each other. */
const isPage = (view: Json): boolean =>
  LAYOUTS.some((layout) => Array.isArray(view[layout])) || Array.isArray(view.repeat) || read(view, 'repeat.row') !== undefined || read(view, 'repeat.column') !== undefined;

/** A spec's text without its rows, to look for what it refers to. */
const outline = (spec: unknown): string => JSON.stringify(spec, (key, value: unknown) => (key === 'data' || key === 'datasets' ? undefined : value)) ?? '';

const mentions = (spec: string, name: string): boolean => spec.includes(`"param":${JSON.stringify(name)}`) || spec.includes(`"selection":${JSON.stringify(name)}`);

class Translator {
  private readonly constants = new Map<string, unknown>();
  private readonly source: Source;
  /** Every selection so far, whichever view defines it. */
  private readonly selections: Selection[] = [];
  private readonly outline: string;

  constructor(private readonly root: Json, private readonly drop: Drop) {
    this.source = { constants: this.constants, rowsOf: (data) => this.rowsOf(data), drop };
    this.outline = outline(root);
  }

  translate(): Json | undefined {
    const { root } = this;
    const scope = { table: new Table(), encoding: {}, path: '' };
    if (typeof root.type !== 'string' || root.mark !== undefined) {
      const translated = this.view(root, scope);
      return translated && Array.isArray(root.data) ? { ...translated, ...ownOptions(root) } : translated;
    }
    // A Graphein type with its rows wrapped up, and perhaps Vega-Lite's channel options as well.
    const mark = speaksVega(undefined, root.encoding) ? MARK_OF_TYPE[root.type] : undefined;
    const translated = mark && this.view({ ...root, mark }, scope);
    if (translated) return { ...translated, ...ownOptions(root) };
    const { data, datasets: _datasets, $schema: _schema, ...rest } = root;
    return { ...rest, data: this.load(data, '').data };
  }

  private rowsOf(data: unknown): Datum[] | undefined {
    const { values, name } = object(data);
    const found = Array.isArray(data) ? data : (values ?? (typeof name === 'string' ? object(this.root.datasets)[name] : undefined));
    const isRow = (row: unknown): row is Datum => isObject(row) && !(row instanceof Date);
    if (!Array.isArray(found)) return isRow(found) ? [found] : undefined;
    // Values that aren't rows go by the name Vega gives them.
    return found.every(isRow) ? found : found.map((row) => (isRow(row) ? row : { data: row }));
  }

  private load(data: unknown, path: string): Table {
    const rows = this.rowsOf(data);
    if (!rows) this.drop(`${path}data.${['url', 'values', 'name', 'sequence'].find((key) => read(data, key) !== undefined) ?? 'values'}`);
    return new Table(rows);
  }

  /** The scope inside a view: its own data and transforms on top of what it inherits. */
  private enter(view: Json, { table, encoding, path, paged }: Scope): Scope {
    this.declare(view, path);
    const own = view.data === undefined || view.data === null ? table.fork() : this.load(view.data, path);
    transformRows(view.transform, own, this.source, path);
    const merged: Json = { ...encoding };
    for (const [channel, def] of Object.entries(object(view.encoding))) merged[channel] = isObject(def) && isObject(merged[channel]) ? { ...merged[channel], ...def } : def;
    return { table: own, encoding: merged, path, paged };
  }

  /** Parameters are constants of expressions, or selections. Version 4 keeps the latter apart, by name. */
  private declare(view: Json, path: string): void {
    const byName = Object.entries(object(view.selection)).map(([name, select]) => ({ name, select, bind: read(select, 'bind'), path: `${path}selection.${name}` }));
    const listed = objects(view.params).map((param, i) => ({ ...param, path: `${path}params[${i}]` }));
    for (const { name, select, bind, value, path: at } of [...listed, ...byName] as Json[]) {
      if (select === undefined) {
        if (value !== undefined) this.constants.set(String(name), value);
        continue;
      }
      const fields = list(read(select, 'fields')).map(String);
      const type = (isObject(select) ? select.type : select) === 'interval' ? 'interval' : 'point';
      const hovers = read(select, 'nearest') === true || /over|move/.test(String(read(select, 'on')));
      this.selections.push({ name: String(name), type, hovers, bind, fields: fields.length > 0 ? fields : undefined, path: String(at) });
    }
  }

  private view(view: Json, outer: Scope): Json | undefined {
    if (isPage(view)) return this.page(view, outer);
    const before = this.selections.length;
    const scope = this.enter(view, outer);
    const chart = this.chart(view, scope);
    return chart && this.dress(chart, view, this.selections.slice(before));
  }

  private chart(view: Json, scope: Scope): Json | undefined {
    const inner = object(view.spec);
    const within = { ...scope, path: `${scope.path}spec.` };
    if (Array.isArray(read(view, 'repeat.layer'))) {
      const { mark, encoding, layer, ...around } = inner;
      return this.view({ ...around, layer: list(read(view, 'repeat.layer')).map((field) => substitute({ mark, encoding, layer }, { layer: String(field) })) }, within);
    }
    if (isObject(view.facet) && isObject(view.spec)) {
      const { row, column } = view.facet;
      const panels = row !== undefined || column !== undefined ? { row, column } : { facet: { ...view.facet, columns: view.columns } };
      return this.view({ ...inner, resolve: view.resolve ?? inner.resolve }, { ...within, encoding: compact({ ...scope.encoding, ...panels }) });
    }
    if (Array.isArray(view.layer)) return drawLayers(this.units(view, scope), view, this.drop);
    if (view.mark === undefined) return undefined;
    const { trend } = scope.table;
    // A fit by itself is drawn through the points it is fitted to.
    if (trend) return { type: 'scatter', encoding: { x: { field: trend.x }, y: { field: trend.y } }, trendline: Object.keys(trend.config).length > 0 ? trend.config : true, ...scope.table.source };
    const unit = new Unit(view.mark, scope.encoding, scope.table, scope.path, this.drop, scope.paged);
    const chart = unit.chart();
    if (chart?.type === 'bubbleMap') chart.projection = this.projection(view, scope.path);
    return chart && { ...chart, ...scope.table.source, filter: this.filters(scope.table), zoom: unit.follows && ZOOMABLE.includes(chart.type) ? { param: unit.follows } : undefined };
  }

  private projection(view: Json, path: string): string | undefined {
    const type = String(read(view, 'projection.type') ?? 'mercator');
    if (/^albers|^conicEqualArea/.test(type)) return 'albers';
    if (type === 'equirectangular') return type;
    if (type !== 'mercator') this.drop(`${path}projection.type`);
    return undefined;
  }

  /** Clauses for the selections of other views that narrow these rows. */
  private filters({ selections }: Table): Json[] | undefined {
    return selections.length > 0 ? selections.map((param) => ({ param })) : undefined;
  }

  /** The marks of a layered view, those of nested layers included. */
  private units(view: Json, scope: Scope): Unit[] {
    return objects(view.layer).flatMap((layer, i) => {
      const inner = this.enter(layer, { ...scope, path: `${scope.path}layer[${i}].` });
      return Array.isArray(layer.layer) ? this.units(layer, inner) : [new Unit(layer.mark, inner.encoding, inner.table, inner.path, this.drop)];
    });
  }

  /** Everything around the marks: titles, size, panels and interaction. */
  private dress(chart: Json, view: Json, selections: readonly Selection[]): Json {
    const independent = read(view, 'resolve.scale.y') === 'independent' && chart.type !== 'combo';
    const facet = isObject(chart.facet) ? compact({ ...chart.facet, yScale: independent ? 'independent' : undefined }) : undefined;
    const dressed: Json = {
      ...chart,
      facet,
      title: titled(view.title, read(view.title, 'subtitle')) ?? chart.title,
      description: text(view.description) ?? chart.description,
      background: typeof view.background === 'string' ? view.background : chart.background,
      dimensions: this.dimensions(view, chart, facet) ?? chart.dimensions,
      ...this.interaction(chart, view, selections),
    };
    return facet && !FACETABLE.has(chart.type as ChartType) ? this.panels(dressed, facet) : dressed;
  }

  /** Width and height, which a trellis gives for each of its panels. */
  private dimensions(view: Json, chart: Json, facet: Json | undefined): Json | undefined {
    const [width, height] = [number(view.width), number(view.height)];
    if (width === undefined && height === undefined) return undefined;
    if (!facet) return dimensions(width, height);
    const panels = uniqueValues(rowsOf(chart), String(facet.field)).length || 1;
    const columns = number(facet.columns) ?? Math.ceil(Math.sqrt(panels));
    return dimensions(width && columns * width + 60, height && Math.ceil(panels / columns) * height + 60);
  }

  private interaction(chart: Json, view: Json, selections: readonly Selection[]): Json {
    const made: Json = {};
    const params: Json[] = [];
    const marks = outline([view.encoding, view.layer]);
    for (const { name, type, hovers, bind, fields, path } of selections) {
      if (hovers) continue;
      if (bind === 'scales') {
        if (ZOOMABLE.includes(chart.type)) made.zoom = true;
      } else if (bind === 'legend') {
        if (chart.legend !== false) made.legend = { ...object(chart.legend), interactive: true };
      } else if (bind !== undefined) this.drop(path);
      else if (mentions(this.outline, name)) {
        params.push({ name, select: compact({ type, fields }) });
        if (mentions(marks, name)) made.highlight = { param: name };
      }
    }
    return params.length > 0 ? { ...made, params } : made;
  }

  /** Panels of a chart type that has no trellis, as a page with a view for each value. */
  private panels(chart: Json, facet: Json): Json {
    const { data, transform, title, description, background, facet: _facet, dimensions: _dimensions, ...rest } = chart;
    const field = String(facet.field);
    const values = uniqueValues(rowsOf(chart), field).filter((value) => value !== null && value !== undefined).slice(0, MAX_ABREAST * PANEL_ROWS).map(plainValue);
    // Rows that are elsewhere don't tell which panels there are.
    if (values.length === 0) return { ...chart, facet: undefined };
    const columns = Math.max(1, Math.min(MAX_ABREAST, number(facet.columns) ?? Math.ceil(Math.sqrt(values.length))));
    const ids = new Set<string>();
    return {
      type: 'dashboard',
      title,
      description,
      background,
      data,
      views: values.map((value) => ({
        id: columnName(value, 'panel', ids),
        title: String(value),
        spec: compact({ ...rest, transform: [...list(transform), { filter: { field, equals: value } }] }),
        w: Math.floor(PAGE_COLUMNS / columns),
        h: PANEL_ROWS,
      })),
      interactions: 'none',
      dimensions: pageSize(Math.ceil(values.length / columns) * PANEL_ROWS, title),
    };
  }

  /** Concatenated and repeated views as a dashboard. */
  private page(view: Json, outer: Scope): Json | undefined {
    const tiles = this.place(view, outer, 1, 1, PAGE_COLUMNS);
    return page(tiles, {
      title: titled(view.title, read(view.title, 'subtitle')),
      description: text(view.description),
      background: typeof view.background === 'string' ? view.background : undefined,
      // Without selections the original doesn't react to anything.
      interactions: this.selections.some(({ bind, hovers }) => bind === undefined && !hovers) ? undefined : 'none',
    });
  }
  private place(view: Json, outer: Scope, x: number, y: number, w: number): Tile[] {
    if (!isPage(view)) return this.tile(view, outer, x, y, w);
    const scope = this.enter(view, outer);
    const layout = LAYOUTS.find((name) => Array.isArray(view[name]));
    const children = layout ? objects(view[layout]).map((child, i) => ({ child, path: `${scope.path}${layout}[${i}].` })) : this.repeats(view, scope.path);
    const listed = list(read(view, 'repeat.column')).length;
    const wanted = layout === 'vconcat' ? 1 : (number(view.columns) ?? (listed || (read(view, 'repeat.row') === undefined ? children.length : 1)));
    const abreast = Math.max(1, Math.min(wanted, MAX_ABREAST, w));
    const tiles: Tile[] = [];
    let top = y;
    for (let i = 0; i < Math.min(children.length, MAX_VIEWS); i += abreast) {
      const row = children.slice(i, i + abreast);
      const widths = shares(row.map(({ child }) => number(child.width)), row.length === abreast ? w : Math.floor(w / abreast) * row.length);
      let left = x;
      const placed = row.map(({ child, path }, at) => {
        const own = this.place(child, { ...scope, path, paged: true }, left, top, widths[at]);
        left += widths[at];
        return own;
      });
      const bottom = Math.max(top, ...placed.flat().map((tile) => tile.y + tile.h));
      // Views side by side end together.
      for (const own of placed) if (own.length === 1) own[0].h = bottom - top;
      tiles.push(...placed.flat());
      top = bottom;
    }
    return tiles;
  }

  /** The place of a single view, or of its panels when it takes several. */
  private tile(view: Json, outer: Scope, x: number, y: number, w: number): Tile[] {
    const spec = this.view(view, outer);
    if (!spec) this.drop(outer.path.replace(/\.$/, ''));
    if (spec?.type !== 'dashboard') {
      const height = number(view.height);
      return spec ? [{ spec, x, y, w, h: height === undefined ? DEFAULT_ROWS : Math.min(8, Math.max(2, Math.round((height + 70) / ROW_HEIGHT))) }] : [];
    }
    const panels = objects(spec.views);
    const width = Math.max(2, Math.round((Number(panels[0].w) / PAGE_COLUMNS) * w));
    const abreast = Math.max(1, Math.floor(w / width));
    return panels.map((panel, i) => ({
      spec: { ...object(panel.spec), data: spec.data, title: panel.title }, x: x + (i % abreast) * width, y: y + Math.floor(i / abreast) * PANEL_ROWS, w: width, h: PANEL_ROWS,
    }));
  }

  /** The views of a repeat, one for each combination of columns. */
  private repeats(view: Json, path: string): { child: Json; path: string }[] {
    const { row, column, layer } = object(view.repeat);
    const over = (key: string, fields: unknown): Record<string, string>[] => (fields === undefined ? [{}] : list(fields).slice(0, MAX_VIEWS).map((field) => ({ [key]: String(field) })));
    const combinations = Array.isArray(view.repeat) ? over('repeat', view.repeat) : over('row', row).flatMap((above) => over('column', column).map((across) => ({ ...above, ...across })));
    return combinations.slice(0, MAX_VIEWS).map((fields) => {
      const child = substitute(object(view.spec), fields) as Json;
      return { child: layer === undefined ? child : { repeat: { layer }, spec: child }, path: `${path}spec.` };
    });
  }
}

/** The rows a chart ends up drawing. */
const rowsOf = (chart: Json): Datum[] => applyTransforms(list(chart.transform) as Transform[], list(chart.data) as Datum[]);

export function translateVegaLite(input: Json, drop: Drop): Json | undefined {
  return new Translator(input, drop).translate();
}
