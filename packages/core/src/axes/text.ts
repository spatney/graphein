import type { Surface } from '../render/surface';
import { overlayTextToCanvasCmd, paintCanvasText } from '../render/overlayText';
import { fitLabel, labelBox, recordLabel, type LabelRole } from '../render/labelLedger';

export interface TextOptions {
  left?: number;
  top?: number;
  width?: number;
  text: string;
  color: string;
  size: number;
  weight?: number;
  align?: 'left' | 'center' | 'right';
  transform?: string;
  transformOrigin?: string;
  whiteSpace?: 'nowrap' | 'normal';
  /**
   * Width the text must fit into, when that differs from the layout box `width`
   * (rotated tick labels have no box but still have a band to stay inside).
   * Text wider than the effective budget is ellipsized rather than overflowing.
   */
  maxWidth?: number;
  /** Classification recorded in the label ledger for diagnostics. */
  role?: LabelRole;
  axis?: 'x' | 'y';
  path?: string;
  /** Opacity while chrome glides between frames (unset for static text). */
  opacity?: number;
}

export function addText(surface: Surface, font: string, o: TextOptions): void {
  const budget = o.maxWidth ?? o.width;
  const fitted = fitLabel(o.text, budget, font);
  const geom = {
    left: o.left ?? 0,
    top: o.top ?? 0,
    width: o.width,
    text: fitted.text,
    color: o.color,
    size: o.size,
    align: o.align,
    transform: o.transform,
  };
  const { box, angle } = labelBox(geom, font);
  recordLabel(surface.labels, {
    role: o.role ?? 'other',
    text: fitted.text,
    fullText: o.text,
    truncated: fitted.truncated,
    box,
    angle,
    size: o.size,
    budget,
    axis: o.axis,
    color: o.color,
    opacity: 1,
    background: surface.evidence?.background,
    path:
      o.path ??
      (o.axis
        ? `/axes/${o.axis}`
        : o.role === 'title' || o.role === 'subtitle'
          ? '/title'
          : undefined),
  });

  if (surface.headless) {
    paintCanvasText(surface.marks.ctx, overlayTextToCanvasCmd(geom, font));
    return;
  }
  const overlay = surface.overlay;
  const el = document.createElement('div');
  el.textContent = fitted.text;
  // Keep the untruncated string reachable on hover and to assistive tech.
  if (fitted.truncated) el.title = o.text;
  el.style.position = 'absolute';
  el.style.font = font;
  el.style.fontSize = `${o.size}px`;
  if (o.weight) el.style.fontWeight = String(o.weight);
  el.style.color = o.color;
  el.style.whiteSpace = o.whiteSpace ?? 'nowrap';
  if (o.left != null) el.style.left = `${o.left}px`;
  if (o.top != null) el.style.top = `${o.top}px`;
  if (o.width != null) {
    el.style.width = `${o.width}px`;
    el.style.textAlign = o.align ?? 'left';
  }
  if (o.transform) el.style.transform = o.transform;
  if (o.transformOrigin) el.style.transformOrigin = o.transformOrigin;
  if (o.opacity != null && o.opacity < 1) el.style.opacity = String(Math.max(0, o.opacity));
  el.style.pointerEvents = 'none';
  overlay.appendChild(el);
}

