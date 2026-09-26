import type { Datum, Size } from '../types';
import type { ChartSpec } from '../spec/types';
import { chartTypesWhere } from '../spec/chartDefinitions';
import { resolveSketch } from '../spec/sketch';
import { resolveTheme, withSketchFont, type ThemeTokens } from '../theme';
import { measureContentSize } from '../render/dom';
import type { Surface } from '../render/surface';
import type { CartesianChartSpec, CartesianModel } from './cartesian';
import { inferType, toKey } from '../util/data';
import type { SelectionValue } from '../spec/selection';
import type { SelectionStore } from '../interaction/store';
import type { LegendHitRegion } from '../interaction';

/** Chart kinds whose data marks are painted to the `marks` canvas and can cross-fade on update. */
export const CANVAS_MARK_TYPES = chartTypesWhere((definition) => definition.paintsMarks);

/** Value charts whose number rolls up from 0 on entrance (kpi). */
export const COUNT_UP_TYPES = chartTypesWhere((definition) => definition.entrance === 'countUp');

/** Radial charts whose wedges/needle sweep in on entrance (pie/gauge). */
export const SWEEP_TYPES = chartTypesWhere((definition) => definition.entrance === 'sweep');

/** Stable empty-data sentinel so the no-data path keeps a single reference. */
export const EMPTY_DATA: Datum[] = [];

export interface LegendSelectionConfig {
  param: string;
  field: string;
}

/** Resolve the mounted chart size from explicit dimensions or the host content box. */
export function resolveSize(container: HTMLElement, spec: ChartSpec): Size {
  const d = spec.dimensions;
  const content = measureContentSize(container);
  const width = d?.width ?? (container.clientWidth > 0 ? content.width : 640);
  const height = d?.height ?? (container.clientHeight > 0 ? content.height : 400);
  return { width: Math.max(1, width), height: Math.max(1, height) };
}

/** Resolve the theme, swapping in the handwriting font when sketching with text. */
export function resolveSketchTokens(spec: ChartSpec): ThemeTokens {
  const tokens = resolveTheme(spec.theme);
  const sketch = resolveSketch(spec);
  return sketch?.font ? withSketchFont(tokens) : tokens;
}

/** Mark the surface as ready for screenshot/automation harnesses. */
export function signalReady(surface: Surface): void {
  surface.root.setAttribute('data-graphein-ready', 'true');
  globalThis.__GRAPHEIN_READY = (globalThis.__GRAPHEIN_READY ?? 0) + 1;
}

/** Paint the surface background onto both DOM and the marks canvas. */
export function paintBackground(surface: Surface, tokens: ThemeTokens, override?: string): void {
  const bg = override ?? tokens.color.background;
  surface.root.style.background = bg;
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, surface.width, surface.height);
  ctx.restore();
}

/** Determine the stable categorical color identity field for palette retention. */
export function seriesFieldIdentity(spec: CartesianChartSpec, data: Datum[]): string | undefined {
  if (spec.encoding.series?.field) return spec.encoding.series.field;
  const color = spec.encoding.color;
  if (!color?.field) return undefined;
  const type = color.type ?? (data.length ? inferType(data, color.field) : 'nominal');
  return type === 'quantitative' ? undefined : color.field;
}

export function legendConfigFor(model: CartesianModel): LegendSelectionConfig | null {
  const legend = model.spec.legend;
  if (!(typeof legend === 'object' && legend.interactive === true)) return null;
  const field = model.seriesField;
  if (!field || !model.legendHits?.length) return null;
  return { param: legend.param ?? field, field };
}

export function visibleLegendKeys(value: SelectionValue | null, field: string): Set<string> | null {
  if (!value || value.kind !== 'set' || value.field !== field) return null;
  return new Set(value.values.map((v) => toKey(v)));
}

export function applyLegendVisibility(model: CartesianModel, store: SelectionStore): LegendSelectionConfig | null {
  const cfg = legendConfigFor(model);
  if (!cfg) return null;
  const visible = visibleLegendKeys(store.get(cfg.param), cfg.field);
  if (!visible) return cfg;
  model.series = model.series.filter((s) => visible.has(toKey(s.value)));
  return cfg;
}

export function publishLegendToggle(
  store: SelectionStore,
  cfg: LegendSelectionConfig,
  allHits: readonly LegendHitRegion[],
  hit: LegendHitRegion,
  isolate: boolean,
): void {
  const all = allHits.map((h) => h.value);
  const allKeys = all.map((v) => toKey(v));
  const hitKey = toKey(hit.value);
  const current = visibleLegendKeys(store.get(cfg.param), cfg.field);
  const visible = current ? new Set(current) : new Set(allKeys);
  if (isolate) {
    if (visible.size === 1 && visible.has(hitKey)) return store.set(cfg.param, null);
    visible.clear();
    visible.add(hitKey);
  } else if (visible.has(hitKey)) visible.delete(hitKey);
  else visible.add(hitKey);
  if (visible.size === 0 || visible.size === allKeys.length) return store.set(cfg.param, null);
  store.set(cfg.param, { kind: 'set', field: cfg.field, values: all.filter((v) => visible.has(toKey(v))) });
}

export function specLegendParam(spec: ChartSpec): string | null {
  const legend = spec.legend;
  if (!(typeof legend === 'object' && legend.interactive === true)) return null;
  if (legend.param) return legend.param;
  const enc = (spec as { encoding?: { series?: { field?: string }; color?: { field?: string } } }).encoding;
  return enc?.series?.field ?? enc?.color?.field ?? null;
}

export function drawPlaceholder(surface: Surface, tokens: ThemeTokens, message: string): void {
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.fillStyle = tokens.color.textMuted;
  ctx.font = `${tokens.font.size.base}px ${tokens.font.family}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(message, surface.width / 2, surface.height / 2);
  ctx.restore();
}
