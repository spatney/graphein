import type { ChartType } from '../types';
import { isObject, type Reporter } from './common';

const MEASURED_TYPES: readonly string[] = ['line', 'area', 'bar', 'scatter'];
const ZOOMABLE_TYPES: readonly string[] = ['line', 'area', 'scatter', 'candlestick'];

/** Point out mark options that are well-formed but do nothing here, or would mislead. */
export function validateMarks(type: ChartType, spec: Record<string, unknown>, warn: Reporter): void {
  const encoding = isObject(spec.encoding) ? spec.encoding : {};
  const stacked = (type === 'bar' || type === 'area') && !!spec.stack;
  if (stacked && isObject(encoding.y) && isObject(encoding.y.scale) && encoding.y.scale.type === 'log') {
    warn('encoding.y.scale.type', 'Stacked segments start where the one below ends, so their lengths are not comparable on a log scale. Use a linear scale or unstack the series.');
  }
  validateRange(type, stacked, encoding, warn);
  if (spec.zoom) validateZoom(type, spec.zoom, encoding, warn);
}

function validateRange(type: ChartType, stacked: boolean, encoding: Record<string, unknown>, warn: Reporter): void {
  if (encoding.y2 !== undefined) {
    if (type !== 'bar' && type !== 'area') {
      warn('encoding.y2', `"y2" is only drawn on bar and area charts; ignored for "${type}". For a band around a line, use "yMin" and "yMax".`);
    } else if (stacked) warn('stack', 'Ranges from "y" to "y2" have fixed ends, so they are not stacked.');
  }
  for (const channel of ['yMin', 'yMax'] as const) {
    if (encoding[channel] === undefined) continue;
    if (!MEASURED_TYPES.includes(type)) warn(`encoding.${channel}`, `"${channel}" is only drawn on line, area, bar and scatter charts; ignored for "${type}".`);
    else if (stacked || encoding.y2 !== undefined) {
      warn(`encoding.${channel}`, `Uncertainty is drawn around a single value, so "${channel}" is ignored on ${stacked ? 'stacked' : 'range'} marks.`);
    }
  }
}

function validateZoom(type: ChartType, zoom: unknown, encoding: Record<string, unknown>, warn: Reporter): void {
  const xType = isObject(encoding.x) ? encoding.x.type : undefined;
  if (!ZOOMABLE_TYPES.includes(type)) warn('zoom', `Zooming needs a continuous x-axis (line, area, scatter, candlestick); ignored for "${type}".`);
  else if (xType !== 'nominal' && xType !== 'ordinal') return;
  else if (type !== 'candlestick') warn('zoom', 'Zooming needs a continuous x-axis; this one holds categories, so "zoom" has no effect.');
  else if (isObject(zoom) && zoom.param !== undefined) {
    warn('zoom.param', 'Evenly spaced periods have no range to share, so this chart zooms by itself. Use type:"temporal" on x to link charts.');
  }
}
