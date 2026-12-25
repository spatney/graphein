import { render } from 'graphein';
import { createChart } from './createChart';

export type { ChartProps } from './createChart';

/**
 * Declarative React wrapper around the Graphein core runtime.
 *
 * Renders a container `<div>` that fills its parent (override via `style`) and
 * draws `spec` into it. Pass a new `spec` to update; unmounting tears the chart
 * down. Give the parent an explicit size for best results.
 *
 * ```tsx
 * <div style={{ height: 360 }}>
 *   <Chart spec={{ type: 'line', data, encoding: { x, y } }} />
 * </div>
 * ```
 */
export const Chart = /* @__PURE__ */ createChart(render);
