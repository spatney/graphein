/** The element the travelling chart leaves, and the one it arrives in, share this name. */
const NAME = 'chart';

let arrived: (() => void) | undefined;

/** The stage calls this once its chart is on screen, which ends the journey started by `carry`. */
export function chartArrived(): void {
  arrived?.();
  arrived = undefined;
}

/** True between `carry` and `chartArrived`: the chart is on its way and should appear finished. */
export const isCarrying = () => arrived !== undefined;

/**
 * Follows a link while the chart in `from` moves to its place on the next page. Without
 * support for view transitions, or for readers who prefer less motion, it just follows the link.
 */
export function carry(from: HTMLElement, go: () => void): void {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!document.startViewTransition || calm) {
    go();
    return;
  }
  from.style.setProperty('view-transition-name', NAME);
  const transition = document.startViewTransition(
    () =>
      new Promise<void>((resolve) => {
        arrived = resolve;
        // Never hold the page still for longer than a reader would notice.
        setTimeout(chartArrived, 700);
        go();
      }),
  );
  void transition.finished.finally(() => from.style.removeProperty('view-transition-name'));
}
