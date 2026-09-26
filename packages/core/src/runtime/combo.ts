/**
 * Combo / dual-axis model builder.
 *
 * A `combo` spec composes several cartesian layers (bar, line, area, scatter) over
 * a shared x axis, optionally split across a primary (left) and secondary (right)
 * y axis. This builder resolves one shared frame / plot / x-scale and, for every
 * layer, a fully-formed {@link CartesianModel} that the existing mark renderers
 * (`drawLine`, `drawBar`, …) consume unchanged. Two independent y-scales back the
 * left and right axes; bar layers are offset side-by-side so multiple bars group.
 *
 * The builder is deliberately self-contained (it reuses only the public scale /
 * tick / frame / color primitives) so the single-chart `buildCartesianModel` path
 * stays untouched.
 */

import type { Datum, FieldType, Rect } from '../types';
import type { ThemeTokens } from '../theme';
import type { ComboLayer, ComboMark, ComboSpec, FieldDef } from '../spec/types';
import { inferType, toDate, toKey, toNumber } from '../util/data';
import { ticks as numericTicks, timeTicks } from '../ticks';
import { bandScale, linearScale, logScale, pointScale, timeScale } from '../scales';
import { ordinalColorScale, rgbaToCss } from '../color';
import { formatNumber, formatValue, smartDate } from '../format';
import { computeFrame, NO_PADDING, type Frame, type LegendItem } from '../layout';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import type { Emphasis } from '../interaction/types';
import type { CartesianChartSpec, CartesianModel, Tick, XKind, XModel } from './cartesian';
import type { BuildOptions } from './cartesian';
import { fontString, measureText } from '../render/text';
import { categoryRecords, resolvePalette, type CategoryRecord } from './categories';
import { resolveContinuousDomain, unionExtentForFields } from './resolve';

export type ComboSide = 'left' | 'right';

export interface ComboLayerModel {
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
  right?: ComboAxisModel;
  layers: ComboLayerModel[];
  legendItems: LegendItem[];
  /** Primary-axis cartesian model reused for the axis underlay / overlay chrome. */
  base: CartesianModel;
  sketch: ResolvedSketch | null;
  emphasis?: Emphasis | null;
}

