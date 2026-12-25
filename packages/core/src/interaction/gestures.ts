/**
 * Drag, scroll and pinch gestures over a chart's plot: brushing a range, and
 * zooming or panning the x-axis.
 *
 * One object owns them because they compete for the same pointer: a drag brushes
 * when the chart has a brush and pans otherwise (Shift always pans), and the
 * click the browser sends after a drag must not also pick a mark. The brush is an
 * element of its own, so it survives redraws and costs hovering nothing.
 */

import type { Surface } from '../render/surface';
import type { ThemeTokens } from '../theme';
import type { Rect } from '../types';
import type { SelectionValue } from '../spec/selection';
import { withAlpha } from '../color';
import { createDiv, setStyle } from '../render/dom';
import { eventToSurfacePoint } from './controller';
import { word } from '../format';

/** A stretch of the brushed axis, in pixels. */
export type Span = [from: number, to: number];

/** What brushing means for the chart on screen. */
export interface BrushTarget {
  region: Rect;
  /** The screen direction the brush runs along. */
  axis: 'x' | 'y';
  /** The selection a stretch of the axis stands for, or null when it holds nothing. */
  select(span: Span): SelectionValue | null;
  /** Where a selection sits on the axis, or null when it isn't one of this chart's. */
  spanOf(value: SelectionValue | null): Span | null;
}

/** What zooming means for the chart on screen. Both return false when nothing changed. */
export interface ZoomTarget {
  region: Rect;
  wheel: boolean;
  /** Whether part of the axis is out of view, so there is something to reset. */
  active: boolean;
  zoom(factor: number, at: number): boolean;
  pan(dx: number): boolean;
  reset(): void;
}

export interface GestureHandlers {
  /** The brush moved (`done` once it is released). Null clears it. */
  onBrush(value: SelectionValue | null, done: boolean): void;
  /** A drag began or ended; hover should stay out of the way meanwhile. */
  onDrag(active: boolean): void;
}

/** Movement (px) that turns a press into a drag. */
const DRAG_THRESHOLD = 4;
/** How close (px) to an edge of the brush a press resizes it. */
const EDGE_GRIP = 6;
/** Linked charts follow a moving brush at this pace (ms), which their transitions can keep up with. */
const LIVE_INTERVAL = 100;
/** Zoom per wheel pixel; a typical notch is 100. */
const WHEEL_RATE = 0.0016;

type Drag =
  | { kind: 'brush'; anchor: number }
  | { kind: 'move'; grab: number; span: Span }
  | { kind: 'pan'; last: number };

function inside(r: Rect, x: number, y: number): boolean {
  return x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
}

export class PlotGestures {
  private brush: BrushTarget | null = null;
  private zoom: ZoomTarget | null = null;
  private span: Span | null = null;
  private readonly box: HTMLDivElement;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private press: { x: number; y: number; shift: boolean } | null = null;
  private drag: Drag | null = null;
  private swallowClick = false;
  private liveTimer: ReturnType<typeof setTimeout> | undefined;
  private resetButton: HTMLButtonElement | undefined;

  constructor(private readonly surface: Surface, private readonly handlers: GestureHandlers) {
    this.box = createDiv('graphein-brush');
    const { root } = surface;
    root.appendChild(this.box);
    root.addEventListener('pointerdown', this.onDown);
    root.addEventListener('pointermove', this.onMove);
    root.addEventListener('pointerup', this.onUp);
    root.addEventListener('pointercancel', this.onUp);
    root.addEventListener('lostpointercapture', this.onUp);
    root.addEventListener('click', this.onClick, true);
    root.addEventListener('dblclick', this.onDoubleClick);
    root.addEventListener('wheel', this.onWheel, { passive: false });
  }

  /** Take on the frame just drawn. `value` is the brush's current selection. */
  update(brush: BrushTarget | null, value: SelectionValue | null, zoom: ZoomTarget | null, tokens: ThemeTokens): void {
    this.brush = brush;
    this.zoom = zoom;
    // Mid-drag the pointer decides where the brush is, not the selection it last published.
    if (!this.drag || this.drag.kind === 'pan') this.span = brush?.spanOf(value) ?? null;
    const vertical = brush?.axis === 'y';
    const edge = `1px solid ${withAlpha(tokens.color.accent, 0.7)}`;
    setStyle(this.box, {
      position: 'absolute',
      boxSizing: 'border-box',
      pointerEvents: 'none',
      background: withAlpha(tokens.color.accent, 0.12),
      borderLeft: vertical ? '0' : edge,
      borderRight: vertical ? '0' : edge,
      borderTop: vertical ? edge : '0',
      borderBottom: vertical ? edge : '0',
      zIndex: '1',
    });
    this.placeBox();
    this.placeReset(tokens);
    // Leave the page's own scrolling direction to the browser.
    this.surface.root.style.touchAction = brush || zoom ? (vertical ? 'pan-x' : 'pan-y') : '';
    if (!brush && !zoom) this.surface.root.style.cursor = '';
  }

