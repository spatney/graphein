/** Several charts next to each other, as a dashboard. */

import { columnName, compact, read, text, type Json } from './shared';

/** A chart's place on a page of 12 columns. */
export interface Tile {
  spec: Json;
  x: number;
  y: number;
  w: number;
  h: number;
}

export const PAGE_COLUMNS = 12;
/** Grid rows of a view, and of a page before it needs more than the default height. */
export const DEFAULT_ROWS = 4;
/** Height of a grid row with its gap, in pixels. */
export const ROW_HEIGHT = 110;

/** Room for a page taller than the default, so that it can also be drawn as a picture. */
export const pageSize = (rows: number, title: unknown): Json | undefined => (rows > DEFAULT_ROWS ? { height: rows * ROW_HEIGHT + (title === undefined ? 20 : 70) } : undefined);

/** Columns for views side by side: in proportion to their widths when each has one, evenly otherwise. */
export function shares(widths: readonly (number | undefined)[], columns = PAGE_COLUMNS): number[] {
  const even = Math.max(1, Math.floor(columns / widths.length));
  const total = widths.reduce<number>((sum, width) => sum + (width !== undefined && width > 0 ? width : NaN), 0);
  if (!(total > 0)) return widths.map(() => even);
  const own = widths.map((width) => Math.max(Math.min(2, even), Math.round((width! / total) * columns)));
  // Rounding may leave a column over, or ask for one too many.
  own[own.indexOf(Math.max(...own))] += columns - own.reduce((sum, width) => sum + width, 0);
  return own;
}

/** Whether views placed one after the other end up where they should. */
function flows(tiles: readonly Tile[]): boolean {
  let [x, y, bottom] = [1, 1, 1];
  return tiles.every((tile) => {
    if (x + tile.w - 1 > PAGE_COLUMNS) [x, y] = [1, bottom];
    const inPlace = tile.x === x && tile.y === y;
    x += tile.w;
    bottom = y + tile.h;
    return inPlace;
  });
}

/** A dashboard of charts, which share their rows when these are the same for all of them. A single one stays a chart. */
export function page(tiles: readonly Tile[], around: Json): Json | undefined {
  if (tiles.length === 0) return undefined;
  const [{ spec: first }] = tiles;
  const { title } = around;
  if (tiles.length === 1) return { ...first, title: title ?? first.title };
  const shared = tiles.every(({ spec }) => spec.data === first.data);
  const inOrder = flows(tiles);
  const ids = new Set<string>();
  return {
    ...around,
    type: 'dashboard',
    data: shared ? first.data : undefined,
    views: tiles.map(({ spec, x, y, w, h }) => {
      const { title: heading, dimensions: _dimensions, data, ...rest } = spec;
      const name = text(heading);
      const slug = (name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      return compact({
        id: columnName(slug || undefined, String(spec.type), ids, '-'), title: name, subtitle: read(heading, 'subtitle'), spec: shared ? rest : { ...rest, data }, ...(inOrder ? {} : { x, y }), w, h,
      });
    }),
    dimensions: pageSize(Math.max(...tiles.map(({ y, h }) => y + h - 1)), title),
  };
}

/** Grid rows that are enough for a single number. */
const LOW: Record<string, number> = { kpi: 2, bullet: 2, gauge: 3 };

/** Charts in rows from the top down, each with its share of the row's width. */
export function rowsOfTiles(rows: readonly { spec: Json; width?: number }[][]): Tile[] {
  let y = 1;
  return rows.flatMap((row) => {
    const widths = shares(row.map(({ width }) => width));
    const h = Math.max(...row.map(({ spec }) => LOW[String(spec.type)] ?? DEFAULT_ROWS));
    let x = 1;
    const tiles = row.map(({ spec }, i) => {
      const tile = { spec, x, y, w: widths[i], h };
      x += widths[i];
      return tile;
    });
    y += h;
    return tiles;
  });
}
