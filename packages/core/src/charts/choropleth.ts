import { withAlpha } from '../color';
import type { InteractionModel } from '../interaction/types';
import type { Surface } from '../render/surface';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import type { ChartSpec, ChoroplethSpec, GeoFeature } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, Size } from '../types';
import { accessor, toKey, toNumber } from '../util/data';
import { dataBoundary } from './boundary';
import { drawTitleBlock } from './chrome';
import { rowAlpha } from './emphasis';
import type { RenderContext } from './index';
import { categoryColors, colorsByCategory, valueColors, type MapColors } from './mapColors';
import { mapView, MAX_ANIMATED_VERTICES, paintShape, shapeAt, sketchBorders, traceBorders, type MapShape } from './mapGeometry';
import { colorLegendTitle } from './colorRamp';
import { drawMapLegend, legendVisible } from './mapLegend';
import { lerp, mixFill, morphInput, morphKeyed, stashHeavyFrame, stashMorphFrame, type MorphPlan, type RampStop } from './morphFrame';
import { drawNoData } from './noData';
import { word } from '../format';

/** A feature of the map and the data row that joined it, if any. */
interface Region {
  key: string;
  name: string;
  row?: Datum;
}

/** A region as drawn, keyed by its feature so an update can recolor it from the one on screen. */
interface RegionMark {
  key: string;
  shape: MapShape;
  fill: string;
  /** Where a region's value sits on the color ramp (steps, categories and no-data regions have none). */
  ramp?: RampStop;
  /** The row the fill stands for; undefined for a region without data. */
  row?: Datum;
  /** Highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for regions arriving or leaving mid-morph. */
  alpha: number;
}

function featureKey(feature: GeoFeature, featureId: string | undefined): string {
  if (featureId) {
    if (featureId === 'id' && feature.id != null) return toKey(feature.id);
    const v = feature.properties?.[featureId];
    if (v != null) return toKey(v);
    return '';
  }
  if (feature.id != null) return toKey(feature.id);
  const props = feature.properties ?? {};
  if (props.id != null) return toKey(props.id);
  if (props.name != null) return toKey(props.name);
  return '';
}

function featureName(feature: GeoFeature, key: string): string {
  const props = feature.properties ?? {};
  if (typeof props.name === 'string') return props.name;
  return key;
}

/** Every feature with the last row that names it and has something to color it by. */
function joinRegions(spec: ChoroplethSpec, categorical: boolean): Region[] {
  const readKey = accessor(spec.encoding.key.field);
  const readColor = accessor(spec.encoding.color.field);
  const rowByKey = new Map<string, Datum>();
  for (const row of spec.data ?? []) {
    const key = toKey(readKey(row));
    const color = readColor(row);
    if (key !== '' && (categorical ? toKey(color) !== '' : Number.isFinite(toNumber(color)))) rowByKey.set(key, row);
  }
  return (spec.geo.features as (GeoFeature | null)[]).map((feature) => {
    if (!feature || typeof feature !== 'object') return { key: '', name: '' };
    const key = featureKey(feature, spec.featureId);
    return { key, name: featureName(feature, key), row: rowByKey.get(key) };
  });
}

// Regions keep their final geometry (data updates don't move the map); only
// their fills travel between the two color scales.
const CHOROPLETH_MORPH: MorphPlan<RegionMark> = {
  lerp: (a, b, t) => ({ ...b, ...mixFill(a, b, t), emph: lerp(a.emph, b.emph, t), alpha: lerp(a.alpha, b.alpha, t) }),
  enter: (b, t) => ({ ...b, alpha: t }),
  exit: (a, t) => ({ ...a, alpha: a.alpha * (1 - t) }),
};

/** Paint the regions, recording the ones that stand for data. */
function paintRegions(surface: Surface, tokens: ThemeTokens, regions: readonly RegionMark[], pen: RoughPen | null): void {
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.setLineDash([]);
  for (const { shape, fill, row, emph, alpha: fade } of regions) {
    const alpha = emph * fade;
    const boundary = dataBoundary(tokens, alpha);
    ctx.fillStyle = fill;
    ctx.strokeStyle = boundary.color;
    ctx.lineWidth = boundary.width;
    const setAlpha = (value: number) => (): void => {
      ctx.globalAlpha = value;
    };
    paintShape(ctx, shape, setAlpha(alpha), pen ? () => false : setAlpha(boundary.opacity));
    if (pen) {
      // Hand-drawn region outlines: the rough offset auto-scales with segment
      // length, so fine coastline detail stays crisp while broad borders wobble.
      ctx.globalAlpha = boundary.opacity;
      sketchBorders(pen, shape, { stroke: boundary.color, strokeWidth: boundary.width });
    }
    if (row && shape.bounds) {
      const { x, y, width, height } = shape.bounds;
      surface.evidence?.mark('region', x, y, width, height, fill, alpha, undefined, 1, undefined, alpha < 1, boundary);
    }
  }
  ctx.restore();
}