function wrapCategory(text: string, width: number, font: string, maxLines = 3): string[] | undefined {
  if (width <= 0) return undefined;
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
  return f ? formatValue(v, f) : formatNumber(v, ',');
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

interface AxisResolution {
  domain: [number, number];
  tickValues: number[];
  labels: string[];
  log: boolean;
  clamp: boolean;
  base: number;
}

function resolveYAxis(
  layers: ComboLayer[],
  data: Datum[],
  format: string | undefined,
  tickCount: number,
): AxisResolution {
  const baseLayer = layers.find((layer) => layer.encoding.y.scale) ?? layers[0];
  const scale = baseLayer?.encoding.y.scale;
  const raw = unionExtentForFields(layers, data) ?? [0, 1];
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
  });
  const domain = resolved.domain;
  const tickValues = resolved.tickValues;
  const labels = tickValues.map((v) => fmtTick(v, format));
  return { domain, tickValues, labels, log: resolved.log, clamp: scale?.clamp === true, base: scale?.base ?? 10 };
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
  const continuous =
    kind === 'time'
      ? timeScale({ domain, range, clamp: scaleCfg?.clamp === true })
      : scaleCfg?.type === 'log'
        ? logScale({ domain, range, base: scaleCfg.base ?? 10, clamp: scaleCfg.clamp === true })
        : linearScale({ domain, range, clamp: scaleCfg?.clamp === true });
  return {
    kind,
    field,
    type,
    continuous,
    bandwidth: 0,
    pixel: (value) => {
      const n = kind === 'time' ? toDate(value)?.getTime() : toNumber(value);
      return n == null || Number.isNaN(n) ? undefined : continuous.map(n);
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
  const enc = { x: spec.encoding.x, y: layer.encoding.y };
  const common = { data: spec.data, axes: spec.axes, sketch: spec.sketch };
  switch (layer.mark) {
    case 'bar':
      return { type: 'bar', encoding: enc, cornerRadius: layer.cornerRadius, ...common };
    case 'area':
      return { type: 'area', encoding: enc, curve: layer.curve, ...common };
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

export function buildComboModel(spec: ComboSpec, tokens: ThemeTokens, opts: BuildOptions): ComboModel {
  const data = spec.data ?? [];
  const xField = spec.encoding.x.field;
  const xType: FieldType =
    spec.encoding.x.type ?? (data.length ? inferType(data, xField) : 'nominal');
  const xKind = comboXKind(spec, xType);
  const sketch = resolveSketch(spec);

  // --- Split layers across axes (everything defaults to the left axis) ---
  let leftLayers = spec.layers.filter((l) => l.axis !== 'right');
  let rightLayers = spec.layers.filter((l) => l.axis === 'right');
  if (leftLayers.length === 0) {
    leftLayers = spec.layers;
    rightLayers = [];
  }

  // --- Per-layer colors (palette unless overridden) ---
  const keys = spec.layers.map((_, i) => String(i));
  const colorScale = ordinalColorScale({ domain: keys, palette: resolvePalette(spec.palette, tokens) });
  const layerColor = (i: number): string => spec.layers[i].color ?? rgbaToCss(colorScale.map(String(i)));

  // --- Y axes (pixel-independent domains + tick labels) ---
  const leftFormat = spec.axes?.y?.format ?? leftLayers[0]?.encoding.y.format;
  const rightFormat = rightLayers[0]?.encoding.y.format;
  const leftAxisCount = spec.axes?.y?.ticks ?? 6;
  const leftRes = resolveYAxis(leftLayers, data, leftFormat, leftAxisCount);
  const rightRes = rightLayers.length ? resolveYAxis(rightLayers, data, rightFormat, leftAxisCount) : null;

  const leftTitle = spec.axes?.y?.title ?? (leftLayers.length === 1 ? layerName(leftLayers[0]) : undefined);
  const rightTitle = rightLayers.length === 1 ? layerName(rightLayers[0]) : undefined;

  // --- X domain / categories + tick labels ---
  let categoryList: CategoryRecord[] | undefined;
  let categories: string[] | undefined;
  let xDomainNum: [number, number] | null = null;
  const xAxisCfg = spec.axes?.x ?? {};
  if (xKind === 'band' || xKind === 'point') {
    categoryList = categoryRecords(data, xField, Array.isArray(spec.encoding.x.scale?.domain) ? spec.encoding.x.scale.domain : undefined, spec.encoding.x.format ?? xAxisCfg.format);
    categories = categoryList.map((category) => category.key);
  } else if (xKind === 'time') {
    xDomainNum = resolveContinuousDomain({ data, field: xField, scale: spec.encoding.x.scale, tickCount: xAxisCfg.ticks ?? 7, temporal: true }).domain;
  } else {
    xDomainNum = resolveContinuousDomain({ data, field: xField, scale: spec.encoding.x.scale, tickCount: xAxisCfg.ticks ?? 8 }).domain;
  }

  let xTickValues: Array<number | string>;
  let xLabels: string[];
  if (categories) {
    xTickValues = categories;
    xLabels = categoryList?.map((category) => category.label) ?? categories.slice();
  } else if (xKind === 'time') {
    const xt = timeTicks(xDomainNum![0], xDomainNum![1], xAxisCfg.ticks ?? 7);
    const stepMs = xt.length > 1 ? xt[1] - xt[0] : 0;
    xTickValues = xt;
    xLabels = xt.map((v) => (spec.encoding.x.format ? formatValue(v, spec.encoding.x.format) : smartDate(v, stepMs)));
  } else {
    const xt = numericTicks(xDomainNum![0], xDomainNum![1], xAxisCfg.ticks ?? 8);
    xTickValues = xt;
    xLabels = xt.map((v) => fmtTick(v, spec.encoding.x.format ?? xAxisCfg.format));
  }

  // --- Legend (one entry per layer) ---
  const legendItems: LegendItem[] = spec.layers.map((l, i) => ({
    label: layerName(l),
    color: layerColor(i),
    symbol: symbolFor(l.mark),
  }));
  const legendShow =
    spec.legend === false
      ? false
      : typeof spec.legend === 'object' && spec.legend.show !== undefined
        ? spec.legend.show
        : spec.layers.length > 1;
  const legendPosition =
    (typeof spec.legend === 'object' && spec.legend.position) || (legendItems.length > 8 ? 'right' : 'top');

  // --- Frame (reserve title / legend / both y gutters / x axis) ---
  const xShow = xAxisCfg.show !== false;
  const yShow = spec.axes?.y?.show !== false;
  const padding = { ...NO_PADDING, ...spec.padding };
  const titleInput =
    typeof spec.title === 'string'
      ? { text: spec.title }
      : spec.title
        ? { text: spec.title.text, subtitle: spec.title.subtitle }
        : undefined;

  const frameInput = {
    width: opts.width,
    height: opts.height,
    padding,
    font: tokens.font,
    title: titleInput,
    legend: legendShow && legendItems.length > 1 ? { items: legendItems, position: legendPosition } : undefined,
    xAxis: { show: xShow, labels: xAxisCfg.labels === false ? [] : xLabels,
      title: xAxisCfg.title ?? spec.encoding.x.title, edgeAnchored: !categories, labelAngle: xAxisCfg.labelAngle },
    yAxis: { show: yShow, labels: leftRes.labels, title: leftTitle },
    y2Axis: rightRes ? { show: true, labels: rightRes.labels, title: rightTitle } : undefined,
  };
  let frame = computeFrame(frameInput);
  let wrappedXLabels: string[][] | undefined;
  if (categories && xShow && xAxisCfg.labels !== false && xAxisCfg.labelAngle === undefined && xLabels.length) {
    const font = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
    const width = Math.max(0, frame.plot.width / xLabels.length - 8);
    const wrapped = xLabels.map((label) => wrapCategory(label, width, font));
    if (wrapped.every((lines) => lines !== undefined) && wrapped.some((lines) => lines!.length > 1)) {
      const lines = wrapped as string[][];
      const count = lines.reduce((max, parts) => Math.max(max, parts.length), 1);
      const extra = (count - 1) * Math.ceil(tokens.font.size.small * 1.2 + 2);
      const candidate = computeFrame({
        ...frameInput,
        padding: { ...padding, bottom: padding.bottom + extra },
        xAxis: { ...frameInput.xAxis, labels: lines.map((parts) => parts.reduce((a, b) => a.length > b.length ? a : b, '')), labelAngle: 0 },
      });
      const candidateWidth = Math.max(0, candidate.plot.width / xLabels.length - 8);
      if (candidate.plot.height >= 24 && candidate.dropped.length <= frame.dropped.length &&
        lines.every((parts) => parts.every((part) => measureText(part, font).width <= candidateWidth))) {
        frame = candidate;
        wrappedXLabels = lines;
      }
    }
  }
  if (!wrappedXLabels && categories && xShow && xAxisCfg.labels !== false && xAxisCfg.labelAngle === undefined && frame.xLabelAngle === 0) {
    const font = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
    const widest = xLabels.reduce((width, label) => Math.max(width, measureText(label, font).width), 0);
    if (xLabels.length > 1 && frame.plot.width / xLabels.length < widest + 8) {
      frame = computeFrame({ ...frameInput, xAxis: { ...frameInput.xAxis, labelAngle: 45 } });
    }
  }
  const plot = frame.plot;

  // --- Scales with final pixel ranges ---
  const yRange: [number, number] = [plot.y + plot.height, plot.y];
  const leftScale = leftRes.log
    ? logScale({ domain: leftRes.domain, range: yRange, base: leftRes.base, clamp: leftRes.clamp })
    : linearScale({ domain: leftRes.domain, range: yRange, clamp: leftRes.clamp });
  const rightScale = rightRes
    ? rightRes.log
      ? logScale({ domain: rightRes.domain, range: yRange, base: rightRes.base, clamp: rightRes.clamp })
      : linearScale({ domain: rightRes.domain, range: yRange, clamp: rightRes.clamp })
    : null;
  const clampPx = (v: number): number =>
    v < plot.y ? plot.y : v > plot.y + plot.height ? plot.y + plot.height : v;
  const leftBaseline = clampPx(leftScale.map(0));
  const rightBaseline = rightScale ? clampPx(rightScale.map(0)) : leftBaseline;

  const xModel = buildXModel(
    xKind,
    xField,
    xType,
    categories,
    xDomainNum,
    [plot.x, plot.x + plot.width],
    0.2,
    spec.encoding.x.scale,
  );

  const xTicks: Tick[] = xTickValues
    .map((v, i) => {
      const pos = categories ? xModel.pixel(v) : xModel.pixel(typeof v === 'number' ? v : Number(v));
      return pos == null ? null : { value: v, pos, label: xLabels[i] };
    })
    .filter((t): t is Tick => t !== null);

  const leftTicks: Tick[] = leftRes.tickValues.map((v, i) => ({
    value: v,
    pos: leftScale.map(v),
    label: leftRes.labels[i],
  }));
  const rightTicks: Tick[] = rightRes
    ? rightRes.tickValues.map((v, i) => ({ value: v, pos: rightScale!.map(v), label: rightRes.labels[i] }))
    : [];

  // --- Per-layer cartesian models (consumed by the existing mark renderers) ---
  const barLayers = spec.layers.filter((l) => l.mark === 'bar');
  const barCount = barLayers.length;
  const layers: ComboLayerModel[] = spec.layers.map((layer, i) => {
    const side: ComboSide = layer.axis === 'right' && rightScale ? 'right' : 'left';
    const scale = side === 'right' ? rightScale! : leftScale;
    const baseline = side === 'right' ? rightBaseline : leftBaseline;
    const yField = layer.encoding.y.field;
    const color = layerColor(i);
    const name = layerName(layer);
    const layerX =
      layer.mark === 'bar' ? groupedBarX(xModel, barLayers.indexOf(layer), barCount) : xModel;
    const sideTicks = side === 'right' ? rightTicks : leftTicks;
    const model: CartesianModel = {
      spec: syntheticLayerSpec(spec, layer),
      tokens,
      frame,
      plot,
      x: layerX,
      y: { field: yField, scale, baseline, pixel: (v) => scale.map(toNumber(v)) },
      series: [{ key: '', label: name, color, value: name, rows: data }],
      seriesField: undefined,
      stacked: false,
      orientation: 'vertical',
      project: (c, v) => ({ x: c, y: v }),
      xTicks,
      yTicks: sideTicks,
      colorOf: () => color,
      sketch,
    };
    return { mark: layer.mark, side, color, name, model };
  });

  // --- Base model: drives the shared axis underlay / overlay chrome (left axis) ---
  const baseY: FieldDef = { ...(leftLayers[0]?.encoding.y ?? { field: '' }), title: leftTitle, format: leftFormat };
  const baseSpec: CartesianChartSpec = {
    type: 'line',
    data,
    encoding: { x: spec.encoding.x, y: baseY },
    axes: spec.axes,
    title: spec.title,
    legend: spec.legend,
    padding: spec.padding,
  };
  const base: CartesianModel = {
    spec: baseSpec,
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

  return {
    spec,
    tokens,
    frame,
    plot,
    x: xModel,
    xTicks,
    wrappedXLabels,
    left: { show: yShow, ticks: leftTicks, title: leftTitle },
    right: rightRes ? { show: true, ticks: rightTicks, title: rightTitle } : undefined,
    layers,
    legendItems,
    base,
    sketch,
  };
}
