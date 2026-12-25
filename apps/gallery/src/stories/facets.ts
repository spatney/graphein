/** The ways to narrow the contact sheet: the question a chart answers, and what its spec uses. */
import type { AnySpec } from 'graphein';
import type { Question } from './types';

export const QUESTIONS: { id: Question; label: string }[] = [
  { id: 'change', label: 'Change over time' },
  { id: 'compare', label: 'Comparison' },
  { id: 'distribution', label: 'Distribution' },
  { id: 'relationship', label: 'Relationship' },
  { id: 'part', label: 'Part of a whole' },
  { id: 'flow', label: 'Flow' },
  { id: 'place', label: 'Place' },
  { id: 'goal', label: 'Progress to a goal' },
  { id: 'number', label: 'A single number' },
  { id: 'table', label: 'Table' },
  { id: 'page', label: 'Filters and dashboards' },
];

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields => (value && typeof value === 'object' ? (value as Fields) : {});
const list = (value: unknown): Fields[] => (Array.isArray(value) ? value.map(record) : []);

interface Capability {
  id: string;
  label: string;
  /** Whether a chart's spec uses it. A dashboard uses whatever its views use. */
  uses(spec: Fields, encoding: Fields): boolean;
}

export const CAPABILITIES: Capability[] = [
  { id: 'labels', label: 'Value labels', uses: (spec, encoding) => Boolean(spec.labels) || 'label' in encoding },
  { id: 'annotations', label: 'Annotations', uses: (spec) => list(spec.annotations).length > 0 || Boolean(spec.insights) },
  { id: 'trend', label: 'Trend lines', uses: (spec) => Boolean(spec.trendline) },
  { id: 'uncertainty', label: 'Uncertainty', uses: (spec, encoding) => 'yMin' in encoding || Boolean(record(spec.trendline).confidence) },
  { id: 'ranges', label: 'Ranges', uses: (_spec, encoding) => 'y2' in encoding },
  { id: 'stack', label: 'Stacking', uses: (spec) => Boolean(spec.stack) || list(spec.layers).some((layer) => layer.stack) },
  { id: 'facets', label: 'Small multiples', uses: (spec) => Boolean(spec.facet) },
  { id: 'axes', label: 'Second axis', uses: (spec) => list(spec.layers).some((layer) => layer.axis === 'right') },
  { id: 'zoom', label: 'Zoom and pan', uses: (spec) => Boolean(spec.zoom) },
  { id: 'linked', label: 'Linked charts', uses: (spec) => spec.type === 'dashboard' },
  {
    id: 'cells',
    label: 'Charts in cells',
    uses: (spec) => [...list(spec.columns), ...list(spec.values)].some((column) => column.conditionalFormat || column.sparkline),
  },
  { id: 'big', label: '5,000 rows or more', uses: (spec) => list(spec.data).length >= 5000 },
];

export function capabilitiesOf(spec: AnySpec): string[] {
  const specs = [spec as unknown as Fields, ...(spec.type === 'dashboard' ? spec.views.map((view) => view.spec as unknown as Fields) : [])];
  return CAPABILITIES.filter((capability) => specs.some((each) => capability.uses(each, record(each.encoding)))).map(({ id }) => id);
}
