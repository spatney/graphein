/**
 * Transient surfaces — views of a Surface for frames that must never reach the
 * render report: update-morph tweens and hover-focus repaints. A view paints
 * onto a chosen canvas layer, has no evidence ledger (every renderer guards it
 * with optional chaining), and remembers the surface it belongs to so per-surface
 * state (e.g. the slices a pie last drew) is keyed by the real owner.
 */

import type { CanvasLayer } from './canvasLayer';
import { LabelLedger } from './labelLedger';
import type { Surface } from './surface';

const OWNERS = new WeakMap<object, Surface>();

/**
 * A view of `surface` that paints onto `layer` without touching the evidence
 * ledger. Labels it records land in a throwaway ledger, so the report keeps
 * describing the static frame while tween frames re-lay their labels.
 */
export function transientSurface(surface: Surface, layer: CanvasLayer = surface.marks): Surface {
  const view = Object.create(surface, {
    marks: { value: layer, enumerable: true },
    evidence: { value: undefined, enumerable: true },
    labels: { value: new LabelLedger(), enumerable: true },
  }) as Surface;
  OWNERS.set(view, surfaceOwner(surface));
  return view;
}

/** The surface a (possibly transient) view belongs to. */
export function surfaceOwner(surface: Surface): Surface {
  return OWNERS.get(surface) ?? surface;
}
