import { rgbaToCss, sequential, sequentialColorScale, withAlpha } from '../color';
import { formatValue } from '../format';
import type { Surface } from '../render/surface';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import type {
  ChartSpec,
  ChoroplethSpec,
  GeoFeature,
  GeoPosition,
  MapProjection,
} from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, Size } from '../types';
import { accessor, toKey, toNumber } from '../util/data';
import type { InteractionModel } from '../interaction/types';
import { drawTitleBlock } from './chrome';
import type { RenderContext } from './index';
import { rowAlpha } from './emphasis';
import { dataBoundary } from './boundary';
import { drawNoData } from './noData';
import { drawColorRampLegend } from './colorRamp';

type Ring = GeoPosition[];

interface ProjectedFeature {
  key: string;
  rawKey: unknown;
  name: string;
  value: number | null;
  row?: Datum;
  /** Polygons in projected (pre-fit) space; each polygon is a list of rings. */
  polys: Ring[][];
}

interface ScreenFeature {
  key: string;
  rawKey: unknown;
  name: string;
  value: number | null;
  row?: Datum;
  color: string;
  /** Polygons in screen space; each polygon is a list of rings of [x, y]. */
  polys: number[][][][];
  cx: number;
  cy: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

interface ProjectedFeatures {
  projected: ProjectedFeature[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  vMin: number;
  vMax: number;
  flipY: boolean;
}

/**
 * Pick a central meridian so geometry that straddles the ±180° antimeridian
 * (e.g. Alaska's Aleutian islands) doesn't blow the longitude span out to ~360°.
 * We find the widest empty longitude gap and center the map on its antipode.
 */
function centralMeridian(features: GeoFeature[]): number {
  const lons: number[] = [];
  for (const feature of features) {
    for (const polygon of polygonsOf(feature)) {
      for (const ring of polygon) {
        for (const pos of ring) {
          if (Number.isFinite(pos[0])) lons.push(pos[0]);
        }
      }
    }
  }
  if (lons.length === 0) return 0;
  lons.sort((a, b) => a - b);
  // Widest gap, including the wrap-around from the last point back to the first.
  let gapStart = lons[lons.length - 1];
  let gapEnd = lons[0] + 360;
  let maxGap = gapEnd - gapStart;
  for (let i = 1; i < lons.length; i += 1) {
    const g = lons[i] - lons[i - 1];
    if (g > maxGap) {
      maxGap = g;
      gapStart = lons[i - 1];
      gapEnd = lons[i];
    }
  }
  // Data is centered opposite the empty gap.
  return (gapStart + gapEnd) / 2 + 180;
}

function projector(kind: MapProjection, lon0: number): (pos: GeoPosition) => [number, number] {
  if (kind === 'identity') {
    return ([x, y]) => [x, y];
  }
  const wrapLon = (lon: number): number => {
    let d = lon - lon0;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    return lon0 + d;
  };
  if (kind === 'equirectangular') {
    return ([lon, lat]) => [wrapLon(lon), lat];
  }
  // Web Mercator (north-up); latitude clamped to the standard cutoff.
  return ([lon, lat]) => {
    const phi = (clamp(lat, -85.0511, 85.0511) * Math.PI) / 180;
    return [wrapLon(lon), (Math.log(Math.tan(Math.PI / 4 + phi / 2)) * 180) / Math.PI];
  };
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

function polygonsOf(feature: GeoFeature): Ring[][] {
  const geom = feature.geometry;
  if (!geom) return [];
  if (geom.type === 'Polygon') return [geom.coordinates];
  if (geom.type === 'MultiPolygon') return geom.coordinates;
  return [];
}

function pointInRing(x: number, y: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function joinedRows(spec: ChoroplethSpec): {
  readKey: (row: Datum) => unknown;
  valueByKey: Map<string, number>;
  rowByKey: Map<string, Datum>;
} {
  const readKey = accessor(spec.encoding.key.field);
  const readColor = accessor(spec.encoding.color.field);
  const valueByKey = new Map<string, number>();
  const rowByKey = new Map<string, Datum>();
  for (const row of spec.data ?? []) {
    const datum = row as Datum;
    const k = toKey(readKey(datum));
    const v = toNumber(readColor(datum));
    if (k !== '' && Number.isFinite(v)) {
      valueByKey.set(k, v);
      rowByKey.set(k, datum);
    }
  }
  return { readKey, valueByKey, rowByKey };
}

function projectFeatures(
  spec: ChoroplethSpec,
  features: GeoFeature[],
  joined: ReturnType<typeof joinedRows>,
): ProjectedFeatures {
  const projection = spec.projection ?? 'mercator';
  const project = projector(projection, projection === 'identity' ? 0 : centralMeridian(features));
  const projected: ProjectedFeature[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;

  for (const feature of features) {
    const key = featureKey(feature, spec.featureId);
    const value = joined.valueByKey.has(key) ? joined.valueByKey.get(key)! : null;
    const row = joined.rowByKey.get(key);
    if (value != null) {
      if (value < vMin) vMin = value;
      if (value > vMax) vMax = value;
    }
    const polys: Ring[][] = [];
    for (const polygon of polygonsOf(feature)) {
      const rings: Ring[] = [];
      for (const ring of polygon) {
        const pr: Ring = [];
        for (const pos of ring) {
          const [x, y] = project(pos);
          if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          pr.push([x, y]);
        }
        if (pr.length >= 3) rings.push(pr);
      }
      if (rings.length) polys.push(rings);
    }
    projected.push({
      key,
      rawKey: row ? joined.readKey(row) : key,
      name: featureName(feature, key),
      value,
      row,
      polys,
    });
  }

  return { projected, minX, maxX, minY, maxY, vMin, vMax, flipY: projection !== 'identity' };
}

function screenFeatures(
  projected: readonly ProjectedFeature[],
  bounds: Pick<ProjectedFeatures, 'minX' | 'maxX' | 'minY' | 'maxY' | 'flipY'>,
  mapRect: Rect,
  colorOf: (value: number | null) => string,
): ScreenFeature[] {
  const spanX = bounds.maxX - bounds.minX;
  const spanY = bounds.maxY - bounds.minY;
  const scale = Math.min(mapRect.width / spanX, mapRect.height / spanY);
  const drawW = spanX * scale;
  const drawH = spanY * scale;
  const offsetX = mapRect.x + (mapRect.width - drawW) / 2;
  const offsetY = mapRect.y + (mapRect.height - drawH) / 2;
  const sx = (x: number): number => offsetX + (x - bounds.minX) * scale;
  const sy = (y: number): number =>
    bounds.flipY ? offsetY + (bounds.maxY - y) * scale : offsetY + (y - bounds.minY) * scale;

  return projected.map((pf) => {
    let cx = 0;
    let cy = 0;
    let count = 0;
    const polys = pf.polys.map((polygon) =>
      polygon.map((ring) =>
        ring.map(([x, y]) => {
          const px = sx(x);
          const py = sy(y);
          cx += px;
          cy += py;
          count += 1;
          return [px, py];
        }),
      ),
    );
    return {
      key: pf.key,
      rawKey: pf.rawKey,
      name: pf.name,
      value: pf.value,
      row: pf.row,
      color: colorOf(pf.value),
      polys,
      cx: count ? cx / count : 0,
      cy: count ? cy / count : 0,
    };
  });
}

function featureBounds(feature: ScreenFeature): Rect | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const polygon of feature.polys)
    for (const ring of polygon)
      for (const [x, y] of ring) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
  return left === Infinity ? null : { x: left, y: top, width: right - left, height: bottom - top };
}

function paintChoroplethRegions(
  surface: Surface,
  spec: ChoroplethSpec,
  tokens: ThemeTokens,
  screen: readonly ScreenFeature[],
  emphasis: RenderContext['emphasis'] | null,
  pen: RoughPen | null,
): number {
  const ctx = surface.marks.ctx;
  const representedRows = new Set<Datum>();
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.setLineDash([]);
  for (const f of screen) {
    const alpha = rowAlpha(emphasis, f.row ?? { [spec.encoding.key.field]: f.key });
    const boundary = dataBoundary(tokens, alpha);
    ctx.strokeStyle = boundary.color;
    ctx.lineWidth = boundary.width;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = f.color;
    for (const polygon of f.polys) {
      ctx.beginPath();
      for (const ring of polygon) {
        ring.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.closePath();
      }
      ctx.fill('evenodd');
      if (!pen) {
        ctx.globalAlpha = boundary.opacity;
        ctx.stroke();
        ctx.globalAlpha = alpha;
      }
    }
    // Hand-drawn region outlines: the rough offset auto-scales with segment
    // length, so fine coastline detail stays crisp while broad borders wobble.
    if (pen) drawRoughOutlines(ctx, pen, f, boundary);
    const bounds = f.value == null ? null : featureBounds(f);
    if (bounds) {
      surface.evidence?.mark(
        'region',
        bounds.x,
        bounds.y,
        bounds.width,
        bounds.height,
        f.color,
        alpha,
        undefined,
        1,
        undefined,
        alpha < 1,
        boundary,
      );
      if (f.row) representedRows.add(f.row);
    }
    ctx.globalAlpha = 1;
  }
  ctx.restore();
  return representedRows.size;
}

function drawRoughOutlines(
  ctx: CanvasRenderingContext2D,
  pen: RoughPen,
  feature: ScreenFeature,
  boundary: ReturnType<typeof dataBoundary>,
): void {
  ctx.globalAlpha = boundary.opacity;
  for (const polygon of feature.polys) {
    for (const ring of polygon) {
      pen.polygon(
        ring.map(([x, y]) => ({ x, y })),
        { stroke: boundary.color, strokeWidth: boundary.width },
      );
    }
  }
}

function containsFeature(feature: ScreenFeature, px: number, py: number): boolean {
  for (const polygon of feature.polys) {
    let inside = false;
    if (polygon.length && pointInRing(px, py, polygon[0])) {
      inside = true;
      for (let i = 1; i < polygon.length; i += 1) {
        if (pointInRing(px, py, polygon[i])) inside = false;
      }
      if (inside) return true;
    }
  }
  return false;
}

function buildChoroplethInteraction(
  spec: ChoroplethSpec,
  tokens: ThemeTokens,
  mapRect: Rect,
  screen: readonly ScreenFeature[],
): InteractionModel {
  const colorLabel = spec.encoding.color.title ?? spec.encoding.color.field;
  return {
    region: mapRect,
    hitTest: (px, py) => {
      const f = screen.find((feature) => containsFeature(feature, px, py));
      if (!f) return null;
      return {
        key: f.key,
        anchorX: px,
        anchorY: py,
        content: {
          title: f.name,
          rows: [
            {
              swatch: f.color,
              label: colorLabel,
              value: f.value == null ? 'no data' : formatValue(f.value, spec.encoding.color.format),
            },
          ],
        },
        draw: (ictx) => {
          ictx.save();
          ictx.lineJoin = 'round';
          ictx.strokeStyle = tokens.color.text;
          ictx.lineWidth = 1.5;
          for (const polygon of f.polys) {
            ictx.beginPath();
            for (const ring of polygon) {
              ring.forEach(([x, y], i) => (i === 0 ? ictx.moveTo(x, y) : ictx.lineTo(x, y)));
              ictx.closePath();
            }
            ictx.stroke();
          }
          ictx.restore();
        },
      };
    },
    pick: (px, py) => {
      const f = screen.find((feature) => containsFeature(feature, px, py));
      return f ? { kind: 'point', fields: [spec.encoding.key.field], tuples: [[f.rawKey]] } : null;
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
  const emphasis = context?.emphasis ?? null;
  const content = drawTitleBlock(surface, tokens, size, choropleth.title);
  const features = choropleth.geo?.features ?? [];
  if (features.length === 0 || content.width <= 0 || content.height <= 0) {
    drawNoData(surface, tokens, content);
    return;
  }

  const projected = projectFeatures(choropleth, features, joinedRows(choropleth));
  const spanX = projected.maxX - projected.minX;
  const spanY = projected.maxY - projected.minY;
  if (!(spanX > 0) || !(spanY > 0)) {
    drawNoData(surface, tokens, content);
    return;
  }

  const labelSize = tokens.font.size.small;
  const legendHeight = projected.vMax >= projected.vMin ? Math.ceil(labelSize + 26) : 0;
  const mapRect: Rect = {
    x: content.x,
    y: content.y,
    width: content.width,
    height: Math.max(10, content.height - legendHeight),
  };

  const hasValues = projected.vMax >= projected.vMin;
  const domain: [number, number] = hasValues ? [projected.vMin, projected.vMax] : [0, 1];
  const cscale = sequentialColorScale({
    domain,
    interpolator: sequential(choropleth.scheme ?? 'teal'),
  });
  const noDataFill = withAlpha(tokens.color.textMuted, 0.14);
  const screen = screenFeatures(
    projected.projected,
    projected,
    mapRect,
    (value) => (value == null ? noDataFill : rgbaToCss(cscale.map(value))),
  );
  const sketch = resolveSketch(spec);
  const pen = sketch ? new RoughPen(surface.marks.ctx, sketch) : null;
  const represented = paintChoroplethRegions(surface, choropleth, tokens, screen, emphasis, pen);
  surface.evidence?.data(represented);

  if (legendHeight > 0) {
    drawColorRampLegend(
      surface,
      tokens,
      {
        x: content.x,
        y: mapRect.y + mapRect.height + 4,
        width: content.width,
        height: legendHeight,
      },
      {
        domain,
        scheme: choropleth.scheme ?? 'teal',
        format: choropleth.encoding.color.format,
        widthRatio: 0.5,
        minWidth: 120,
        maxWidth: 240,
        path: '/encoding/color',
      },
    );
  }

  const tt = choropleth.tooltip;
  if (tt === false || (tt && typeof tt === 'object' && tt.show === false)) return;

  return buildChoroplethInteraction(choropleth, tokens, mapRect, screen);
}
