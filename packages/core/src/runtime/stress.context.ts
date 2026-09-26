import { measureText } from '../render/text';
import { createCanvasStub } from '../test/canvasStub';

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
  const stub = createCanvasStub({
    width,
    height,
    measure: (text, font) => measureText(String(text), font).width,
    onCall(name, args) {
      if (PAINT_OPS.has(name)) paints += 1;
      if (GEOMETRY_OPS.has(name) && args.some((arg) => typeof arg === 'number' && !Number.isFinite(arg))) {
        if (invalidGeometry.length < 4) invalidGeometry.push(`${name}(${args.map(String).join(', ')})`);
      }
    },
  });
  return { ctx: stub.ctx, paints: () => paints, invalidGeometry };
}
