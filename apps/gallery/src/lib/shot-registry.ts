import { listChartTypes, starterSpec, type ChartSpec, type ChartType, type DashboardSpec } from 'graphein';
import { dashboardDemo, slicerSpecs } from '../content/interactive';
import { allStories } from '../stories/registry';
import { defaultArgs } from '../stories/types';
import { DEMOS, type Variant } from '../pages/animDemos';
import { STRESS_MUTATORS, STRESS_SIZES } from '../../../../packages/core/src/runtime/stress.fixtures';
import { dashboardStressCases } from '../../../../packages/core/src/runtime/dashboardStress.fixtures';
import { mutationApplicability, stressExpectation, STRESS_MUTATION_IDS, type StressMutationId } from '../../../../packages/core/src/runtime/stress.coverage';

function compactDashboardShot(): DashboardSpec {
  const base = dashboardDemo();
  const pick = (id: string) => {
    const view = base.views.find((candidate) => candidate.id === id);
    if (!view) throw new Error(`Missing dashboard view: ${id}`);
    return view;
  };
  return {
    ...base,
    title: undefined,
    subtitle: undefined,
    layout: { cols: 12, density: 'compact', padding: 4 },
    views: [
      { ...pick('region'), w: 12, h: 1 },
      { ...pick('total'), subtitle: undefined, w: 6, h: 2 },
      { ...pick('units'), subtitle: undefined, w: 6, h: 2 },
      { ...pick('by-region'), subtitle: undefined, w: 6, h: 2 },
      { ...pick('share'), subtitle: undefined, w: 6, h: 2 },
    ],
  };
}

export interface ShotEntry {
  id: string;
  kind: 'chart' | 'dashboard';
  type: ChartType | 'dashboard';
  title: string;
  group: string;
  /** Only existing reviewed story entries participate in canonical PNG comparisons. */
  canonical: boolean;
  spec: ChartSpec | DashboardSpec;
  build?: (variant: Variant) => ChartSpec;
}

/** Stories, motion demos, controls, and starters share one addressable inventory. */
export function buildShotRegistry(): Map<string, ShotEntry> {
  const map = new Map<string, ShotEntry>();
  for (const story of allStories) {
    const spec = story.spec(defaultArgs(story));
    map.set(story.id, { id: story.id, kind: 'chart', type: spec.type, title: story.title, group: story.group, canonical: true, spec });
  }
  for (const demo of DEMOS) {
    const spec = demo.build(0);
    const id = `animation-${demo.id}`;
    map.set(id, { id, kind: 'chart', type: spec.type, title: demo.label, group: demo.group, canonical: false, spec, build: demo.build });
  }
  for (const slicer of slicerSpecs()) {
    const spec = slicer.spec();
    map.set(slicer.id, { id: slicer.id, kind: 'chart', type: spec.type, title: slicer.title, group: 'Controls & dashboards', canonical: false, spec });
  }
  for (const info of listChartTypes()) {
    if ([...map.values()].some((entry) => entry.type === info.type)) continue;
    const id = `starter-${info.type}`;
    map.set(id, { id, kind: 'chart', type: info.type, title: info.type, group: 'Controls & dashboards', canonical: false, spec: info.example });
  }
  map.set('dashboard-cockpit', { id: 'dashboard-cockpit', kind: 'dashboard', type: 'dashboard', title: 'Revenue dashboard', group: 'Controls & dashboards', canonical: true, spec: compactDashboardShot() });
  for (const fixture of dashboardStressCases().filter((entry) => entry.sizeId === 'page' && !entry.id.startsWith('catalog-'))) {
    const id = `dashboard-stress-${fixture.id}`;
    map.set(id, { id, kind: 'dashboard', type: 'dashboard', title: `Dashboard · ${fixture.id.replaceAll('-', ' ')}`, group: 'Controls & dashboards', canonical: false, spec: fixture.spec });
  }
  return map;
}

export const VISUAL_SIZES = STRESS_SIZES;

export function visualDataCases(type: ChartType | 'dashboard') {
  if (type === 'dashboard') return [{ id: 'baseline' as const, label: 'Selected dashboard', reason: 'Use Example to choose the shared ordinary, empty, heterogeneous, or dense dashboard fixtures. Each view has its own outcome.', outcome: 'view-specific' }];
  return STRESS_MUTATION_IDS
    .filter((id) => mutationApplicability(type, id).applicable)
    .map((id) => ({
      id,
      label: id === 'baseline' ? 'Story data' : id.replaceAll('-', ' '),
      reason: mutationApplicability(type, id).reason,
      outcome: stressExpectation(type, id, 'default').render,
    }));
}

export function visualCaseSpec(entry: ShotEntry, dataCase: StressMutationId = 'baseline', variant: Variant = 0): ChartSpec | DashboardSpec {
  if (dataCase === 'baseline') return entry.build?.(variant) ?? entry.spec;
  if (entry.type === 'dashboard' || !mutationApplicability(entry.type, dataCase).applicable) {
    throw new Error(`${dataCase} does not apply to ${entry.type}`);
  }
  const spec = STRESS_MUTATORS.find(({ id }) => id === dataCase)?.apply(starterSpec(entry.type));
  if (!spec) throw new Error(`Missing declared fixture: ${entry.type}/${dataCase}`);
  return spec;
}

export function shotSpec(id: string, dataCase: StressMutationId = 'baseline'): ShotEntry | undefined {
  const entry = buildShotRegistry().get(id);
  return entry ? { ...entry, spec: visualCaseSpec(entry, dataCase) } : undefined;
}

/** Keep the existing rich motion demos, adding every otherwise undiscoverable visual. */
export function playgroundVisuals(): ShotEntry[] {
  const entries = [...buildShotRegistry().values()];
  const choices = entries.filter((entry) => entry.build);
  for (const entry of entries) {
    if (!choices.some(({ type }) => type === entry.type)) choices.push(entry);
  }
  return choices;
}
