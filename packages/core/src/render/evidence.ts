import type { Rect, Size } from '../types';
import { parseColor } from '../color';

export type EvidenceCoverage = 'complete' | 'partial' | 'none';
export type MarkKind =
  | 'point' | 'line-run' | 'area-region' | 'bar' | 'box' | 'slice'
  | 'cell' | 'region' | 'node' | 'link' | 'stage' | 'tile'
  | 'comparison' | 'value' | 'control';
export type DataRepresentation = 'rows' | 'aggregate' | 'derived' | 'literal' | 'control' | 'unknown';

export interface LogicalMarkCount {
  drawn: number;
  visible: number;
}

/** An actually painted perimeter that keeps a pale filled mark identifiable. */
export interface MarkBoundary {
  color: string;
  opacity: number;
  width: number;
}

/** A bounded sample of actual primary mark paints, not theme palette guesses. */
export interface PaintEvidence {
  color: string;
  opacity: number;
  /** Supplied nominal backdrop; not a pixel-level analysis of overlapping marks. */
  background?: string;
  count: number;
  /** Intentional cross-highlight dimming is recorded, but not a contrast defect. */
  intentionalDim?: boolean;
  boundary?: MarkBoundary;
}

/** Backing-store facts for diagnostics when DPR had to be lowered for safety. */
export interface BackingStoreEvidence {
  requestedDpr: number;
  effectiveDpr: number;
  pixelWidth: number;
  pixelHeight: number;
  clamped: boolean;
}

/**
 * Lightweight facts from a draw pass. Logical marks are not canvas paint calls:
 * a box/whisker is one box, a pie category one slice, and a line one finite run.
 * Points additionally painted on a line count separately; `segments` counts its
 * adjacent finite observations, not curve tessellation. An area band includes its
 * boundary stroke; a line's optional fill is decoration, not an extra mark.
 * A table counts mounted/painted body cells, not rows; a matrix counts resolved
 * aggregate measure cells (not row headers or missing-value placeholders). Value cards count
 * one resolved primary value (including a zero readout); dropdown/search/range
 * count one composite control and lists count their mounted/painted options.
 * Axes, legends, annotations and trendline decorations are not data marks.
 *
 * `visible` means finite positive primitive bounds intersect the renderer's clip
 * at nonzero opacity. It does not promise unoccluded pixels or distinguishability.
 * Counts describe the final static pass, not intermediate animation frames.
 */
export interface RenderEvidence {
  marks: LogicalMarkCount & {
    byKind: Partial<Record<MarkKind, LogicalMarkCount>>;
    segments: number;
  };
  data: {
    inputRows: number;
    representation: DataRepresentation;
    /** Source rows accounted for, including aggregation; absent if not established. */
    representedRows?: number;
    omittedRows?: number;
    /** Valid observations not individually drawn after draw-side reduction; zero is explicit when established. */
    reducedRows?: number;
    /** Rows retained behind an intentional interactive scroll/window, not discarded; zero is explicit when established. */
    deferredRows?: number;
  };
  geometry: {
    method: 'primitive-bounds';
    bounds?: Rect;
    nonFinite: number;
    clipped: number;
  };
  colors: { samples: PaintEvidence[]; truncated: boolean };
  backingStore?: BackingStoreEvidence;
  coverage: {
    marks: EvidenceCoverage;
    data: EvidenceCoverage;
    geometry: EvidenceCoverage;
    colors: EvidenceCoverage;
    text: EvidenceCoverage;
    textContrast: EvidenceCoverage;
  };
  labels?: { drawn: number; suppressed: number; requiredSuppressed: number; contrastChecked: number };
}

const MAX_PAINTS = 64;

export function finiteRect(rect: Rect): boolean {
  return Number.isFinite(rect.x) && Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) && Number.isFinite(rect.height) &&
    rect.width >= 0 && rect.height >= 0;
}

function emptyEvidence(inputRows: number): RenderEvidence {
  return {
    marks: { drawn: 0, visible: 0, byKind: {}, segments: 0 },
    data: { inputRows, representation: 'unknown' },
    geometry: { method: 'primitive-bounds', nonFinite: 0, clipped: 0 },
    colors: { samples: [], truncated: false },
    coverage: { marks: 'none', data: 'none', geometry: 'none', colors: 'none', text: 'none', textContrast: 'none' },
  };
}

