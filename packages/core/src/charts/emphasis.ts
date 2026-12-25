/**
 * Emphasis helpers — small, shared utilities renderers use to honor an active
 * highlight. Matching marks draw at full strength; non-matching marks fade to
 * `emphasis.dim`. Discrete marks (bars, points, cells, wedges) test per-row;
 * continuous marks (lines, areas) fade as a whole, except along the stretches
 * that are selected.
 */

import type { Datum, Point, Rect } from '../types';
import type { Emphasis } from '../interaction/types';
import type { ResolvedSeries } from '../runtime/cartesian';
import { rowAt, type SeriesPixels } from '../runtime/columns';

/** Alpha multiplier for a single discrete mark backing `row`. */
export function rowAlpha(emphasis: Emphasis | null | undefined, row: Datum): number {
  if (!emphasis) return 1;
  return emphasis.match(row) ? 1 : emphasis.dim;
}

/**
 * Alpha multiplier for a mark that summarizes several rows (a slice, a stage, a
 * tile): full strength when any of them is selected. Test the rows themselves,
 * not just the mark's category, so a highlight on any column works.
 */
export function rowsAlpha(emphasis: Emphasis | null | undefined, rows: readonly Datum[]): number {
  if (!emphasis) return 1;
  return rows.some((row) => emphasis.match(row)) ? 1 : emphasis.dim;
}

/** How an active emphasis intersects a series' rows. */
export type SeriesEmphasisMode = 'all' | 'none' | 'partial';

/** A pixel x-range. */
export type Span = readonly [number, number];

/** How a line or band is drawn under an emphasis. */
export interface SeriesEmphasis {
  mode: SeriesEmphasisMode;
  /** Strength of the parts that aren't selected. */
  alpha: number;
  /** Stretches between neighbouring selected entries, which keep full strength. */
  spans: Span[];
  /** Selected entries without a selected neighbour, which get a marker instead. */
  matchPoints: Point[];
}

const UNTOUCHED: SeriesEmphasis = { mode: 'all', alpha: 1, spans: [], matchPoints: [] };

/**
 * Resolve the emphasis of a continuous series: whole when all its rows are
 * selected, faded when none are, and otherwise faded except where they are.
 * `y` holds the pixel to mark for each entry of `pixels`.
 */
export function emphasizeSeries(
  emphasis: Emphasis | null | undefined,
  series: Pick<ResolvedSeries, 'rows'>,
  pixels: SeriesPixels,
  y: Float64Array = pixels.y,
): SeriesEmphasis {
  if (!emphasis) return UNTOUCHED;
  const selected = new Uint8Array(series.rows.length);
  let count = 0;
  series.rows.forEach((row, i) => {
    if (emphasis.match(row)) count += selected[i] = 1;
  });
  if (count === selected.length) return UNTOUCHED;
  if (count === 0) return { ...UNTOUCHED, mode: 'none', alpha: emphasis.dim };

  const isSelected = (k: number): boolean => k < pixels.count && selected[rowAt(pixels, k)] === 1 && !Number.isNaN(y[k]);
  const spans: Span[] = [];
  const matchPoints: Point[] = [];
  for (let k = 0; k < pixels.count; k++) {
    if (!isSelected(k)) continue;
    const start = k;
    while (isSelected(k + 1)) k++;
    if (k > start) spans.push([pixels.x[start], pixels.x[k]]);
    else matchPoints.push({ x: pixels.x[k], y: y[k] });
  }
  return { mode: 'partial', alpha: emphasis.dim, spans, matchPoints };
}

/**
 * Draw a line or band at `alpha`, and at `full` strength along its selected
 * spans. The two parts are clipped apart, so translucent fills never overlap.
 */
export function drawEmphasized(
  ctx: CanvasRenderingContext2D,
  plot: Rect,
  { alpha, spans }: Pick<SeriesEmphasis, 'alpha' | 'spans'>,
  draw: (alpha: number) => void,
  full = 1,
): void {
  if (spans.length === 0) return draw(alpha);
  for (const selected of [false, true]) {
    ctx.save();
    ctx.beginPath();
    if (!selected) ctx.rect(plot.x, plot.y, plot.width, plot.height);
    for (const [x0, x1] of spans) ctx.rect(x0, plot.y, x1 - x0, plot.height);
    ctx.clip(selected ? 'nonzero' : 'evenodd');
    draw(selected ? full : alpha);
    ctx.restore();
  }
}