  /** Move the brush to a selection made elsewhere (another chart, `setSelection`). */
  showSelection(value: SelectionValue | null): void {
    if (this.drag || !this.brush) return;
    this.span = this.brush.spanOf(value);
    this.placeBox();
  }

  private placeBox(): void {
    const { brush, span, box } = this;
    if (!brush || !span) {
      box.style.display = 'none';
      return;
    }
    const { region } = brush;
    const vertical = brush.axis === 'y';
    const [min, max] = vertical ? [region.y, region.y + region.height] : [region.x, region.x + region.width];
    const from = Math.max(min, Math.min(...span));
    const to = Math.min(max, Math.max(...span));
    setStyle(box, {
      display: to > from ? 'block' : 'none',
      left: `${vertical ? region.x : from}px`,
      top: `${vertical ? from : region.y}px`,
      width: `${vertical ? region.width : to - from}px`,
      height: `${vertical ? to - from : region.height}px`,
    });
  }

  /** A way back for readers who don't know the shortcuts, shown while zoomed in. */
  private placeReset(tokens: ThemeTokens): void {
    const { zoom, surface } = this;
    if (!zoom?.active) {
      this.resetButton?.remove();
      this.resetButton = undefined;
      return;
    }
    if (!this.resetButton) {
      this.resetButton = document.createElement('button');
      this.resetButton.type = 'button';
      this.resetButton.className = 'graphein-zoom-reset';
      this.resetButton.textContent = word('Reset zoom');
      this.resetButton.addEventListener('click', () => this.zoom?.reset());
      surface.root.appendChild(this.resetButton);
    }
    setStyle(this.resetButton, {
      position: 'absolute',
      top: `${zoom.region.y + 6}px`,
      right: `${surface.width - zoom.region.x - zoom.region.width + 6}px`,
      padding: '2px 8px',
      font: `${tokens.font.size.tiny}px ${tokens.font.family}`,
      color: tokens.color.text,
      background: tokens.color.surface,
      border: `1px solid ${tokens.color.border}`,
      borderRadius: `${tokens.radius.sm}px`,
      cursor: 'pointer',
      zIndex: '3',
    });
  }

  private along(point: { x: number; y: number }): number {
    return this.brush?.axis === 'y' ? point.y : point.x;
  }

  /** Which edge of the brush (or its body) is at a position along the axis. */
  private gripAt(position: number): 'from' | 'to' | 'body' | null {
    if (!this.span) return null;
    const [from, to] = this.span;
    if (Math.abs(position - from) <= EDGE_GRIP) return 'from';
    if (Math.abs(position - to) <= EDGE_GRIP) return 'to';
    return position > from && position < to ? 'body' : null;
  }

  private readonly onDown = (event: PointerEvent): void => {
    if ((event.pointerType === 'mouse' && event.button !== 0) || event.target === this.resetButton) return;
    this.swallowClick = false;
    const point = eventToSurfacePoint(this.surface, event);
    const region = this.brush?.region ?? this.zoom?.region;
    if (!region || !inside(region, point.x, point.y)) return;
    this.pointers.set(event.pointerId, point);
    this.press = this.pointers.size === 1 ? { ...point, shift: event.shiftKey } : null;
    // A second finger turns a drag into a pinch.
    if (this.pointers.size === 2 && this.zoom) this.begin({ kind: 'pan', last: this.pinch().x }, event.pointerId);
  };

  private readonly onMove = (event: PointerEvent): void => {
    const point = eventToSurfacePoint(this.surface, event);
    if (!this.pointers.has(event.pointerId)) return this.showCursor(point);
    if (this.pointers.size === 2 && this.zoom) {
      const before = this.pinch();
      this.pointers.set(event.pointerId, point);
      const after = this.pinch();
      if (before.spread > 0) this.zoom.zoom(after.spread / before.spread, after.x);
      this.zoom.pan(after.x - before.x);
      return;
    }
    this.pointers.set(event.pointerId, point);
    if (!this.drag && this.press && Math.hypot(point.x - this.press.x, point.y - this.press.y) >= DRAG_THRESHOLD) {
      const drag = this.dragFrom(this.press);
      if (drag) this.begin(drag, event.pointerId);
      this.press = null;
    }
    if (this.drag) this.follow(this.drag, point);
  };

  private pinch(): { x: number; spread: number } {
    const [a, b] = [...this.pointers.values()];
    return { x: (a.x + b.x) / 2, spread: Math.hypot(a.x - b.x, a.y - b.y) };
  }

  /** What a drag starting here does. */
  private dragFrom(press: { x: number; y: number; shift: boolean }): Drag | null {
    if (this.brush && !(press.shift && this.zoom)) {
      const position = this.along(press);
      const grip = this.gripAt(position);
      if (grip === 'body') return { kind: 'move', grab: position, span: this.span! };
      if (grip) return { kind: 'brush', anchor: this.span![grip === 'from' ? 1 : 0] };
      return { kind: 'brush', anchor: position };
    }
    return this.zoom ? { kind: 'pan', last: press.x } : null;
  }

