import type { AnyRenderReport } from 'graphein';

/** How tall a page has to be to show all of its views. The report says so when it was drawn with less room. */
export function neededHeight(report: AnyRenderReport): number | undefined {
  const clipped = report.diagnostics.find(({ code }) => code === 'view-clipped');
  return (clipped?.details as { neededSize?: { height: number } } | undefined)?.neededSize?.height;
}
