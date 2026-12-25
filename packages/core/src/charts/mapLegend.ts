/**
 * Legends of the geographic charts: where a legend goes around a map, and the
 * color key of a choropleth — a ramp or a row of steps, with a "No data" chip
 * when the map has regions without a value.
 */

import type { Surface } from '../render/surface';
import { fontString, measureText, widestText } from '../render/text';
import type { LegendConfig, LegendPosition } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Rect } from '../types';
import { addOverlayText, drawCategoricalLegend, legendTitle } from './chrome';
import { fillRamp, readableWithin } from './colorRamp';
import type { ProjectedBounds } from './geo';
import type { MapKey } from './mapColors';
import { word } from '../format';

const BAR_HEIGHT = 10;
/** Clear space between the bar and the "No data" chip. */
const CHIP_GAP = 16;
const CHIP_LABEL_GAP = 6;
/** Clear space between the title and the bar. */
const TITLE_GAP = 10;

export function legendVisible(legend: LegendConfig | boolean | undefined): boolean {
  if (legend === false) return false;
  return !(legend && typeof legend === 'object' && legend.show === false);
}

/**
 * Where a categorical legend goes: as requested, else into the margin the map
 * leaves anyway — beside a tall map, below a wide one.
 */
function legendPosition(legend: LegendConfig | boolean | undefined, area: Rect, bounds: ProjectedBounds | null): LegendPosition {
  const requested = legend && typeof legend === 'object' ? legend.position : undefined;
  if (requested === 'top' || requested === 'right' || requested === 'bottom' || requested === 'left') return requested;
  if (!(area.width > 0) || !(area.height > 0)) return 'bottom';
  const spanX = bounds ? bounds.maxX - bounds.minX : 0;
  const spanY = bounds ? bounds.maxY - bounds.minY : 0;
  const mapAspect = spanX > 0 && spanY > 0 ? spanX / spanY : 1.5;
  return mapAspect > area.width / area.height ? 'bottom' : 'right';
}

export interface MapLegendOptions {
  key: MapKey;
  legend: LegendConfig | boolean | undefined;
  /** What the colors stand for. */
  title?: string;
  /** Projected bounds of the map, whose shape decides where a categorical legend fits. */
  bounds: ProjectedBounds | null;
  /** Fill of marks without a value, when the map has any. */
  noData?: string;
}

/** Draw a map's legend along the edge of `content`; returns the room left for the map. */
export function drawMapLegend(surface: Surface, tokens: ThemeTokens, content: Rect, options: MapLegendOptions): Rect {
  const { key, legend, title, bounds, noData } = options;
  if (key.kind === 'categories') {
    const entries = noData ? [...key.entries, { ...key.entries[0], label: word('No data'), color: noData }] : key.entries;
    return drawCategoricalLegend(surface, tokens, content, entries, legendPosition(legend, content, bounds), legendTitle(legend));
  }
  const { small } = tokens.font.size;
  const beside = title ? Math.ceil(measureText(title, fontString(small, tokens.font.family, tokens.font.weight.normal)).width) + TITLE_GAP : 0;
  // Next to the bar where that leaves it enough room, else above it.
  const above = beside > content.width * 0.35;
  const height = Math.ceil(small + 26) + (title && above ? Math.round(small * 1.4) : 0);
  const map = { ...content, height: Math.max(10, content.height - height) };
  const onTop = typeof legend === 'object' && legend.position === 'top';
  if (onTop) map.y += height;
  const y = onTop ? content.y : map.y + map.height + 4;
  drawColorKey(surface, tokens, { x: content.x, y, width: content.width, height }, { key, title, beside: above ? 0 : beside, noData });
  return map;
}

interface ColorKeyOptions {
  key: Exclude<MapKey, { kind: 'categories' }>;
  title?: string;
  /** Room the title takes next to the bar; 0 puts it above. */
  beside: number;
  noData?: string;
}

