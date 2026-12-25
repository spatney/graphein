/**
 * Combo / dual-axis model builder.
 *
 * A `combo` spec composes several cartesian layers (bar, line, area, scatter) over
 * a shared x axis, optionally split across a primary (left) and secondary (right)
 * y axis. This builder resolves one shared frame / plot / x-scale and, for every
 * layer, a fully-formed {@link CartesianModel} that the existing mark renderers
 * (`drawLine`, `drawBar`, …) consume unchanged. Two independent y-scales back the
 * left and right axes; bar layers are offset side-by-side so multiple bars group,
 * and a layer with its own `series` splits (or stacks) within its slot.
 *
 * The builder is deliberately self-contained (it reuses only the public scale /
 * tick / frame / color primitives) so the single-chart `buildCartesianModel` path
 * stays untouched.
 */

import type { Datum, FieldType, Rect } from '../types';
import type { ThemeTokens } from '../theme';
import type { Annotation, AxisConfig, ComboLayer, ComboMark, ComboSpec, FieldDef, ScaleConfig } from '../spec/types';
import { accessor, groupBySeries, inferType, toKey, toNumber, toTime } from '../util/data';
import { timeTicks } from '../ticks';
import { bandScale, continuousScale, pointScale, type ContinuousScale } from '../scales';
import { ordinalColorScale, rgbaToCss } from '../color';
import { formatMeasure, formatValue, smartDate, tickFormat, word } from '../format';
import { computeFrame, NO_PADDING, type Frame, type LegendItem } from '../layout';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import type { Emphasis } from '../interaction/types';
import type { CartesianChartSpec, CartesianModel, ResolvedSeries, Tick, XKind, XModel } from './cartesian';
import type { BuildOptions } from './cartesian';
import { fontString, measureText, widestText } from '../render/text';
import { categoryLabel, categoryRecords, paletteFor, type CategoryRecord } from './categories';
import { orderCategories } from './categoryOrder';
import { resolveContinuousDomain, tickNumbers, unionExtentForFields } from './resolve';
import { choosesTicks, fitsUpright, type TicksFit } from '../axes/tickFit';

export type ComboSide = 'left' | 'right';

export interface ComboLayerModel {
  /** The renderer that draws the layer (an area with point markers draws as a filled line). */
  mark: ComboMark;
  side: ComboSide;
  color: string;
  name: string;
  /** A ready-to-draw cartesian model for this layer's mark renderer. */
  model: CartesianModel;
}

export interface ComboAxisModel {
  show: boolean;
  ticks: Tick[];
  title?: string;
}

/** The right axis, which the combo draws itself (the left one comes with the base model). */
export interface ComboRightAxisModel extends ComboAxisModel {
  labels: boolean;
  grid: boolean;
}

export interface ComboModel {
  spec: ComboSpec;
  tokens: ThemeTokens;
  frame: Frame;
  plot: Rect;
  x: XModel;
  xTicks: Tick[];
  /** Full category names wrapped into bounded horizontal lines, parallel to xTicks. */
  wrappedXLabels?: string[][];
  left: ComboAxisModel;
  right?: ComboRightAxisModel;
  layers: ComboLayerModel[];
  legendItems: LegendItem[];
  /** Primary-axis cartesian model reused for the axis underlay / overlay chrome. */
  base: CartesianModel;
  sketch: ResolvedSketch | null;
  emphasis?: Emphasis | null;
}

/** Narrower than this no category name wraps into anything readable (px). */
const MIN_WRAP_WIDTH = 16;

