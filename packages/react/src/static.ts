/**
 * `@graphein/react/static` — charts as plain markup.
 *
 * `<StaticChart>` renders a spec to inline SVG with no hooks into the DOM, so it
 * works in server components and static sites, and ships no JavaScript to the
 * browser. Use `<Chart>` when readers should hover, select or zoom.
 */
import { createElement, useId, type HTMLAttributes, type ReactElement } from 'react';
import { renderToSVG, type ChartSpec, type DashboardSpec } from 'graphein';

export interface StaticChartProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'dangerouslySetInnerHTML'> {
  /** The chart or dashboard to draw. */
  spec: ChartSpec | DashboardSpec;
  /** Width in CSS pixels (default: the spec's `dimensions.width`, else 800). */
  width?: number;
  /** Height in CSS pixels (default: the spec's `dimensions.height`, else 500). */
  height?: number;
}

/**
 * A chart as inline SVG.
 *
 * ```tsx
 * import { StaticChart } from '@graphein/react/static';
 *
 * export default async function Page() {
 *   return <StaticChart spec={{ type: 'bar', data: await sales(), encoding }} width={640} height={360} />;
 * }
 * ```
 */
export function StaticChart({ spec, width, height, ...divProps }: StaticChartProps): ReactElement {
  // Ids inside the SVG are global to the page, so each chart needs its own.
  const idPrefix = `gx${useId().replace(/\W/g, '')}`;
  const { svg } = renderToSVG(spec, { width, height, idPrefix });
  return createElement('div', { ...divProps, dangerouslySetInnerHTML: { __html: svg } });
}
