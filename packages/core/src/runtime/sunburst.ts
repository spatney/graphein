/**
 * Sunburst hierarchy — the pure, dependency-free layout behind `sunburst`.
 *
 * Tidy leaf rows become a tree keyed by their `levels` values: every row adds its
 * positive finite measure to each ancestor along its path, so an arc's angle is
 * the sum beneath it. A row whose deeper level is missing stops at the last
 * present level (its value stays in that arc, leaving an honest gap in the ring
 * outside it) — parents are never invented. Rows without a usable value or an
 * innermost level contribute nothing and are not counted as represented.
 *
 * Angles start at 12 o'clock and run clockwise (the `shape/arc` convention);
 * children partition their parent's span in proportion to their values.
 */

import type { Datum } from '../types';
import { accessor, toKey, toNumber } from '../util/data';
import { isMissingValue } from '../util/profile';
import { categoryRecords } from './categories';
import { word } from '../format';

export const SUNBURST_TAU = Math.PI * 2;

/** Separator between level keys in a node's path key. */
export const SUNBURST_KEY_SEPARATOR = '\u0000';

export interface SunburstNode {
  /** Stable identity: the level keys from the innermost ring to this node, joined by U+0000. */
  key: string;
  /** Raw level values from the innermost ring to this node (selection tuples). */
  path: unknown[];
  /** Display labels for {@link path}. */
  labels: string[];
  /** This node's own display label. */
  label: string;
  /** Ring index: 0 is the innermost ring. */
  depth: number;
  /** Summed positive measure of every row under this node. */
  value: number;
  /** Share of the grand total (0..1). */
  share: number;
  /** Source rows under this node (including its descendants). */
  rows: number;
  /** Source rows whose path ends exactly at this node. */
  ownRows: Datum[];
  /** Start angle (radians, 0 at 12 o'clock, clockwise). */
  start: number;
  /** End angle (radians). */
  end: number;
  children: SunburstNode[];
  parent: SunburstNode | null;
  /** First-seen position of this node's innermost ancestor — a stable palette slot. */
  colorIndex: number;
  /** Position among its siblings after sorting (0 = first clockwise). */
  index: number;
}

export interface SunburstHierarchy {
  /** Innermost-ring nodes, clockwise. */
  roots: SunburstNode[];
  /** Every node, ring by ring from the center out, each ring clockwise. */
  nodes: SunburstNode[];
  /** Grand total of the represented measure. */
  total: number;
  /** Rings the data actually reaches (0 when nothing is represented). */
  depth: number;
  /** Rows contributing a positive finite value under a present innermost level. */
  representedRows: number;
}

export interface SunburstHierarchyOptions {
  /** Sibling order: descending value (default) or first-seen data order. */
  sort?: 'value' | 'data';
  /**
   * Rows that fix palette slots by first-seen innermost category — typically the
   * unfiltered source rows, so a cross-filter never reshuffles colors.
   */
  colorRows?: readonly Datum[];
}

interface BuildNode extends SunburstNode {
  seen: number;
  childMap: Map<string, BuildNode>;
}

/** Usable levels: non-empty field names (validation enforces this; renderers stay defensive). */
function usableLevels(levels: unknown): string[] {
  return Array.isArray(levels) ? levels.filter((level): level is string => typeof level === 'string' && level !== '') : [];
}

/**
 * The largest finite measure, so totals of extreme magnitudes can be summed in
 * scaled units without overflowing to Infinity.
 */
function measureScale(rows: readonly Datum[], read: (row: Datum) => unknown): number {
  let max = 0;
  for (const row of rows) {
    const value = toNumber(read(row));
    if (value > max) max = value;
  }
  return max > 0 && max * Math.max(1, rows.length) > Number.MAX_VALUE / 4 ? 1 / max : 1;
}

/** Lay `children` out across their parent's span, recursing outward. */
function layoutChildren(parent: SunburstNode, total: number): void {
  const span = parent.end - parent.start;
  let cumulative = 0;
  const filled = parent.children.reduce((sum, child) => sum + child.value, 0);
  const complete = Math.abs(filled - parent.value) <= parent.value * 1e-12;
  parent.children.forEach((child, i) => {
    child.start = parent.start + (cumulative / parent.value) * span;
    cumulative += child.value;
    child.end = complete && i === parent.children.length - 1
      ? parent.end
      : parent.start + (cumulative / parent.value) * span;
    child.share = child.value / total;
    layoutChildren(child, total);
  });
}

function sortSiblings(nodes: BuildNode[], sort: 'value' | 'data'): void {
  if (sort === 'value') nodes.sort((a, b) => b.value - a.value || a.seen - b.seen);
  nodes.forEach((node, i) => {
    node.index = i;
    const children = [...node.childMap.values()];
    sortSiblings(children, sort);
    node.children = children;
  });
}

