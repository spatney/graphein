/** Files to take away: a chart's rows, and anything else as a download. */
import { toCSV, type AnySpec, type ChartInstance, type Datum } from 'graphein';
import type { LiveChart } from '../lib/engine';

export function save(content: Blob | string, name: string, type = 'text/plain'): void {
  const url = URL.createObjectURL(typeof content === 'string' ? new Blob([content], { type: `${type};charset=utf-8` }) : content);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A dashboard's rows are the ones its views share. */
export const csvOf = (chart: LiveChart): string =>
  chart.spec.type === 'dashboard' ? toCSV((chart.spec as AnySpec & { data?: Datum[] }).data ?? []) : (chart as ChartInstance).toCSV();
