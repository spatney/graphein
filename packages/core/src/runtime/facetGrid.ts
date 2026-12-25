/**
 * Where the panels of a facet grid go. They share their scales, so by default only
 * the outer ones label an axis, and every plot comes out the same size and lined up.
 */

import type { Insets, Rect } from '../types';

export interface PanelPlace {
  /** The panel with its caption and the labels it carries. */
  cell: Rect;
  plot: Rect;
  /** Whether it labels the axis on its left, and the one below. */
  left: boolean;
  bottom: boolean;
}

export interface PanelGridInput {
  region: Rect;
  count: number;
  columns: number;
  /** Room around the plot of a panel that labels both axes. */
  insets: Insets;
  /** Room for the labels left of each column, when every panel has its own. */
  gutters?: readonly number[];
  /** How far labels below a plot stick out past its left edge; past its right edge it is `insets.right`. */
  overhang: number;
  /** Axes that every panel labels. */
  every: { left: boolean; bottom: boolean };
  /** Space between rows. */
  rowGap: number;
}

const COLUMN_GAP = 16;
/** Between labels of neighbouring panels. */
const LABEL_GAP = 8;

export function placePanels({ region, count, columns, insets, gutters, overhang, every, ...input }: PanelGridInput): PanelPlace[] {
  const rows = Math.ceil(count / columns);
  /** Room left of each column's plots. */
  const edges = Array.from({ length: columns }, (_, column) => (every.left ? (gutters?.[column] ?? insets.left) : column === 0 ? insets.left : overhang));
  const columnGap = Math.max(COLUMN_GAP, insets.right + LABEL_GAP);
  const rowGap = (every.bottom ? insets.bottom : 0) + input.rowGap;
  const edgeTotal = edges.reduce((sum, edge) => sum + edge, 0);
  const width = Math.max(1, (region.width - edgeTotal - insets.right - columnGap * (columns - 1)) / columns);
  const height = Math.max(1, (region.height - insets.top * rows - insets.bottom - rowGap * (rows - 1)) / rows);
  const starts: number[] = [];
  edges.reduce((x, edge) => {
    starts.push(x + edge);
    return x + edge + width + columnGap;
  }, region.x);
  return Array.from({ length: count }, (_, i) => {
    const column = i % columns;
    const row = Math.floor(i / columns);
    const left = every.left || column === 0;
    // The last row may be short, so the panels above its empty end label their axis too.
    const bottom = every.bottom || i + columns >= count;
    const plot = { x: starts[column], y: region.y + insets.top + row * (height + insets.top + rowGap), width, height };
    const edge = edges[column];
    return {
      left,
      bottom,
      plot,
      cell: {
        x: plot.x - edge,
        y: plot.y - insets.top,
        width: edge + width + insets.right,
        height: insets.top + height + (bottom ? insets.bottom : 0),
      },
    };
  });
}
