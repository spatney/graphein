import type { Rect } from '../types';

/**
 * Points bucketed into square cells for hit-testing. Flat arrays keep it quick to
 * build over hundreds of thousands of points; a query visits only the cells it
 * touches.
 */
export interface PointGrid {
  /**
   * Test every point in the cells overlapping the box (each cell in ascending
   * index order) until `test` returns true. Points outside the box can turn up.
   */
  some(x0: number, y0: number, x1: number, y1: number, test: (index: number) => boolean | void): boolean;
}

/** Bucket finite points; ones outside `bounds` count toward its nearest cell. */
export function pointGrid(xs: ArrayLike<number>, ys: ArrayLike<number>, bounds: Rect, cell: number): PointGrid {
  const cols = Math.max(1, Math.ceil(bounds.width / cell));
  const rows = Math.max(1, Math.ceil(bounds.height / cell));
  const column = (x: number): number => Math.min(cols - 1, Math.max(0, Math.floor((x - bounds.x) / cell)));
  const row = (y: number): number => Math.min(rows - 1, Math.max(0, Math.floor((y - bounds.y) / cell)));

  // Cell `c` holds items[starts[c] … starts[c + 1]].
  const starts = new Uint32Array(cols * rows + 1);
  for (let i = 0; i < xs.length; i += 1) starts[row(ys[i]) * cols + column(xs[i]) + 1] += 1;
  for (let c = 0; c < cols * rows; c += 1) starts[c + 1] += starts[c];
  const items = new Uint32Array(xs.length);
  const next = starts.slice();
  for (let i = 0; i < xs.length; i += 1) items[next[row(ys[i]) * cols + column(xs[i])]++] = i;

  return {
    some(x0, y0, x1, y1, test) {
      for (let r = row(y0); r <= row(y1); r += 1) {
        for (let c = column(x0); c <= column(x1); c += 1) {
          const at = r * cols + c;
          for (let k = starts[at]; k < starts[at + 1]; k += 1) if (test(items[k]) === true) return true;
        }
      }
      return false;
    },
  };
}