  private begin(drag: Drag, pointerId: number): void {
    if (!this.drag) this.handlers.onDrag(true);
    this.drag = drag;
    this.surface.root.style.cursor = drag.kind === 'brush' ? (this.brush?.axis === 'y' ? 'ns-resize' : 'ew-resize') : 'grabbing';
    try {
      // Keep following a pointer that leaves the chart.
      this.surface.root.setPointerCapture(pointerId);
    } catch {
      // The pointer is already gone, or the host has no capture; moves inside still work.
    }
  }

  private follow(drag: Drag, point: { x: number; y: number }): void {
    if (drag.kind === 'pan') {
      this.zoom?.pan(point.x - drag.last);
      drag.last = point.x;
      return;
    }
    const { region, axis } = this.brush!;
    const [min, max] = axis === 'y' ? [region.y, region.y + region.height] : [region.x, region.x + region.width];
    const position = Math.min(max, Math.max(min, this.along(point)));
    if (drag.kind === 'move') {
      const width = drag.span[1] - drag.span[0];
      const from = Math.min(max - width, Math.max(min, drag.span[0] + position - drag.grab));
      this.span = [from, from + width];
    } else this.span = [Math.min(drag.anchor, position), Math.max(drag.anchor, position)];
    this.placeBox();
    this.liveTimer ??= setTimeout(() => {
      this.liveTimer = undefined;
      if (this.drag && this.brush && this.span) this.handlers.onBrush(this.brush.select(this.span), false);
    }, LIVE_INTERVAL);
  }

  private readonly onUp = (event: PointerEvent): void => {
    if (!this.pointers.delete(event.pointerId)) return;
    this.press = null;
    const { drag } = this;
    if (!drag || this.pointers.size > 0) return;
    this.drag = null;
    this.swallowClick = true;
    this.surface.root.style.cursor = '';
    this.stopLive();
    if (drag.kind !== 'pan' && this.brush && this.span) {
      const value = event.type === 'pointercancel' ? null : this.brush.select(this.span);
      // Settle on what was selected: a brush over categories snaps to them.
      this.span = this.brush.spanOf(value);
      this.placeBox();
      this.handlers.onBrush(value, true);
    }
    this.handlers.onDrag(false);
  };

  private readonly onClick = (event: MouseEvent): void => {
    if (this.swallowClick) {
      this.swallowClick = false;
      event.stopImmediatePropagation();
      return;
    }
    if (!this.brush) return;
    const { x, y } = eventToSurfacePoint(this.surface, event);
    if (inside(this.brush.region, x, y)) this.clearBrush();
  };

  /** Drop the brush, if there is one. */
  clearBrush(): boolean {
    if (!this.span) return false;
    this.span = null;
    this.placeBox();
    this.handlers.onBrush(null, true);
    return true;
  }

  private readonly onDoubleClick = (event: MouseEvent): void => {
    if (!this.zoom) return;
    const { x, y } = eventToSurfacePoint(this.surface, event);
    if (inside(this.zoom.region, x, y)) this.zoom.reset();
  };

  private readonly onWheel = (event: WheelEvent): void => {
    const { zoom } = this;
    // A trackpad pinch arrives as a Ctrl+scroll, which is always meant for the chart.
    if (!zoom || !(zoom.wheel || event.ctrlKey)) return;
    const { x, y } = eventToSurfacePoint(this.surface, event);
    if (!inside(zoom.region, x, y)) return;
    const pixels = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    const changed = sideways
      ? zoom.pan(-event.deltaX * pixels)
      : zoom.zoom(Math.exp(-event.deltaY * pixels * WHEEL_RATE * (event.ctrlKey ? 5 : 1)), x);
    // At the limit the page scrolls on, so the chart never traps the wheel.
    if (changed || event.ctrlKey) event.preventDefault();
  };

  private showCursor(point: { x: number; y: number }): void {
    const { brush, zoom } = this;
    if (!brush && !zoom) return;
    const { style } = this.surface.root;
    if (!inside((brush ?? zoom)!.region, point.x, point.y)) style.cursor = '';
    else if (!brush) style.cursor = 'grab';
    else {
      const grip = this.gripAt(this.along(point));
      style.cursor = grip === 'body' ? 'move' : grip ? (brush.axis === 'y' ? 'ns-resize' : 'ew-resize') : 'crosshair';
    }
  }

  private stopLive(): void {
    clearTimeout(this.liveTimer);
    this.liveTimer = undefined;
  }

  destroy(): void {
    this.stopLive();
    const { root } = this.surface;
    root.removeEventListener('pointerdown', this.onDown);
    root.removeEventListener('pointermove', this.onMove);
    root.removeEventListener('pointerup', this.onUp);
    root.removeEventListener('pointercancel', this.onUp);
    root.removeEventListener('lostpointercapture', this.onUp);
    root.removeEventListener('click', this.onClick, true);
    root.removeEventListener('dblclick', this.onDoubleClick);
    root.removeEventListener('wheel', this.onWheel);
    this.box.remove();
    this.resetButton?.remove();
  }
}
