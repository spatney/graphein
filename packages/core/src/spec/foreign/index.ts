/**
 * Specs written for other chart libraries, as the Graphein specs that mean the
 * same. Language models have seen far more of those libraries than of this one,
 * so they often answer in their shape.
 */

import type { ChartSpec } from '../types';
import type { DashboardSpec } from '../dashboard';
import { translateChartjs } from './chartjs';
import { foreignLibrary, type ForeignLibrary } from './detect';
import { translateEcharts } from './echarts';
import { translateHighcharts } from './highcharts';
import { translatePlotly } from './plotly';
import { compact, isPlaced, object, objects, type Drop, type Json } from './shared';
import { translateVegaLite } from './vegaLite';

/** A spec for another chart library, rewritten for this one. */
export interface Translation {
  /** The library the spec was written for. */
  from: 'Vega-Lite' | 'Chart.js' | 'Plotly' | 'ECharts' | 'Highcharts';
  /** The equivalent Graphein chart or dashboard spec. */
  spec: ChartSpec | DashboardSpec;
  /** Settings with no counterpart here, by their path in the original. */
  dropped: string[];
}

const TRANSLATORS: Record<ForeignLibrary, (input: Json, drop: Drop) => Json | undefined> = {
  'Vega-Lite': translateVegaLite,
  'Chart.js': translateChartjs,
  Plotly: translatePlotly,
  ECharts: translateEcharts,
  Highcharts: translateHighcharts,
};

/** A spec with what a reader looks for first at the start, and nothing in it that is unset or malformed. */
function tidy({ type, title, description, data, transform, encoding, annotations, views, ...rest }: Json): Json {
  const placed = objects(annotations).filter(isPlaced);
  return compact({
    type, title, description, data, transform, encoding, ...rest,
    annotations: placed.length > 0 ? placed : undefined,
    views: views && objects(views).map((view) => ({ ...view, spec: tidy(object(view.spec)) })),
  });
}

/**
 * Rewrite a Vega-Lite, Chart.js, Plotly, ECharts or Highcharts spec as an
 * equivalent Graphein spec. Null when `input` is not recognisably one of those,
 * or has nothing Graphein can draw. Pure and total: the input is never changed,
 * its rows are shared where they are already tidy, and malformed input gives null.
 */
export function translateSpec(input: unknown): Translation | null {
  try {
    const from = foreignLibrary(input);
    if (!from) return null;
    const dropped = new Set<string>();
    const translated = TRANSLATORS[from](input as Json, (path) => dropped.add(path));
    if (!translated) return null;
    return { from, spec: tidy(translated) as unknown as ChartSpec | DashboardSpec, dropped: [...dropped] };
  } catch {
    // Input that only resembles a spec, such as options of the wrong type nested deeper than a stack allows.
    return null;
  }
}
