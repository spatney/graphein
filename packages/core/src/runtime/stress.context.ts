const GEOMETRY_OPS = new Set([
  'arc', 'arcTo', 'ellipse', 'moveTo', 'lineTo', 'rect', 'roundRect',
  'fillRect', 'strokeRect', 'clearRect', 'bezierCurveTo', 'quadraticCurveTo',
  'translate', 'scale', 'rotate', 'transform', 'setTransform', 'fillText', 'strokeText', 'drawImage',
]);
const PAINT_OPS = new Set(['fill', 'stroke', 'fillRect', 'strokeRect', 'fillText', 'strokeText', 'drawImage']);

/** All corpus rows are flat JSON: freezing them catches renderer-side data "repairs". */
export function freezeStressData(spec: unknown): void {
  if (!spec || typeof spec !== 'object') return;
  const node = spec as { data?: unknown; views?: unknown };
  if (Array.isArray(node.data) && !Object.isFrozen(node.data)) {
    for (const row of node.data) if (row && typeof row === 'object') Object.freeze(row);
    Object.freeze(node.data);
  }
  if (Array.isArray(node.views)) {
    for (const view of node.views) {
      if (view && typeof view === 'object') freezeStressData(view.spec);
    }
  }
}

/** Independent geometry probe: canvas calls must remain finite even if report() says ok. */
export function stressContext(width: number, height: number) {
  let paints = 0;
  const invalidGeometry: string[] = [];
  const grad = { addColorStop() {} };
  const data: Record<string, unknown> = {
    canvas: { width, height },
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    createPattern: () => null,
    // Canvas fitters and label-ledger bounds must use the same fallback font metrics.
    measureText: (text: string) => measureText(String(text), String(data.font)),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    setLineDash() {},
  };
  const styleKeys = ['globalAlpha', 'fillStyle', 'strokeStyle', 'lineWidth', 'font', 'textAlign', 'textBaseline'];
  const stack: Record<string, unknown>[] = [];
  data.save = () => stack.push(Object.fromEntries(styleKeys.map((key) => [key, data[key]])));
  data.restore = () => {
    const state = stack.pop();
    if (state) Object.assign(data, state);
  };
  const ctx = new Proxy(data, {
    get(target, property: string) {
      if (property in target) return target[property];
      return (...args: unknown[]) => {
        if (PAINT_OPS.has(property)) paints += 1;
        if (GEOMETRY_OPS.has(property) && args.some((arg) => typeof arg === 'number' && !Number.isFinite(arg))) {
          if (invalidGeometry.length < 4) invalidGeometry.push(`${property}(${args.map(String).join(', ')})`);
        }
        return undefined;
      };
    },
    set(target, property, value) {
      target[property as string] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, paints: () => paints, invalidGeometry };
}
import { measureText } from '../render/text';
