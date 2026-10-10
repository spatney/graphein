export function prefersReducedMotion(): boolean {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/**
 * Interaction motion (hover glides, tooltip transitions) follows the OS
 * reduced-motion setting and the global screenshot/automation kill-switch.
 */
export function interactionMotionDisabled(): boolean {
  return prefersReducedMotion() || globalThis.__GRAPHEIN_DISABLE_ANIM === true;
}