/** Draw the color key — title, bar, labels, "No data" chip — centered in `rect`. */
function drawColorKey(surface: Surface, tokens: ThemeTokens, rect: Rect, options: ColorKeyOptions): void {
  if (rect.width <= 0 || rect.height <= 0) return;
  const { key, title, beside, noData } = options;
  const size = tokens.font.size.small;
  const font = fontString(size, tokens.font.family, tokens.font.weight.normal);
  const path = '/encoding/color';
  const text = { color: tokens.color.textMuted, size, role: 'legend' as const, path };
  let top = rect.y;
  if (title && !beside) {
    addOverlayText(surface, tokens, { ...text, left: rect.x, top: top + 2, width: rect.width, text: title, color: tokens.color.text, align: 'center' });
    top += Math.round(size * 1.4);
  }

  const chipText = word('No data');
  const chipWidth = noData ? BAR_HEIGHT + CHIP_LABEL_GAP + Math.ceil(measureText(chipText, font).width) : 0;
  const room = rect.width - beside - (noData ? CHIP_GAP + chipWidth : 0);
  // The chip gives way before the bar gets too short to read.
  const chip = noData && room >= 80 ? noData : null;
  if (noData && !chip) surface.labels?.omit({ role: 'legend', reason: 'space', required: true, example: chipText, path: '/legend' });
  const available = chip ? room : rect.width - beside;
  const usual = Math.min(240, Math.max(120, rect.width * 0.5));
  // Steps are labelled along their whole length, so many of them earn a longer bar.
  const wanted = key.kind === 'ramp' ? usual
    : Math.max(usual, Math.min(rect.width * 0.8, 460, key.colors.length * (widestText(key.limits.map((limit) => limit.label), font) + 12)));
  const width = Math.floor(Math.min(available, wanted));
  const left = Math.round(rect.x + (rect.width - beside - width - (chip ? CHIP_GAP + chipWidth : 0)) / 2);
  const x = left + beside;
  const y = Math.round(top + 4);
  if (title && beside) {
    addOverlayText(surface, tokens, { ...text, left, top: y + BAR_HEIGHT / 2, text: title, color: tokens.color.text, transform: 'translateY(-50%)' });
  }
  paintBar(surface, tokens, key, { x, y, width, height: BAR_HEIGHT });

  const labels = { left: x, top: y + BAR_HEIGHT + 3, width, font };
  if (key.kind === 'ramp') drawRampLabels(surface, tokens, key, labels, text);
  else drawStepLabels(surface, tokens, key, labels, text);

  if (chip) {
    const ctx = surface.marks.ctx;
    const chipX = x + width + CHIP_GAP;
    ctx.fillStyle = chip;
    ctx.fillRect(chipX, y, BAR_HEIGHT, BAR_HEIGHT);
    ctx.strokeStyle = tokens.color.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(chipX + 0.5, y + 0.5, BAR_HEIGHT - 1, BAR_HEIGHT - 1);
    addOverlayText(surface, tokens, {
      ...text,
      left: chipX + BAR_HEIGHT + CHIP_LABEL_GAP,
      top: y + BAR_HEIGHT / 2,
      text: chipText,
      transform: 'translateY(-50%)',
      path: '/legend',
    });
  }
}

function paintBar(surface: Surface, tokens: ThemeTokens, key: ColorKeyOptions['key'], bar: Rect): void {
  const ctx = surface.marks.ctx;
  if (key.kind === 'ramp') fillRamp(ctx, bar, key.colorAt);
  else {
    key.colors.forEach((color, i) => {
      const from = Math.round((bar.width * i) / key.colors.length);
      ctx.fillStyle = color;
      ctx.fillRect(bar.x + from, bar.y, Math.round((bar.width * (i + 1)) / key.colors.length) - from, bar.height);
    });
  }
  ctx.strokeStyle = tokens.color.border;
  ctx.lineWidth = 1;
  ctx.strokeRect(bar.x + 0.5, bar.y + 0.5, Math.max(0, bar.width - 1), Math.max(0, bar.height - 1));
}

interface LabelRow {
  left: number;
  top: number;
  width: number;
  font: string;
}

type KeyText = { color: string; size: number; role: 'legend'; path: string };

/** The ends of the ramp under its ends, and a midpoint between them where it has room. */
function drawRampLabels(surface: Surface, tokens: ThemeTokens, key: Extract<MapKey, { kind: 'ramp' }>, row: LabelRow, text: KeyText): void {
  const budget = Math.max(0, row.width / 2 - 4);
  let taken: [number, number] = [row.left, row.left + row.width];
  key.ticks.forEach(({ at, label, compact }, i) => {
    const shown = measureText(label, row.font).width <= budget ? label : compact;
    const width = measureText(shown, row.font).width;
    const x = row.left + at * row.width;
    const fits = i < 2 ? readableWithin(shown, budget, row.font) : x - width / 2 > taken[0] + 6 && x + width / 2 < taken[1] - 6;
    if (!fits) {
      surface.labels?.omit({ role: 'legend', reason: i < 2 ? 'unreadable' : 'collision', required: i < 2, example: label, path: text.path });
      return;
    }
    if (i === 0) taken = [row.left + width, taken[1]];
    if (i === 1) taken = [taken[0], row.left + row.width - width];
    addOverlayText(surface, tokens, {
      ...text,
      left: x,
      top: row.top,
      text: shown,
      transform: i === 0 ? undefined : i === 1 ? 'translateX(-100%)' : 'translateX(-50%)',
      maxWidth: budget,
    });
  });
}

/** The limit between two steps under the edge they share; every other one (or fewer) when they crowd. */
function drawStepLabels(surface: Surface, tokens: ThemeTokens, key: Extract<MapKey, { kind: 'steps' }>, row: LabelRow, text: KeyText): void {
  const step = row.width / key.colors.length;
  const plain = widestText(key.limits.map((limit) => limit.label), row.font);
  const compact = plain + 6 > step;
  const widest = compact ? widestText(key.limits.map((limit) => limit.compact), row.font) : plain;
  const every = Math.max(1, Math.ceil((widest + 6) / Math.max(1, step)));
  let omitted = 0;
  key.limits.forEach((limit, i) => {
    if (i % every !== 0) {
      omitted += 1;
      return;
    }
    addOverlayText(surface, tokens, {
      ...text,
      left: row.left + step * (i + 1),
      top: row.top,
      text: compact ? limit.compact : limit.label,
      transform: 'translateX(-50%)',
    });
  });
  surface.labels?.omit({ role: 'legend', reason: 'collision', required: true, count: omitted, path: text.path });
}
