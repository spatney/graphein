import { CanvasLayer } from './canvasLayer';
import { createDiv, fillParentStyle, setStyle } from './dom';
import { getDevicePixelRatio } from './env';
import { LabelLedger } from './labelLedger';
import { EvidenceLedger } from './evidence';

/**
 * A rendering Surface mounted inside a user-provided container. It owns a stack
 * of layers:
 *   - `marks`        : static Canvas2D layer for data marks + gridlines
 *   - `interaction`  : Canvas2D layer for hover/crosshair (redrawn cheaply)
 *   - `overlay`      : HTML layer for crisp text (axis labels, legend, tooltip)
 *
 * The Surface creates a single wrapper element it fully owns, so it never
 * clobbers other content in the container.
 */
export class Surface {
  readonly container: HTMLElement;
  readonly root: HTMLDivElement;
  readonly marks: CanvasLayer;
  readonly interaction: CanvasLayer;
  readonly overlay: HTMLDivElement;
  /** Visually-hidden container for the screen-reader data-table fallback. */
  readonly a11y: HTMLDivElement;
  width = 0;
  height = 0;
  dpr = 1;
  /**
   * When true, overlay text (axis labels, titles, legends, annotation labels) is
   * painted onto the `marks` canvas instead of the HTML overlay. Set by headless
   * renderers (`@graphein/node`) where there is no DOM to host crisp text.
   * Defaults to false (browser).
   */
  headless = false;
  /**
   * Every overlay label drawn during the current pass, recorded by the text
   * helpers in `axes/draw.ts` and `charts/chrome.ts`. The render report reads it
   * to detect clipped and colliding text for any chart type, cartesian or not.
   */
  readonly labels = new LabelLedger();
  /** Logical marks and bounded geometry/paint counters for the current pass. */
  readonly evidence = new EvidenceLedger();
  /** DOM visuals may refresh measurements after scrolling or an in-place control change. */
  collectEvidence?: () => void;

  constructor(container: HTMLElement) {
    this.container = container;
    this.root = createDiv('graphein-root', {
      position: 'relative',
      width: '100%',
      height: '100%',
      overflow: 'hidden',
    });

    const marksCanvas = document.createElement('canvas');
    marksCanvas.className = 'graphein-layer-marks';
    setStyle(marksCanvas, { ...fillParentStyle });

    const interactionCanvas = document.createElement('canvas');
    interactionCanvas.className = 'graphein-layer-interaction';
    setStyle(interactionCanvas, { ...fillParentStyle, pointerEvents: 'none' });

    this.overlay = createDiv('graphein-layer-overlay', {
      ...fillParentStyle,
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
    });

    // Off-screen (visually hidden) host for the screen-reader data-table
    // fallback. Present to assistive tech, invisible on screen.
    this.a11y = createDiv('graphein-a11y', {
      position: 'absolute',
      width: '1px',
      height: '1px',
      overflow: 'hidden',
      clip: 'rect(0 0 0 0)',
      clipPath: 'inset(50%)',
      whiteSpace: 'nowrap',
      border: '0',
      margin: '-1px',
      padding: '0',
    });

    this.root.appendChild(marksCanvas);
    this.root.appendChild(interactionCanvas);
    this.root.appendChild(this.overlay);
    this.root.appendChild(this.a11y);

    this.marks = new CanvasLayer(marksCanvas);
    this.interaction = new CanvasLayer(interactionCanvas);
    container.appendChild(this.root);
  }

  resize(width: number, height: number, dpr: number = getDevicePixelRatio()): void {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.marks.resize(width, height, dpr);
    this.interaction.resize(width, height, dpr);
    setStyle(this.overlay, { width: `${width}px`, height: `${height}px` });
    this.evidence.reset({ width: this.width, height: this.height }, 0, undefined, undefined, this.marks.backingStoreEvidence());
  }

  /** Clear both canvas layers, empty the HTML overlay, and reset the ledger. */
  clear(): void {
    this.marks.clear();
    this.interaction.clear();
    this.overlay.replaceChildren();
    this.labels.clear();
    this.evidence.reset({ width: this.width, height: this.height }, 0, undefined, undefined, this.marks.backingStoreEvidence());
    this.collectEvidence = undefined;
  }

  /** Remove all DOM created by this Surface. */
  destroy(): void {
    try {
      this.clear();
    } finally {
      this.root.remove();
    }
  }
}