/** Counters and bounded paint styles only: no retained point/shape scene graph. */
export class EvidenceLedger {
  private value = emptyEvidence(0);
  private paints = new Map<string, PaintEvidence>();
  private alphas = new Map<string, number>();
  private boundsOverflow = false;
  private viewport: Rect = { x: 0, y: 0, width: 0, height: 0 };
  background?: string;
  private backingStoreEvidence?: BackingStoreEvidence;

  reset(size: Size, inputRows = 0, background?: string, clip?: Rect, backingStore = this.backingStoreEvidence): void {
    this.value = emptyEvidence(inputRows);
    this.paints.clear();
    this.alphas.clear();
    this.boundsOverflow = false;
    this.viewport = clip ?? { x: 0, y: 0, ...size };
    this.background = background;
    this.backingStoreEvidence = backingStore;
    if (backingStore) this.value.backingStore = { ...backingStore };
  }

  visibleViewport(): Rect {
    return { ...this.viewport };
  }

  /** Call even on an early empty return, so zero marks is observed, not guessed. */
  begin(representation: DataRepresentation = 'rows'): void {
    if (this.value.coverage.marks === 'none') {
      this.value.coverage.marks = 'complete';
      this.value.coverage.geometry = 'complete';
      this.value.coverage.colors = 'complete';
    }
    this.value.data.representation = representation;
  }

  /** Only supply source-row accounting when the renderer can establish it. */
  data(representedRows: number, representation: DataRepresentation = 'rows', reducedRows = 0, deferredRows = 0): void {
    if (!Number.isFinite(representedRows)) {
      this.unknownData(representation);
      return;
    }
    const count = Math.max(0, Math.min(this.value.data.inputRows, representedRows));
    this.value.data = {
      inputRows: this.value.data.inputRows,
      representation,
      representedRows: count,
      omittedRows: representation === 'literal' ? 0 : Math.max(0, this.value.data.inputRows - count - deferredRows),
      reducedRows,
      deferredRows,
    };
    this.value.coverage.data = 'complete';
  }

  unknownData(representation: DataRepresentation): void {
    this.value.data = { inputRows: this.value.data.inputRows, representation };
    this.value.coverage.data = 'none';
  }

  partial(...areas: Array<keyof RenderEvidence['coverage']>): void {
    for (const area of areas) this.value.coverage[area] = 'partial';
  }

