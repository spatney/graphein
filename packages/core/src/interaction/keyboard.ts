/**
 * Keyboard access to a chart's marks.
 *
 * Tab reaches the chart; arrows step through its marks, showing the same tooltip
 * and highlight as the pointer and reading them out; Enter or Space picks, and
 * Escape lets go. Charts say where their marks are ({@link InteractionModel.steps});
 * the rest are probed, so every hoverable chart is reachable without more work.
 */

import { createDiv, setStyle } from '../render/dom';
import type { Surface } from '../render/surface';
import type { InteractionController } from './controller';
import type { Hover, HoverSteps, InteractionModel } from './types';

/** Zooming from the keyboard, for charts that support it. */
export interface KeyboardZoom {
  /** Enlarge around a pixel (the focused mark), or the middle when there is none. */
  zoom(factor: number, at?: number): void;
  /** Move by a share of what is in view. */
  pan(share: number): void;
  reset(): void;
}

export interface KeyboardHandlers {
  /** Escape with nothing focused: drop the brush or selection. */
  onEscape(): void;
}

const PROBE_COLUMNS = 48;
const PROBE_ROWS = 32;

/** Find a chart's marks by looking for them on a grid; each is entered where most of it is. */
function probe(model: InteractionModel): HoverSteps {
  const { region } = model;
  const found = new Map<string, Array<{ x: number; y: number }>>();
  for (let row = 0; row < PROBE_ROWS; row++) {
    for (let column = 0; column < PROBE_COLUMNS; column++) {
      const point = {
        x: region.x + (region.width * (column + 0.5)) / PROBE_COLUMNS,
        y: region.y + (region.height * (row + 0.5)) / PROBE_ROWS,
      };
      const key = model.hitTest(point.x, point.y)?.key;
      if (key === undefined) continue;
      const points = found.get(key);
      if (points) points.push(point);
      else found.set(key, [point]);
    }
  }
  const centers = [...found.values()].map((points) => {
    const x = points.reduce((sum, p) => sum + p.x, 0) / points.length;
    const y = points.reduce((sum, p) => sum + p.y, 0) / points.length;
    // The middle of a ring or a bent shape can lie outside it, so use the nearest point that is not.
    return points.reduce((best, p) => (Math.hypot(p.x - x, p.y - y) < Math.hypot(best.x - x, best.y - y) ? p : best));
  });
  const line = region.height / 12;
  return centers.sort((a, b) => Math.round(a.y / line) - Math.round(b.y / line) || a.x - b.x).map((point) => [point]);
}

/** A hover as one sentence. */
export function describeHover({ content }: Hover): string {
  const rows = content.rows.map(({ label, value }) => `${label} ${value}`.trim()).join(', ');
  return [content.title, rows].filter(Boolean).join(': ');
}

export class KeyboardNavigator {
  private model: InteractionModel | null = null;
  private steps: HoverSteps | null = null;
  private zoom: KeyboardZoom | null = null;
  private at: { step: number; mark: number } | null = null;
  private readonly live: HTMLDivElement;

  constructor(
    private readonly surface: Surface,
    private readonly controller: InteractionController,
    private readonly handlers: KeyboardHandlers,
  ) {
    const { root } = surface;
    this.live = createDiv('graphein-live');
    this.live.setAttribute('aria-live', 'polite');
    setStyle(this.live, {
      position: 'absolute',
      width: '1px',
      height: '1px',
      overflow: 'hidden',
      clipPath: 'inset(50%)',
      whiteSpace: 'nowrap',
    });
    root.appendChild(this.live);
    root.addEventListener('keydown', this.onKey);
    root.addEventListener('blur', this.onBlur);
    root.addEventListener('pointermove', this.onPointer);
  }

  /** Take on the frame just drawn; a chart with nothing to reach leaves the tab order. */
  update(model: InteractionModel | null, zoom: KeyboardZoom | null): void {
    this.model = model;
    this.steps = null;
    this.zoom = zoom;
    const { root } = this.surface;
    if (model || zoom) {
      root.tabIndex = 0;
      root.style.outlineOffset = '-2px';
    } else root.removeAttribute('tabindex');
    // The same mark may have moved: focus it again where it is now.
    if (this.at) this.go(this.at.step, this.at.mark, false);
  }

  private marks(): HoverSteps {
    if (!this.steps) this.steps = this.model ? (this.model.steps?.() ?? probe(this.model)) : [];
    return this.steps;
  }

  private go(step: number, mark: number, announce = true): void {
    const steps = this.marks();
    if (steps.length === 0) return;
    const at = Math.min(steps.length - 1, Math.max(0, step));
    this.at = { step: at, mark: Math.min(steps[at].length - 1, Math.max(0, mark)) };
    const hover = this.controller.hoverAt(steps[at][this.at.mark]);
    if (hover && announce) this.live.textContent = describeHover(hover);
  }

  private readonly onKey = (event: KeyboardEvent): void => {
    // Controls inside a chart (slicers, table headers) handle their own keys.
    if (event.target !== this.surface.root || event.ctrlKey || event.metaKey || event.altKey) return;
    if (this.handle(event.key, event.shiftKey)) event.preventDefault();
  };

  private handle(key: string, shift: boolean): boolean {
    const { zoom, at } = this;
    const point = at ? this.marks()[at.step]?.[at.mark] : undefined;
    switch (key) {
      case 'ArrowRight':
      case 'ArrowLeft': {
        const direction = key === 'ArrowRight' ? 1 : -1;
        if (shift && zoom) zoom.pan(direction * 0.2);
        else this.go(at ? at.step + direction : direction > 0 ? 0 : Infinity, at?.mark ?? 0);
        return true;
      }
      case 'ArrowDown':
      case 'ArrowUp': {
        const direction = key === 'ArrowDown' ? 1 : -1;
        // Within a step first; a chart with one mark per step moves on to the next.
        const single = this.marks().every((marks) => marks.length === 1);
        if (!at) this.go(0, direction > 0 ? 0 : Infinity);
        else if (single) this.go(at.step + direction, 0);
        else this.go(at.step, at.mark + direction);
        return true;
      }
      case 'Home':
      case 'End':
        this.go(key === 'Home' ? 0 : Infinity, at?.mark ?? 0);
        return true;
      case 'Enter':
      case ' ':
        if (point) this.controller.pickAt(point);
        return point !== undefined;
      case 'Escape':
        if (at) this.release();
        else this.handlers.onEscape();
        return true;
      case '+':
      case '=':
      case '-':
        zoom?.zoom(key === '-' ? 1 / 1.5 : 1.5, point?.x);
        return zoom !== null;
      case '0':
        zoom?.reset();
        return zoom !== null;
      default:
        return false;
    }
  }

  private release(): void {
    this.at = null;
    this.live.textContent = '';
    this.controller.hoverAt(null);
  }

  private readonly onBlur = (): void => {
    if (this.at) this.release();
  };

  /** The pointer took over; the next arrow key starts from the beginning. */
  private readonly onPointer = (): void => {
    this.at = null;
  };

  destroy(): void {
    const { root } = this.surface;
    root.removeEventListener('keydown', this.onKey);
    root.removeEventListener('blur', this.onBlur);
    root.removeEventListener('pointermove', this.onPointer);
    this.live.remove();
  }
}
