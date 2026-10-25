import { formatValue } from '../../format';
import { toNumber } from '../../util/data';
import type { ViewSparkline } from './types';

export interface SparkPoint {
  x: number;
  y: number;
  /** Baseline y (zero, or the bottom of the box) for areas and bars. */
  base: number;
}

export interface SparkShape {
  points: SparkPoint[];
  /** Contiguous runs of finite values (gaps break the line). */
  runs: SparkPoint[][];
  /** Bar width in the same units, for `type:'bar'`. */
  barWidth: number;
  line: string;
  area: string;
  summary: string;
}

/** Finite numbers from a cell's array value, in order (non-finite entries are gaps). */
export function sparkValues(values: readonly unknown[]): Array<number | null> {
  return values.map((value) => {
    const n = toNumber(value);
    return Number.isFinite(n) ? n : null;
  });
}

/**
 * Lay a sparkline out in a `width × height` box. Missing values break the line
 * rather than being bridged; bars grow from zero when the domain spans it.
 */
export function sparklineGeometry(values: readonly unknown[], spark: ViewSparkline, width: number, height: number): SparkShape {
  const nums = sparkValues(values);
  const finite = nums.filter((n): n is number => n != null);
  let [lo, hi] = spark.domain === 'row'
    ? [Math.min(...finite), Math.max(...finite)]
    : spark.domain;
  if (!finite.length || !Number.isFinite(lo) || !Number.isFinite(hi)) {
    return { points: [], runs: [], barWidth: 0, line: '', area: '', summary: 'No values' };
  }
  if (spark.type === 'bar') {
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
  }
  if (hi === lo) {
    hi += 1;
    lo -= 1;
  }
  const pad = 1.5;
  const h = Math.max(1, height - pad * 2);
  const y = (v: number) => pad + h - ((v - lo) / (hi - lo)) * h;
  const base = y(Math.min(Math.max(0, lo), hi));
  const n = nums.length;
  const step = spark.type === 'bar' ? width / Math.max(1, n) : width / Math.max(1, n - 1);
  const points: SparkPoint[] = [];
  const runs: SparkPoint[][] = [];
  let run: SparkPoint[] = [];
  nums.forEach((v, i) => {
    if (v == null) {
      if (run.length) runs.push(run);
      run = [];
      return;
    }
    const x = spark.type === 'bar' ? i * step + step / 2 : n === 1 ? width / 2 : i * step;
    const p = { x, y: y(v), base };
    points.push(p);
    run.push(p);
  });
  if (run.length) runs.push(run);
  const fmt = (v: number) => Math.round(v * 100) / 100;
  const line = runs.map((r) => r.map((p, i) => `${i ? 'L' : 'M'}${fmt(p.x)} ${fmt(p.y)}`).join('')).join('');
  const barWidth = Math.max(1, step * 0.7);
  const area = spark.type === 'bar'
    ? points.map((p) => `M${fmt(p.x - barWidth / 2)} ${fmt(Math.min(p.y, p.base))}h${fmt(barWidth)}v${fmt(Math.max(0.5, Math.abs(p.base - p.y)))}h${fmt(-barWidth)}Z`).join('')
    : runs.filter((r) => r.length > 1).map((r) => `M${fmt(r[0].x)} ${fmt(base)}${r.map((p) => `L${fmt(p.x)} ${fmt(p.y)}`).join('')}L${fmt(r[r.length - 1].x)} ${fmt(base)}Z`).join('');
  const first = finite[0];
  const last = finite[finite.length - 1];
  const summary = `Trend of ${finite.length} values from ${formatValue(first)} to ${formatValue(last)}, low ${formatValue(Math.min(...finite))}, high ${formatValue(Math.max(...finite))}`;
  return { points, runs, barWidth, line, area, summary };
}

export function sparklinePath(values: readonly unknown[], spark: ViewSparkline, width: number, height: number): { line: string; area: string; summary: string } {
  const shape = sparklineGeometry(values, spark, width, height);
  return { line: spark.type === 'bar' ? '' : shape.line, area: spark.type === 'line' ? '' : shape.area, summary: shape.summary };
}