/** Palette slots in first-seen order of the innermost category. */
function colorSlots(rows: readonly Datum[], read: ((row: Datum) => unknown) | undefined): Map<string, number> {
  const slots = new Map<string, number>();
  if (!read) return slots;
  for (const row of rows) {
    const raw = read(row);
    if (isMissingValue(raw)) continue;
    const key = toKey(raw);
    if (!slots.has(key)) slots.set(key, slots.size);
  }
  return slots;
}

/**
 * Build the sunburst tree for `rows`: one node per distinct path prefix, valued
 * by the positive finite `valueField` sum beneath it, with angles assigned.
 */
export function buildSunburstHierarchy(
  rows: readonly Datum[],
  levels: readonly string[],
  valueField: string,
  options: SunburstHierarchyOptions = {},
): SunburstHierarchy {
  const fields = usableLevels(levels);
  const readValue = accessor(typeof valueField === 'string' ? valueField : '');
  const reads = fields.map((field) => accessor(field));
  const empty: SunburstHierarchy = { roots: [], nodes: [], total: 0, depth: 0, representedRows: 0 };
  if (reads.length === 0 || !Array.isArray(rows)) return empty;

  const labels = fields.map((field) => new Map(categoryRecords(rows, field).map((record) => [record.key, record.label])));
  const scale = measureScale(rows, readValue);
  const rootMap = new Map<string, BuildNode>();
  let seen = 0;
  let representedRows = 0;

  for (const row of rows) {
    if (row == null || typeof row !== 'object') continue;
    const value = toNumber(readValue(row)) * scale;
    if (!(value > 0) || !Number.isFinite(value)) continue;
    if (isMissingValue(reads[0](row))) continue;
    representedRows++;
    let siblings = rootMap;
    let parent: BuildNode | null = null;
    for (let depth = 0; depth < reads.length; depth++) {
      const raw = reads[depth](row);
      if (isMissingValue(raw)) break;
      const levelKey = toKey(raw);
      let node: BuildNode | undefined = siblings.get(levelKey);
      if (!node) {
        const label = labels[depth].get(levelKey) || word('(blank)');
        node = {
          key: parent ? `${parent.key}${SUNBURST_KEY_SEPARATOR}${levelKey}` : levelKey,
          path: parent ? [...parent.path, raw] : [raw],
          labels: parent ? [...parent.labels, label] : [label],
          label,
          depth,
          value: 0,
          share: 0,
          rows: 0,
          ownRows: [],
          start: 0,
          end: 0,
          children: [],
          parent,
          colorIndex: 0,
          index: 0,
          seen: seen++,
          childMap: new Map(),
        };
        siblings.set(levelKey, node);
      }
      node.value += value;
      node.rows++;
      parent = node;
      siblings = node.childMap;
    }
    parent?.ownRows.push(row);
  }

  const roots = [...rootMap.values()];
  sortSiblings(roots, options.sort === 'data' ? 'data' : 'value');
  const total = roots.reduce((sum, root) => sum + root.value, 0);
  if (!(total > 0) || !Number.isFinite(total)) return { ...empty, representedRows: 0 };

  const slots = colorSlots(options.colorRows ?? rows, reads[0]);
  let angle = 0;
  roots.forEach((root, i) => {
    root.start = angle;
    root.end = i === roots.length - 1 ? SUNBURST_TAU : angle + (root.value / total) * SUNBURST_TAU;
    angle = root.end;
    root.share = root.value / total;
    layoutChildren(root, total);
  });

  // Ring by ring (breadth first) so painting and hit tests walk each ring clockwise.
  const nodes: SunburstNode[] = [];
  let ring: SunburstNode[] = roots;
  let depth = 0;
  const unslotted = new Map<string, number>();
  while (ring.length) {
    depth++;
    for (const node of ring) nodes.push(node);
    ring = ring.flatMap((node) => node.children);
  }
  for (const root of roots) {
    const key = root.key;
    let slot = slots.get(key);
    if (slot === undefined) {
      slot = unslotted.get(key) ?? slots.size + unslotted.size;
      unslotted.set(key, slot);
    }
    root.colorIndex = slot;
  }
  for (const node of nodes) {
    if (node.parent) node.colorIndex = node.parent.colorIndex;
    if (scale !== 1) node.value /= scale;
    delete (node as Partial<BuildNode>).childMap;
    delete (node as Partial<BuildNode>).seen;
  }

  return { roots, nodes, total: total / scale, depth, representedRows };
}
