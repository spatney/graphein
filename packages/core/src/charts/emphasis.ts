/**
 * Emphasis helpers — small, shared utilities renderers use to honor an active
 * highlight. Matching marks draw at full strength; non-matching marks fade to
 * `emphasis.dim`. Discrete marks (bars, points, cells, wedges) test per-row;
 * continuous marks (lines, areas) test the series as a whole.
 */

import type { Datum } from '../types';
import type { Emphasis } from '../interaction/types';
import type { ResolvedSeries } from '../runtime/cartesian';

/** Alpha multiplier for a single discrete mark backing `row`. */
export function rowAlpha(emphasis: Emphasis | null | undefined, row: Datum): number {
  if (!emphasis) return 1;
  return emphasis.match(row) ? 1 : emphasis.dim;
}

/** True when *any* row of a series is part of the selection. */
export function seriesMatches(
  emphasis: Emphasis | null | undefined,
  series: Pick<ResolvedSeries, 'rows'>,
): boolean {
  if (!emphasis) return true;
  return series.rows.some((row) => emphasis.match(row));
}

/** Alpha multiplier for a continuous series (line/area): full if any row matches. */
export function seriesAlpha(
  emphasis: Emphasis | null | undefined,
  series: Pick<ResolvedSeries, 'rows'>,
): number {
  if (!emphasis) return 1;
  return seriesMatches(emphasis, series) ? 1 : emphasis.dim;
}

/** How an active emphasis intersects a series' rows. */
export type SeriesEmphasisMode = 'all' | 'none' | 'partial';

/**
 * Classify how the active emphasis intersects a continuous series' rows:
 * - `all` (or no emphasis) → draw the whole series at full strength.
 * - `none` → no row matches; dim the whole series to `emphasis.dim`.
 * - `partial` → some but not all rows match; renderers should dim the
 *   continuous mark (stroke/fill) to `emphasis.dim` yet keep the *matching*
 *   points at full strength. This is the Power BI combo behavior: selecting one
 *   category on a shared axis lights that point on the line and dims the rest,
 *   and it also fixes combo line/area layers (whose single series holds every
 *   row, so `seriesAlpha` alone never dims them).
 */
export function seriesEmphasisMode(
  emphasis: Emphasis | null | undefined,
  series: Pick<ResolvedSeries, 'rows'>,
): SeriesEmphasisMode {
  if (!emphasis) return 'all';
  let matched = 0;
  for (const row of series.rows) if (emphasis.match(row)) matched++;
  if (matched === 0) return 'none';
  if (matched === series.rows.length) return 'all';
  return 'partial';
}
