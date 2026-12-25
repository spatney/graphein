/**
 * Dashboard auto-wiring — pure spec rewriting that turns a set of views into
 * cross-interacting ones by injecting `params` (sources), `highlight`, and
 * `filter` (consumers) onto each view's spec. Kept side-effect free (no DOM, no
 * store) so it unit-tests in node and the runtime stays a thin shell.
 *
 * Rules (interactions: 'auto'):
 * - A **slicer** publishes a value on its field/param; compatible non-slicer
 *   views get a `filter` clause for it (page-level cross-filter), or a
 *   `highlight` when the slicer says `as: 'highlight'`. A slicer with
 *   `cascade: true` is filtered by the other slicers too.
 * - A **chart, table or matrix** click publishes a point selection on its key
 *   field(s). The source emphasizes itself (`highlight` on its own param, so it
 *   dims the unpicked marks rather than hiding them), and compatible peer views
 *   get a `filter` clause for that param (Power BI–style cross-filter of the page).
 * - A **brush** (a declared `interval` param) works the same way, except that a
 *   view zooming to its range is left whole.
 * - A view is never filtered by a param it publishes: it would hide the very
 *   marks (or legend entries) needed to undo the selection.
 */

import type { Datum } from '../types';
import type {
  BaseSlicerSpec,
  ChartSpec,
  Encoding,
  FieldDef,
  ZoomConfig,
} from '../spec/types';
import type {
  DashboardView,
  InteractionLink,
} from '../spec/dashboard';
import type {
  FilterClause,
  HighlightConfig,
  SelectionParam,
} from '../spec/selection';
import {
  brushParam,
  brushSource,
  clickParams,
  clickSource,
  isSlicerType,
  legendSource,
  publishedParams,
  type PublishedParam,
} from '../spec/selectionFields';

export { isSlicerType, keyFields, slicerParamName } from '../spec/selectionFields';

function fieldOf(channel: FieldDef | undefined): string | undefined {
  return channel && typeof channel.field === 'string' ? channel.field : undefined;
}

/** Every data field a visual references (used to test "uses field"). */
export function specFields(spec: ChartSpec): Set<string> {
  const out = new Set<string>();
  if (isSlicerType(spec.type)) {
    const f = (spec as BaseSlicerSpec).field;
    if (f) out.add(f);
    return out;
  }
  const enc = (spec as { encoding?: Encoding }).encoding;
  if (enc) {
    for (const key of Object.keys(enc) as (keyof Encoding)[]) {
      const f = fieldOf(enc[key]);
      if (f) out.add(f);
    }
  }
  const visit = (value: unknown, parentKey = ''): void => {
    if (value == null || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'data' || key === 'filter' || key === 'highlight' || key === 'params' || key === 'theme') continue;
      if (key === 'field' && typeof child === 'string') out.add(child);
      else if ((parentKey === 'rows' || parentKey === 'columns' || parentKey === 'levels') && typeof child === 'string') out.add(child);
      else visit(child, key);
    }
  };
  visit(spec);
  return out;
}

// ---- spec mutation helpers (return new objects; never mutate inputs) --------

/** Declare the param a click source publishes to, unless the spec already does. */
function addParam(spec: ChartSpec, { name, fields }: PublishedParam): ChartSpec {
  const params = spec.params ? [...spec.params] : [];
  if (params.some((p) => p.name === name)) return spec;
  return { ...spec, params: [...params, { name, select: { type: 'point', on: 'click', fields } }] } as ChartSpec;
}

function addHighlight(spec: ChartSpec, paramName: string): ChartSpec {
  const existing = spec.highlight;
  const list: HighlightConfig[] = existing
    ? Array.isArray(existing)
      ? [...existing]
      : [existing]
    : [];
  if (list.some((h) => h.param === paramName)) return spec;
  list.push({ param: paramName });
  return { ...spec, highlight: list } as ChartSpec;
}

function addFilterParam(spec: ChartSpec, paramName: string): ChartSpec {
  const filter: FilterClause[] = spec.filter ? [...spec.filter] : [];
  if (filter.some((c) => 'param' in c && c.param === paramName)) return spec;
  filter.push({ param: paramName });
  return { ...spec, filter } as ChartSpec;
}

/** One param driving the page, and how other views react to it by default. */
interface WiredSource extends PublishedParam {
  view: number;
  as: 'filter' | 'highlight';
}

/** A view's cross-interaction role (default 'auto' = full participation). */
function roleOf(view: DashboardView): 'auto' | 'none' | 'source' | 'target' {
  return view.interact ?? 'auto';
}

interface Wiring {
  /** The views being rewritten. */
  out: DashboardView[];
  /** The dashboard dataset views inherit. */
  data: readonly Datum[] | undefined;
}

function zoomParam(spec: ChartSpec): string | undefined {
  const { zoom } = spec as { zoom?: boolean | ZoomConfig };
  return typeof zoom === 'object' ? zoom.param : undefined;
}

function isCascading(spec: ChartSpec): boolean {
  return isSlicerType(spec.type) && (spec as BaseSlicerSpec).cascade === true;
}

/** Make view `target` react to `source`, when it can. */
function connect({ out, data }: Wiring, source: WiredSource, target: number, as: 'filter' | 'highlight'): void {
  const view = out[target];
  // A chart that zooms to a range keeps the rows around it, so its reader can pan on.
  if (zoomParam(view.spec) === source.name) return;
  if (isSlicerType(view.spec.type) && !(as === 'filter' && isCascading(view.spec))) return;
  if (as === 'highlight') view.spec = addHighlight(view.spec, source.name);
  else if (!publishedParams(view.spec, data).some(({ name }) => name === source.name)) view.spec = addFilterParam(view.spec, source.name);
}