  /** Record a logical mark at its paint site; positional args avoid per-point objects. */
  mark(
    kind: MarkKind, x: number, y: number, width: number, height: number,
    color?: string, opacity = 1, clip?: Rect, count = 1, background = this.background, intentionalDim = false,
    boundary?: MarkBoundary,
  ): void {
    const marks = this.value.marks;
    const group = marks.byKind[kind] ?? (marks.byKind[kind] = { drawn: 0, visible: 0 });
    marks.drawn += count;
    group.drawn += count;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) ||
      !Number.isFinite(height) || !Number.isFinite(opacity) ||
      !Number.isFinite(x + width) || !Number.isFinite(y + height) || width < 0 || height < 0) {
      this.value.geometry.nonFinite += count;
      return;
    }
    const c = clip ?? this.viewport;
    const left = Math.max(this.viewport.x, c.x);
    const top = Math.max(this.viewport.y, c.y);
    const right = Math.min(this.viewport.x + this.viewport.width, c.x + c.width);
    const bottom = Math.min(this.viewport.y + this.viewport.height, c.y + c.height);
    let paintAlpha = 1;
    if (color) {
      const known = this.alphas.get(color);
      paintAlpha = known ?? parseColor(color)?.a ?? 1;
      if (known == null && this.alphas.size < MAX_PAINTS) this.alphas.set(color, paintAlpha);
    }
    const boundaryVisible = boundary != null && Number.isFinite(boundary.width) && boundary.width > 0 &&
      Number.isFinite(boundary.opacity) && boundary.opacity * (parseColor(boundary.color)?.a ?? 0) > 0;
    const visible = right > left && bottom > top && width > 0 && height > 0 && (opacity * paintAlpha > 0 || boundaryVisible) &&
      x < right && x + width > left && y < bottom && y + height > top;
    if (x < left || y < top || x + width > right || y + height > bottom) this.value.geometry.clipped += count;
    if (visible) {
      marks.visible += count;
      group.visible += count;
      const b = this.value.geometry.bounds;
      if (!b && !this.boundsOverflow) this.value.geometry.bounds = { x, y, width, height };
      else if (b) {
        const maxX = Math.max(b.x + b.width, x + width);
        const maxY = Math.max(b.y + b.height, y + height);
        b.x = Math.min(b.x, x);
        b.y = Math.min(b.y, y);
        b.width = maxX - b.x;
        b.height = maxY - b.y;
        if (!Number.isFinite(b.width) || !Number.isFinite(b.height)) {
          delete this.value.geometry.bounds;
          this.boundsOverflow = true;
          this.value.coverage.geometry = 'partial';
        }
      }
      if (color) this.paint(color, opacity, background, count, intentionalDim, boundary);
      else this.value.coverage.colors = 'partial';
    }
  }

  segments(count: number): void {
    this.value.marks.segments += count;
  }

  private paint(color: string, opacity: number, background: string | undefined, count: number, intentionalDim: boolean, boundary?: MarkBoundary): void {
    const key = `${color}|${opacity}|${background ?? ''}|${intentionalDim}|${boundary?.color ?? ''}|${boundary?.opacity ?? ''}|${boundary?.width ?? ''}`;
    const existing = this.paints.get(key);
    if (existing) { existing.count += count; return; }
    if (this.paints.size >= MAX_PAINTS) {
      this.value.colors.truncated = true;
      this.value.coverage.colors = 'partial';
      return;
    }
    if (!parseColor(color)) this.value.coverage.colors = 'partial';
    const paint = { color, opacity, background, count, ...(intentionalDim ? { intentionalDim: true } : {}),
      ...(boundary ? { boundary: { ...boundary } } : {}) };
    this.paints.set(key, paint);
    this.value.colors.samples.push(paint);
  }

  snapshot(): RenderEvidence {
    const v = this.value;
    return {
      marks: { ...v.marks, byKind: Object.fromEntries(Object.entries(v.marks.byKind).map(([k, n]) => [k, { ...n }])) },
      data: { ...v.data },
      geometry: { ...v.geometry, ...(v.geometry.bounds ? { bounds: { ...v.geometry.bounds } } : {}) },
      colors: { samples: v.colors.samples.map((p) => ({ ...p, ...(p.boundary ? { boundary: { ...p.boundary } } : {}) })), truncated: v.colors.truncated },
      ...(v.backingStore ? { backingStore: { ...v.backingStore } } : {}),
      coverage: { ...v.coverage },
    };
  }
}

/** Record finite runs without retaining an additional array of points. */
export function recordRuns(
  ledger: EvidenceLedger | undefined,
  points: readonly { x: number; y?: number; y0?: number; y1?: number }[],
  color: string, opacity: number, clip: Rect, strokeWidth: number,
  fill = false, baseline?: number, intentionalDim = false,
): { observations: number; singletons: number } {
  let n = 0;
  let observations = 0;
  let singletons = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minBase = Infinity;
  let maxBase = -Infinity;
  const flush = (): void => {
    if (n === 1) singletons++;
    if (n >= 2) {
      const area = fill && Number.isFinite(minBase);
      const top = area ? Math.min(minY, minBase) : minY;
      const bottom = area ? Math.max(maxY, maxBase) : maxY;
      ledger?.mark(area ? 'area-region' : 'line-run', minX - strokeWidth / 2, top - strokeWidth / 2,
        maxX - minX + strokeWidth, bottom - top + strokeWidth, color, opacity, clip, 1, undefined, intentionalDim);
      ledger?.segments(n - 1);
      if (area) ledger?.partial('colors');
    }
    n = 0;
    minX = minY = minBase = Infinity;
    maxX = maxY = maxBase = -Infinity;
  };
  for (const p of points) {
    const y = p.y ?? p.y1 ?? NaN;
    if (!Number.isFinite(p.x) || !Number.isFinite(y)) { flush(); continue; }
    n++;
    observations++;
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    const base = p.y0 ?? baseline;
    if (base != null && Number.isFinite(base)) {
      minBase = Math.min(minBase, base);
      maxBase = Math.max(maxBase, base);
    }
  }
  flush();
  return { observations, singletons };
}