/** No map to draw: regions on screen fade out, and a later update fades its regions in. */
function drawLeavingRegions(surface: Surface, tokens: ThemeTokens, context?: RenderContext): void {
  const morph = morphInput<RegionMark[]>(context);
  const leaving = morph ? morphKeyed(morph.from, [], morph.t, CHOROPLETH_MORPH).exits : [];
  stashMorphFrame(surface, 'choropleth', leaving);
  if (leaving.length) paintRegions(surface, tokens, leaving, null);
}

function buildInteraction(
  spec: ChoroplethSpec,
  tokens: ThemeTokens,
  mapRect: Rect,
  regions: readonly Region[],
  marks: readonly RegionMark[],
  colors: MapColors,
): InteractionModel {
  const { key, color } = spec.encoding;
  const readKey = accessor(key.field);
  const shapes = marks.map((mark) => mark.shape);
  return {
    region: mapRect,
    hitTest: (px, py) => {
      const i = shapeAt(shapes, px, py);
      if (i < 0) return null;
      const { fill, row, shape } = marks[i];
      return {
        key: `${i}`,
        anchorX: px,
        anchorY: py,
        content: {
          title: regions[i].name,
          rows: [{ swatch: fill, label: color.title ?? color.field, value: row ? colors.textOf(row) : word('No data') }],
        },
        draw: (ictx) => {
          ictx.save();
          ictx.lineJoin = 'round';
          ictx.strokeStyle = tokens.color.text;
          ictx.lineWidth = 1.5;
          ictx.beginPath();
          traceBorders(ictx, shape);
          ictx.stroke();
          ictx.restore();
        },
      };
    },
    pick: (px, py) => {
      const i = shapeAt(shapes, px, py);
      if (i < 0) return null;
      const { row } = regions[i];
      return { kind: 'point', fields: [key.field], tuples: [[row ? readKey(row) : regions[i].key]] };
    },
  };
}

export function drawChoropleth(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('rows');
  surface.evidence?.data(0);
  const choropleth = spec as ChoroplethSpec;
  const content = drawTitleBlock(surface, tokens, size, choropleth.title, choropleth.padding);
  const view = content.width > 0 && content.height > 0 ? mapView(choropleth.geo, choropleth.projection ?? 'mercator') : null;
  if (!view) {
    drawLeavingRegions(surface, tokens, context);
    drawNoData(surface, tokens, content);
    return;
  }

  const source = context?.sourceData ?? choropleth.data ?? [];
  const categorical = colorsByCategory(choropleth, source);
  const regions = joinRegions(choropleth, categorical);
  const onMap = regions.flatMap((region, i) => (region.row && view.drawable[i] ? [region.row] : []));
  const colors = categorical ? categoryColors(choropleth, tokens, onMap, source) : valueColors(choropleth, tokens, onMap);
  const fills = regions.map(({ row }) => (row ? colors.fillOf(row) : null));
  const noDataFill = withAlpha(tokens.color.textMuted, 0.14);
  const gaps = fills.some((fill, i) => fill === null && view.drawable[i]);

  // The legend reserves its space before the map is fitted into what remains.
  const mapRect = colors.key && legendVisible(choropleth.legend)
    ? drawMapLegend(surface, tokens, content, { key: colors.key, legend: choropleth.legend, title: colorLegendTitle(choropleth, choropleth.encoding.color), bounds: view.bounds, noData: gaps ? noDataFill : undefined })
    : content;
  const { shapes, vertices } = view.fit(mapRect);
  const keyField = choropleth.encoding.key.field;
  const marks = regions.map((region, i): RegionMark => ({
    key: region.key,
    shape: shapes[i],
    fill: fills[i]?.fill ?? noDataFill,
    ramp: fills[i]?.ramp,
    row: fills[i] ? region.row : undefined,
    emph: rowAlpha(context?.emphasis, region.row ?? { [keyField]: region.key }),
    alpha: 1,
  }));
  // Update morph: regions recolor from the ones on screen, regions entering or
  // leaving the map fade, and a changed highlight fades rather than snapping.
  // The legend is the final frame's.
  const morph = morphInput<RegionMark[]>(context);
  const moved = morph && morphKeyed(morph.from, marks, morph.t, CHOROPLETH_MORPH);
  const frame = moved ? [...moved.exits, ...moved.items] : marks;
  if (vertices > MAX_ANIMATED_VERTICES) stashHeavyFrame(surface, 'choropleth');
  else stashMorphFrame(surface, 'choropleth', frame);
  const sketch = resolveSketch(spec);
  paintRegions(surface, tokens, frame, sketch ? new RoughPen(surface.marks.ctx, sketch) : null);
  surface.evidence?.data(new Set(marks.flatMap((mark) => (mark.row && mark.shape.bounds ? [mark.row] : []))).size);

  return buildInteraction(choropleth, tokens, mapRect, regions, marks, colors);
}