function canAutoTarget({ out, data }: Wiring, source: WiredSource, target: DashboardView): boolean {
  if ((out[source.view].spec.data ?? data) === (target.spec.data ?? data)) return true;
  const used = specFields(target.spec);
  return source.partial ? source.fields.some((field) => used.has(field)) : source.fields.every((field) => used.has(field));
}

/** What a view drives the page with: its slicer value, or its clicks, brush and interactive legend. */
function sourcesOf({ out, data }: Wiring, view: number, click: PublishedParam | null): WiredSource[] {
  const { spec } = out[view];
  if (isSlicerType(spec.type)) {
    return publishedParams(spec).map((param) => ({ ...param, view, as: (spec as BaseSlicerSpec).as ?? 'filter' }));
  }
  const legend = legendSource(spec, data);
  const brush = brushSource(spec, data);
  return [
    ...(click ? [{ ...click, view, as: 'highlight' as const }] : []),
    ...(brush ? [{ ...brush, view, as: 'filter' as const }] : []),
    ...(legend ? [{ ...legend, view, as: 'filter' as const }] : []),
  ];
}

/** The param a view's clicks publish by default: the first one it declares, else an injected one. */
function defaultClick({ out, data }: Wiring, view: number, declared: SelectionParam | undefined): PublishedParam | null {
  const { id, spec } = out[view];
  // Where a drag selects, a click clears.
  if (!declared && brushParam(spec)) return null;
  return clickSource(spec, declared?.name ?? `__sel__${id}`, declared?.select.fields, data);
}

/**
 * AUTO (Power BI–style): every compatible source cross-filters the page
 * (filtering just subsets rows, so it's meaningful for every view, e.g. a KPI
 * or table). Only a slicer can ask for highlighting instead.
 */
function applyAutoWiring(wiring: Wiring): void {
  const { out } = wiring;
  const drives = (view: DashboardView): boolean => roleOf(view) === 'auto' || roleOf(view) === 'source';
  const reacts = (view: DashboardView): boolean => roleOf(view) === 'auto' || roleOf(view) === 'target';
  const sources = out.flatMap((view, i) =>
    drives(view) ? sourcesOf(wiring, i, defaultClick(wiring, i, clickParams(view.spec)[0])) : []);
  for (const source of sources) {
    const from = out[source.view];
    if (source.via === 'click' || source.via === 'brush') {
      from.spec = addParam(from.spec, source);
      // A 'source'-role view drives filters but is never dimmed itself.
      if (roleOf(from) !== 'source') from.spec = addHighlight(from.spec, source.name);
    }
    out.forEach((view, target) => {
      if (target === source.view || !reacts(view) || !canAutoTarget(wiring, source, view)) return;
      // A chart click narrowing a slicer's options would hide choices behind a pick made elsewhere.
      if (isSlicerType(view.spec.type) && source.via !== 'slicer') return;
      connect(wiring, source, target, source.via === 'slicer' ? source.as : 'filter');
    });
  }
}

function sameFields(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((field) => b.includes(field));
}

/**
 * The click param an explicit link listens to. Links keyed by different fields
 * need a param each; one click then updates all of them.
 */
function linkedClick(wiring: Wiring, view: number, declared: SelectionParam | undefined, fields: string[] | undefined): PublishedParam | null {
  const { spec } = wiring.out[view];
  const base = defaultClick(wiring, view, declared);
  if (declared && !fields?.length) return base;
  const wanted = base && clickSource(spec, base.name, fields ?? base.fields, wiring.data);
  if (!wanted) return null;
  const params = spec.params ?? [];
  const keyed = params.find(({ name, select }) => select.type === 'point'
    && sameFields(clickSource(spec, name, select.fields, wiring.data)?.fields ?? [], wanted.fields));
  const taken = params.some(({ name }) => name === wanted.name);
  return { ...wanted, name: keyed?.name ?? (taken ? `${wanted.name}:${wanted.fields.join(',')}` : wanted.name) };
}

/** EXPLICIT links replace auto-wiring (and ignore the views' `interact` roles). */
function applyExplicitWiring(wiring: Wiring, views: readonly DashboardView[], interactions: readonly InteractionLink[]): void {
  const { out } = wiring;
  const byId = new Map(out.map((v, i) => [v.id, i]));
  for (const link of interactions) {
    const from = byId.get(link.source);
    if (from == null || link.as === 'none') continue;
    const click = linkedClick(wiring, from, clickParams(views[from].spec)[0], link.fields);
    for (const source of sourcesOf(wiring, from, click)) {
      if (source.via === 'click') out[from].spec = addParam(out[from].spec, source);
      for (const target of resolveTargets(out, byId, link, from)) connect(wiring, source, target, link.as ?? source.as);
    }
  }
}

function resolveTargets(out: DashboardView[], byId: Map<string, number>, link: InteractionLink, si: number): number[] {
  return link.target === '*'
    ? out.map((_, j) => j).filter((j) => j !== si)
    : (Array.isArray(link.target) ? link.target : [link.target])
        .map((id) => byId.get(id))
        .filter((j): j is number => j != null);
}

/**
 * Rewrite a dashboard's views, injecting the params/highlight/filter that
 * implement the requested cross-interaction. `data` is the dataset views inherit,
 * which tells a table's category columns from its measures. Returns new view
 * objects with new specs; inputs are not mutated.
 */
export function wireViews(
  views: DashboardView[],
  interactions: 'auto' | 'none' | InteractionLink[] | undefined,
  data?: readonly Datum[],
): DashboardView[] {
  const wiring: Wiring = { out: views.map((v) => ({ ...v, spec: v.spec })), data };
  if (Array.isArray(interactions)) applyExplicitWiring(wiring, views, interactions);
  else if (interactions !== 'none') applyAutoWiring(wiring);
  return wiring.out;
}