function wrapCategory(text: string, width: number, font: string, maxLines = 3): string[] | undefined {
  if (width < MIN_WRAP_WIDTH) return undefined;
  const lines: string[] = [];
  let line = '';
  for (const word of text.trim().split(/\s+/)) {
    if (measureText(word, font).width > width) return undefined;
    const next = line ? `${line} ${word}` : word;
    if (line && measureText(next, font).width > width) {
      lines.push(line);
      if (lines.length >= maxLines) return undefined;
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function fmtTick(v: number, f?: string): string {
  return formatMeasure(v, f);
}

function symbolFor(mark: ComboMark): LegendItem['symbol'] {
  if (mark === 'line') return 'line';
  if (mark === 'scatter') return 'circle';
  return 'square';
}

function layerName(layer: ComboLayer): string {
  return layer.name ?? layer.encoding.y.title ?? layer.encoding.y.field;
}

function comboXKind(spec: ComboSpec, xType: FieldType): XKind {
  if (spec.layers.some((l) => l.mark === 'bar')) return 'band';
  if (xType === 'quantitative') return 'linear';
  if (xType === 'temporal') return 'time';
  return 'point';
}

/** The series field that splits a layer, if any. */
function splitField(layer: ComboLayer): string | undefined {
  return layer.encoding.series?.field;
}

function isStacked(layer: ComboLayer): boolean {
  return layer.stack === true && splitField(layer) !== undefined && (layer.mark === 'bar' || layer.mark === 'area');
}

/** [min, max] a stacked layer reaches: positive and negative values pile up apart, per x. */
function stackedExtent(layer: ComboLayer, data: readonly Datum[], xField: string): [number, number] | null {
  const readX = accessor(xField);
  const readY = accessor(layer.encoding.y.field);
  const totals = new Map<string, { up: number; down: number }>();
  for (const row of data) {
    const value = toNumber(readY(row));
    if (Number.isNaN(value)) continue;
    const key = toKey(readX(row));
    let total = totals.get(key);
    if (!total) totals.set(key, (total = { up: 0, down: 0 }));
    if (value >= 0) total.up += value;
    else total.down += value;
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (const { up, down } of totals.values()) {
    lo = Math.min(lo, down);
    hi = Math.max(hi, up);
  }
  return lo <= hi ? [lo, hi] : null;
}

interface AxisResolution {
  domain: [number, number];
  tickValues: number[];
  /** Where the ticks sit, from 0 to 1. */
  places: number[];
  labels: string[];
  log: boolean;
  /** The configuration the axis's scale is built from; `reverse` is resolved. */
  scale: ScaleConfig;
}

function resolveYAxis(
  layers: ComboLayer[],
  data: Datum[],
  xField: string,
  own: string | undefined,
  tickCount: number,
  explicitTicks: AxisConfig['tickValues'],
  fits?: TicksFit,
): AxisResolution {
  // One physical side may contain multiple layers. If any layer on that side
  // carries an explicit domain we union those explicit requests; otherwise the
  // side domain is the union of each layer's data extent. This preserves combo's
  // "axis side owns the scale" semantics while still honoring per-layer config.
  const channel = layers[0]?.encoding.y.format;
  const baseLayer = layers.find((layer) => layer.encoding.y.scale) ?? layers[0];
  const scale = baseLayer?.encoding.y.scale;
  const extents = [
    unionExtentForFields(layers.filter((layer) => !isStacked(layer)), data),
    ...layers.filter(isStacked).map((layer) => stackedExtent(layer, data, xField)),
  ].filter((extent): extent is [number, number] => extent !== null);
  const raw: [number, number] = extents.length
    ? [Math.min(...extents.map(([lo]) => lo)), Math.max(...extents.map(([, hi]) => hi))]
    : [0, 1];
  // Bars and filled areas encode magnitude from a zero baseline; line/scatter do
  // not unless the caller opts into zero on the scale config.
  const zeroDefault = layers.some((l) => l.mark === 'bar' || l.mark === 'area' || (l.mark === 'line' && l.area));
  const explicitDomains = layers
    .map((layer) => layer.encoding.y.scale?.domain)
    .filter((domain): domain is [number, number] => Array.isArray(domain) && typeof domain[0] === 'number' && typeof domain[1] === 'number');
  const explicitUnion = explicitDomains.length
    ? [Math.min(...explicitDomains.map((domain) => domain[0])), Math.max(...explicitDomains.map((domain) => domain[1]))] as [number, number]
    : undefined;
  const resolved = resolveContinuousDomain({
    data,
    field: baseLayer?.encoding.y.field ?? layers[0]?.encoding.y.field ?? '',
    scale: scale ? { ...scale, domain: explicitUnion ?? scale.domain } : undefined,
    rawDomain: raw,
    zeroDefault,
    tickCount,
    explicitTicks: tickNumbers(explicitTicks),
    format: own ?? channel,
    fits: fits && ((places) => fits(places, [])),
  });
  const domain = resolved.domain;
  const tickValues = resolved.tickValues;
  const format = tickFormat(own, channel, tickValues);
  const labels = tickValues.map((v) => fmtTick(v, format));
  return { domain, tickValues, places: resolved.places, labels, log: resolved.log, scale: { ...scale, reverse: resolved.reverse } };
}

function buildXModel(
  kind: XKind,
  field: string,
  type: FieldType,
  categories: string[] | undefined,
  domainNum: [number, number] | null,
  range: [number, number],
  paddingInner: number,
  scaleCfg: FieldDef['scale'],
): XModel {
  if (kind === 'band') {
    // Any combo containing a bar uses a band scale so bars reserve width. Line
    // and scatter layers share the same centers, and grouped bars narrow/offset
    // this base model later without changing the axis ticks.
    const band = bandScale({
      domain: categories ?? [],
      range,
      paddingInner: scaleCfg?.padding ?? paddingInner,
      paddingOuter: (scaleCfg?.padding ?? paddingInner) / 2,
    });
    return {
      kind,
      field,
      type,
      categories,
      band,
      bandwidth: band.bandwidth,
      pixel: (value) => {
        const p = band.map(toKey(value));
        return p == null ? undefined : p + band.bandwidth / 2;
      },
    };
  }
  if (kind === 'point') {
    // Non-bar nominal combos use points rather than bands: line/scatter marks
    // should sit on a zero-width category position instead of occupying bars.
    const point = pointScale({ domain: categories ?? [], range, padding: scaleCfg?.padding ?? 0.5 });
    return {
      kind,
      field,
      type,
      categories,
      point,
      bandwidth: 0,
      pixel: (value) => point.map(toKey(value)),
    };
  }
  const domain = domainNum ?? [0, 1];
  // A single x value has no extent to spread over; it belongs in the middle.
  const middle = (range[0] + range[1]) / 2;
  if (domain[0] === domain[1]) range = [middle, middle];
  // Continuous x scales are shared by every layer. Clamp/log/time behavior is
  // resolved here so synthetic layer models and the base axis model cannot drift.
  const continuous = continuousScale({ ...scaleCfg, type: kind === 'time' ? 'time' : scaleCfg?.type, reverse: false, domain, range });
  return {
    kind,
    field,
    type,
    continuous,
    bandwidth: 0,
    pixel: (value) => {
      const n = kind === 'time' ? toTime(value) : toNumber(value);
      const pixel = Number.isNaN(n) ? NaN : continuous.map(n);
      return Number.isFinite(pixel) ? pixel : undefined;
    },
  };
}

/** A per-layer x-model that offsets/narrows a bar so multiple bar layers group. */
function groupedBarX(shared: XModel, barIndex: number, barCount: number): XModel {
  if (barCount <= 1) return shared;
  const bw = shared.bandwidth / barCount;
  const offset = (barIndex - (barCount - 1) / 2) * bw;
  return {
    ...shared,
    bandwidth: bw,
    pixel: (value) => {
      const c = shared.pixel(value);
      return c == null ? undefined : c + offset;
    },
  };
}

function syntheticLayerSpec(spec: ComboSpec, layer: ComboLayer): CartesianChartSpec {
  const enc = { x: spec.encoding.x, y: layer.encoding.y, series: layer.encoding.series };
  const common = { data: spec.data, axes: spec.axes, sketch: spec.sketch, tooltip: spec.tooltip, background: spec.background };
  switch (layer.mark) {
    case 'bar':
      return { type: 'bar', encoding: enc, cornerRadius: layer.cornerRadius, stack: isStacked(layer), ...common };
    case 'area':
      // Area charts have no `points` option; a filled line draws the same band with markers.
      return layer.points && !isStacked(layer)
        ? { type: 'line', encoding: enc, curve: layer.curve, points: true, area: true, ...common }
        : { type: 'area', encoding: enc, curve: layer.curve, stack: isStacked(layer), ...common };
    case 'scatter':
      return { type: 'scatter', encoding: enc, ...common };
    case 'line':
    default:
      return {
        type: 'line',
        encoding: enc,
        curve: layer.curve,
        points: layer.points,
        area: layer.area,
        ...common,
      };
  }
}

function splitComboLayers(spec: ComboSpec): { leftLayers: ComboLayer[]; rightLayers: ComboLayer[] } {
  // The left side is the primary axis. If the user places every layer on the
  // right, fall back to drawing all layers on the left so the combo always has
  // a primary scale for gridlines, overlays, and accessibility summaries.
  let leftLayers = spec.layers.filter((l) => l.axis !== 'right');
  let rightLayers = spec.layers.filter((l) => l.axis === 'right');
  if (leftLayers.length === 0) {
    leftLayers = spec.layers;
    rightLayers = [];
  }
  return { leftLayers, rightLayers };
}

/** One layer's marks grouped into the series they draw as (a single one unless `encoding.series` splits it). */
function layerSeries(
  layer: ComboLayer,
  index: number,
  data: Datum[],
  colorOf: (slot: string) => string,
  prefixed: boolean,
): ResolvedSeries[] {
  const name = layerName(layer);
  const field = splitField(layer);
  if (!field) return [{ key: '', label: name, color: layer.color ?? colorOf(String(index)), value: name, rows: data }];
  return groupBySeries(data, field).map(({ key, value, rows }) => {
    const label = key === '' ? word('(blank)') : categoryLabel(value, layer.encoding.series?.format);
    return { key, label: prefixed ? `${name} · ${label}` : label, color: colorOf(splitSlot(field, key)), value, rows };
  });
}

/** Layers split by the same field share one color per value. */
function splitSlot(field: string, key: string): string {
  return `${field}\u0001${key}`;
}

/**
 * Colors follow the layer's position, or the value for a layer split by
 * `encoding.series`. Slots are assigned over the unfiltered rows, so neither a
 * data update nor a filter recolors what remains.
 */
function layerColors(spec: ComboSpec, tokens: ThemeTokens, source: readonly Datum[]): (slot: string) => string {
  // Each slot, by the name its legend entry has.
  const slots = new Map<string, string>();
  spec.layers.forEach((layer, index) => {
    const field = splitField(layer);
    if (!field) slots.set(String(index), layerName(layer));
    else for (const { key } of groupBySeries(source, field)) slots.set(splitSlot(field, key), key);
  });
  const scale = ordinalColorScale({ domain: [...slots.keys()], palette: paletteFor(spec.palette, tokens, [...slots.values()]) });
  return (slot) => rgbaToCss(scale.map(slot));
}

interface ComboXResolution {
  categoryList?: CategoryRecord[];
  categories?: string[];
  xDomainNum: [number, number] | null;
  /** Whether the axis runs from right to left. */
  reverse: boolean;
  xTickValues: Array<number | string>;
  xLabels: string[];
}

/** Both ends of an explicit two-value domain as epoch ms, or null. */
function explicitTimeDomain(scale: FieldDef['scale']): [number, number] | null {
  if (scale?.domain?.length !== 2) return null;
  const [start, stop] = scale.domain.map((value) => toTime(value));
  return Number.isNaN(start) || Number.isNaN(stop) ? null : [start, stop];
}

function timeExtent(data: readonly Datum[], field: string): [number, number] | null {
  const read = accessor(field);
  let lo = Infinity;
  let hi = -Infinity;
  for (const row of data) {
    const time = toTime(read(row));
    if (time < lo) lo = time;
    if (time > hi) hi = time;
  }
  return lo <= hi ? [lo, hi] : null;
}

function resolveComboX(spec: ComboSpec, data: Datum[], xKind: XKind, xField: string, xType: FieldType): ComboXResolution {
  const xAxisCfg = spec.axes?.x ?? {};
  const { scale } = spec.encoding.x;
  if (xKind === 'band' || xKind === 'point') {
    // Category records keep the canonical scale key separate from the axis label.
    // This matters for Date category values: lookup uses epoch keys, while ticks
    // stay human-readable.
    const explicit = Array.isArray(scale?.domain) ? scale.domain : undefined;
    const records = categoryRecords(data, xField, explicit, xAxisCfg.format ?? spec.encoding.x.format, spec.encoding.x.type === 'temporal');
    const categoryList = explicit ? records : orderCategories(records, xType);
    const categories = categoryList.map((category) => category.key);
    return {
      categoryList, categories, xDomainNum: null, reverse: scale?.reverse === true,
      xTickValues: categories, xLabels: categoryList.map((category) => category.label),
    };
  }
  const time = xKind === 'time';
  const tickCount = xAxisCfg.ticks ?? (time ? 7 : 8);
  const linear = time ? null : resolveContinuousDomain({ data, field: xField, scale, tickCount });
  const xDomainNum = linear?.domain ?? explicitTimeDomain(scale) ?? timeExtent(data, xField) ?? [0, 1];
  const reverse = linear?.reverse ?? scale?.reverse === true;
  // Ticks past the domain would otherwise be pulled onto the plot edge by label placement.
  const [lo, hi] = xDomainNum[0] <= xDomainNum[1] ? xDomainNum : [xDomainNum[1], xDomainNum[0]];
  const slack = (hi - lo) * 1e-9;
  const within = (v: number): boolean => v >= lo - slack && v <= hi + slack;
  if (time) {
    const xt = tickNumbers(xAxisCfg.tickValues, true) ?? timeTicks(lo, hi, tickCount);
    const stepMs = xt.length > 1 ? xt[1] - xt[0] : 86_400_000;
    const format = xAxisCfg.format ?? spec.encoding.x.format;
    const shown = xt.filter(within);
    return { xDomainNum, reverse, xTickValues: shown, xLabels: shown.map((v) => (format ? formatValue(v, format) : smartDate(v, stepMs))) };
  }
  const xt = (tickNumbers(xAxisCfg.tickValues) ?? linear!.tickValues).filter(within);
  const format = tickFormat(xAxisCfg.format, spec.encoding.x.format, xt);
  return { xDomainNum, reverse, xTickValues: xt, xLabels: xt.map((v) => fmtTick(v, format)) };
}

function comboFrameInput(
  spec: ComboSpec,
  tokens: ThemeTokens,
  opts: BuildOptions,
  legendItems: LegendItem[],
  xLabels: string[],
  categories: string[] | undefined,
  leftRes: AxisResolution,
  rightRes: AxisResolution | null,
  leftTitle: string | undefined,
  rightTitle: string | undefined,
): Parameters<typeof computeFrame>[0] {
  const xAxisCfg = spec.axes?.x ?? {};
  const legendShow =
    spec.legend === false
      ? false
      : typeof spec.legend === 'object' && spec.legend.show !== undefined
        ? spec.legend.show
        : true;
  const legendPosition =
    (typeof spec.legend === 'object' && spec.legend.position) || (legendItems.length > 8 ? 'right' : 'top');
  const titleInput =
    typeof spec.title === 'string'
      ? { text: spec.title }
      : spec.title
        ? { text: spec.title.text, subtitle: spec.title.subtitle }
        : undefined;
  return {
    width: opts.width,
    height: opts.height,
    padding: { ...NO_PADDING, ...spec.padding },
    font: tokens.font,
    title: titleInput,
    legend: legendShow && legendItems.length > 1
      ? { items: legendItems, position: legendPosition, title: typeof spec.legend === 'object' ? spec.legend.title : undefined }
      : undefined,
    xAxis: { show: xAxisCfg.show !== false, labels: xAxisCfg.labels === false ? [] : xLabels,
      title: xAxisCfg.title ?? spec.encoding.x.title, edgeAnchored: !categories, labelAngle: xAxisCfg.labelAngle },
    yAxis: { show: spec.axes?.y?.show !== false, labels: leftRes.labels, title: leftTitle },
    y2Axis: rightRes && spec.axes?.y2?.show !== false
      ? { show: true, labels: spec.axes?.y2?.labels === false ? [] : rightRes.labels, title: rightTitle }
      : undefined,
  };
}

function resolveComboFrame(
  spec: ComboSpec,
  tokens: ThemeTokens,
  frameInput: Parameters<typeof computeFrame>[0],
  categories: string[] | undefined,
  xLabels: string[],
): { frame: Frame; wrappedXLabels?: string[][] } {
  const xAxisCfg = spec.axes?.x ?? {};
  const frameXAxis = frameInput.xAxis ?? { show: xAxisCfg.show !== false, labels: [] };
  let frame = computeFrame(frameInput);
  let wrappedXLabels: string[][] | undefined;
  // Prefer wrapping long category labels before rotating them. Wrapping keeps
  // labels horizontal when the plot can spare a little vertical space; the
  // candidate frame is accepted only if it keeps the plot usable and fits every
  // wrapped part in its final slot width.
  if (categories && xAxisCfg.show !== false && xAxisCfg.labels !== false && xAxisCfg.labelAngle === undefined && xLabels.length) {
    const font = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
    const width = Math.max(0, frame.plot.width / xLabels.length - 8);
    const lines: string[][] = [];
    for (const label of xLabels) {
      const parts = wrapCategory(label, width, font);
      if (!parts) break;
      lines.push(parts);
    }
    if (lines.length === xLabels.length && lines.some((parts) => parts.length > 1)) {
      const count = lines.reduce((max, parts) => Math.max(max, parts.length), 1);
      const padding = frameInput.padding ?? NO_PADDING;
      const candidate = computeFrame({ ...frameInput, padding: { ...padding, bottom: padding.bottom + (count - 1) * Math.ceil(tokens.font.size.small * 1.2 + 2) },
        xAxis: { ...frameXAxis, labels: lines.map((parts) => parts.reduce((a, b) => a.length > b.length ? a : b, '')), labelAngle: 0 } });
      const candidateWidth = Math.max(0, candidate.plot.width / xLabels.length - 8);
      if (candidate.plot.height >= 24 && candidate.dropped.length <= frame.dropped.length &&
        lines.every((parts) => parts.every((part) => measureText(part, font).width <= candidateWidth))) {
        // The extra bottom padding only makes room for the lines; the title still sits below them.
        frame = { ...candidate, content: frame.content };
        wrappedXLabels = lines;
      }
    }
  }
  // If wrapping cannot fit, rotate once to 45°. We do this after frame layout so
  // the decision uses measured plot width rather than the requested container.
  if (!wrappedXLabels && categories && xAxisCfg.show !== false && xAxisCfg.labels !== false && xAxisCfg.labelAngle === undefined && frame.xLabelAngle === 0) {
    const font = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
    if (xLabels.length > 1 && frame.plot.width / xLabels.length < widestText(xLabels, font) + 8) {
      frame = computeFrame({ ...frameInput, xAxis: { ...frameXAxis, labelAngle: 45 } });
    }
  }
  return { frame, wrappedXLabels };
}

function makeComboScales(plot: Rect, leftRes: AxisResolution, rightRes: AxisResolution | null) {
  // Both y axes share the same pixel range so left/right ticks align vertically.
  // Baselines are clamped into the plot for bars/areas whose zero may lie outside
  // an explicit caller domain.
  const yRange: [number, number] = [plot.y + plot.height, plot.y];
  const scaleOf = ({ scale, domain }: AxisResolution): ContinuousScale => continuousScale({ ...scale, domain, range: yRange });
  const leftScale = scaleOf(leftRes);
  const rightScale = rightRes && scaleOf(rightRes);
  // A log axis has no zero to rise from; bars and areas stand on the end it starts at.
  const baselineOf = (scale: ContinuousScale, log: boolean): number =>
    log ? scale.range[0] : Math.max(plot.y, Math.min(plot.y + plot.height, scale.map(0)));
  const leftBaseline = baselineOf(leftScale, leftRes.log);
  return { leftScale, rightScale, leftBaseline, rightBaseline: rightScale ? baselineOf(rightScale, rightRes!.log) : leftBaseline };
}

function comboTicks(
  x: XModel,
  xResolution: ComboXResolution,
  leftRes: AxisResolution,
  rightRes: AxisResolution | null,
  leftScale: ContinuousScale,
  rightScale: ContinuousScale | null,
): { xTicks: Tick[]; leftTicks: Tick[]; rightTicks: Tick[] } {
  // Tick values are resolved before layout; here we only attach final pixels and
  // drop values that the chosen x scale cannot represent.
  const xTicks = xResolution.xTickValues
    .map((v, i) => {
      const pos = xResolution.categories ? x.pixel(v) : x.pixel(typeof v === 'number' ? v : Number(v));
      return pos == null ? null : { value: v, pos, label: xResolution.xLabels[i] };
    })
    .filter((t): t is Tick => t !== null);
  const leftTicks = leftRes.tickValues.map((v, i) => ({ value: v, pos: leftScale.map(v), label: leftRes.labels[i] }));
  const rightTicks = rightRes
    ? rightRes.tickValues.map((v, i) => ({ value: v, pos: rightScale!.map(v), label: rightRes.labels[i] }))
    : [];
  return { xTicks, leftTicks, rightTicks };
}

function comboXModel(spec: ComboSpec, xField: string, xType: FieldType, xKind: XKind, plot: Rect, xResolution: ComboXResolution): XModel {
  return buildXModel(
    xKind,
    xField,
    xType,
    xResolution.categories,
    xResolution.xDomainNum,
    xResolution.reverse ? [plot.x + plot.width, plot.x] : [plot.x, plot.x + plot.width],
    0.2,
    spec.encoding.x.scale,
  );
}

function buildComboLayers(input: {
  spec: ComboSpec;
  tokens: ThemeTokens;
  frame: Frame;
  plot: Rect;
  xModel: XModel;
  xTicks: Tick[];
  leftTicks: Tick[];
  rightTicks: Tick[];
  leftScale: ContinuousScale;
  rightScale: ContinuousScale | null;
  leftBaseline: number;
  rightBaseline: number;
  seriesOf: (index: number) => ResolvedSeries[];
  sketch: ResolvedSketch | null;
}): ComboLayerModel[] {
  const { spec, tokens, frame, plot, xModel, xTicks, leftTicks, rightTicks, leftScale,
    rightScale, leftBaseline, rightBaseline, seriesOf, sketch } = input;
  // Bar layers within one combo category sit side-by-side. Non-bar layers keep
  // the shared x model so their points/segments remain centered on the group.
  const barLayers = spec.layers.filter((l) => l.mark === 'bar');
  return spec.layers.map((layer, i) => {
    const side: ComboSide = layer.axis === 'right' && rightScale ? 'right' : 'left';
    const scale = side === 'right' ? rightScale! : leftScale;
    const yField = layer.encoding.y.field;
    const series = seriesOf(i);
    const color = series[0]?.color ?? '';
    const name = layerName(layer);
    const layerX = layer.mark === 'bar' ? groupedBarX(xModel, barLayers.indexOf(layer), barLayers.length) : xModel;
    const sideTicks = side === 'right' ? rightTicks : leftTicks;
    const layerSpec = syntheticLayerSpec(spec, layer);
    return {
      mark: layerSpec.type as ComboMark,
      side,
      color,
      name,
      model: {
        spec: layerSpec,
        tokens,
        frame,
        plot,
        x: layerX,
        y: { field: yField, scale, baseline: side === 'right' ? rightBaseline : leftBaseline, pixel: (v) => scale.map(toNumber(v)) },
        series,
        seriesField: splitField(layer),
        stacked: isStacked(layer),
        orientation: 'vertical',
        project: (c, v) => ({ x: c, y: v }),
        xTicks,
        yTicks: sideTicks,
        colorOf: (key) => series.find((s) => s.key === key)?.color ?? color,
        sketch,
      },
    };
  });
}

/**
 * Annotations measured on the right axis, restated as the left-axis values at the
 * same height, so one pass draws them all (and glides them through an update).
 */
function onLeftScale(annotations: Annotation[] | undefined, left: ContinuousScale, right: ContinuousScale | null): Annotation[] | undefined {
  if (!Array.isArray(annotations) || !right) return annotations;
  const restate = (value: Annotation['value']): Annotation['value'] =>
    value === undefined ? undefined : left.invert(right.map(toNumber(value)));
  return annotations.map((ann) => {
    if (ann.scale !== 'right') return ann;
    if (ann.type === 'point') return { ...ann, y: restate(ann.y) };
    if (ann.axis === 'x') return ann;
    return { ...ann, value: restate(ann.value), from: restate(ann.from), to: restate(ann.to) };
  });
}

function buildComboBase(input: {
  spec: ComboSpec;
  tokens: ThemeTokens;
  data: Datum[];
  frame: Frame;
  plot: Rect;
  xModel: XModel;
  xTicks: Tick[];
  leftTicks: Tick[];
  leftScale: ContinuousScale;
  leftBaseline: number;
  leftLayers: ComboLayer[];
  leftTitle?: string;
  leftFormat?: string;
  rightScale: ContinuousScale | null;
  sketch: ResolvedSketch | null;
}): CartesianModel {
  const { spec, tokens, data, frame, plot, xModel, xTicks, leftTicks, leftScale, leftBaseline,
    leftLayers, leftTitle, leftFormat, rightScale, sketch } = input;
  // The base model paints the shared x axis and primary y axis only. Actual marks
  // are drawn from the per-layer models above, including any right-axis layer.
  const baseY: FieldDef = { ...(leftLayers[0]?.encoding.y ?? { field: '' }), title: leftTitle, format: leftFormat };
  return {
    spec: { type: 'line', data, encoding: { x: spec.encoding.x, y: baseY }, axes: spec.axes,
      title: spec.title, legend: spec.legend, padding: spec.padding,
      annotations: onLeftScale(spec.annotations, leftScale, rightScale) },
    tokens,
    frame,
    plot,
    x: xModel,
    y: { field: baseY.field, scale: leftScale, baseline: leftBaseline, pixel: (v) => leftScale.map(toNumber(v)) },
    series: [],
    seriesField: undefined,
    stacked: false,
    orientation: 'vertical',
    project: (c, v) => ({ x: c, y: v }),
    xTicks,
    yTicks: leftTicks,
    colorOf: () => '',
    sketch,
  };
}

/**
 * `source` is the chart's unfiltered rows (see RenderContext.sourceData), which
 * keep series colors stable while `spec.data` is filtered.
 */
export function buildComboModel(spec: ComboSpec, tokens: ThemeTokens, opts: BuildOptions, source: readonly Datum[] = spec.data ?? []): ComboModel {
  const data = spec.data ?? [];
  const xField = spec.encoding.x.field;
  const xType: FieldType =
    spec.encoding.x.type ?? (data.length ? inferType(data, xField) : 'nominal');
  const xKind = comboXKind(spec, xType);
  const sketch = resolveSketch(spec);
  const { leftLayers, rightLayers } = splitComboLayers(spec);
  const colorOf = layerColors(spec, tokens, source);
  const prefixed = spec.layers.filter(splitField).length > 1;
  const series = spec.layers.map((layer, i) => layerSeries(layer, i, data, colorOf, prefixed));
  const legendItems = series.flatMap((group, i): LegendItem[] =>
    group.map(({ label, color }) => ({ label, color, symbol: symbolFor(spec.layers[i].mark) })));
  const { y: yAxis = {}, y2: y2Axis = {} } = spec.axes ?? {};
  const leftTickCount = yAxis.ticks ?? 6;
  const resolveLeft = (fits?: TicksFit): AxisResolution => resolveYAxis(leftLayers, data, xField, yAxis.format, leftTickCount, yAxis.tickValues, choosesTicks(yAxis) ? fits : undefined);
  const resolveRight = (fits?: TicksFit): AxisResolution | null => rightLayers.length
    ? resolveYAxis(rightLayers, data, xField, y2Axis.format, y2Axis.ticks ?? leftTickCount, y2Axis.tickValues, choosesTicks(y2Axis) && yAxis.ticks === undefined ? fits : undefined)
    : null;
  let leftRes = resolveLeft();
  let rightRes = resolveRight();
  const leftTitle = yAxis.title ?? (leftLayers.length === 1 ? layerName(leftLayers[0]) : undefined);
  const rightTitle = y2Axis.title ?? (rightLayers.length === 1 ? layerName(rightLayers[0]) : undefined);
  const xResolution = resolveComboX(spec, data, xKind, xField, xType);
  const frameWith = (): ReturnType<typeof resolveComboFrame> => resolveComboFrame(spec, tokens,
    comboFrameInput(spec, tokens, opts, legendItems, xResolution.xLabels, xResolution.categories, leftRes, rightRes, leftTitle, rightTitle),
    xResolution.categories, xResolution.xLabels);
  let { frame, wrappedXLabels } = frameWith();
  const fits = fitsUpright(frame.plot.height, tokens);
  if ([leftRes, rightRes].some((axis) => axis && !fits(axis.places, axis.labels))) {
    [leftRes, rightRes] = [resolveLeft(fits), resolveRight(fits)];
    ({ frame, wrappedXLabels } = frameWith());
  }
  const plot = frame.plot;
  const { leftScale, rightScale, leftBaseline, rightBaseline } = makeComboScales(plot, leftRes, rightRes);
  const xModel = comboXModel(spec, xField, xType, xKind, plot, xResolution);
  const { xTicks, leftTicks, rightTicks } = comboTicks(xModel, xResolution, leftRes, rightRes, leftScale, rightScale);
  const layers = buildComboLayers({
    spec,
    tokens,
    frame,
    plot,
    xModel,
    xTicks,
    leftTicks,
    rightTicks,
    leftScale,
    rightScale,
    leftBaseline,
    rightBaseline,
    seriesOf: (i) => series[i],
    sketch,
  });
  const base = buildComboBase({
    spec,
    tokens,
    data,
    frame,
    plot,
    xModel,
    xTicks,
    leftTicks,
    leftScale,
    leftBaseline,
    leftLayers,
    leftTitle,
    leftFormat: yAxis.format ?? leftLayers[0]?.encoding.y.format,
    rightScale,
    sketch,
  });

  return {
    spec,
    tokens,
    frame,
    plot,
    x: xModel,
    xTicks,
    wrappedXLabels,
    left: { show: yAxis.show !== false, ticks: leftTicks, title: leftTitle },
    right: rightRes
      ? { show: y2Axis.show !== false, labels: y2Axis.labels !== false, grid: y2Axis.grid === true, ticks: rightTicks, title: rightTitle }
      : undefined,
    layers,
    legendItems,
    base,
    sketch,
  };
}
