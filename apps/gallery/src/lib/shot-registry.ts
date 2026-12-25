import { listChartTypes, starterSpec, type AnySpec, type ChartType } from 'graphein';
import { dashboardStressCases } from '../../../../packages/core/src/runtime/dashboardStress.fixtures';
import { mutationApplicability, type StressMutationId } from '../../../../packages/core/src/runtime/stress.coverage';
import { STRESS_MUTATORS } from '../../../../packages/core/src/runtime/stress.fixtures';
import { allStories, defaultSpec } from '../stories/registry';

export interface ShotEntry {
  id: string;
  kind: 'chart' | 'dashboard';
  type: ChartType | 'dashboard';
  title: string;
  group: string;
  /** Has a committed screenshot. The gallery's stories do; stress fixtures and starters don't. */
  canonical: boolean;
  spec: AnySpec;
}

/** Everything the screenshot harness can address as `?shot=<id>`. */
export async function loadShotRegistry(): Promise<Map<string, ShotEntry>> {
  await Promise.all(allStories.map((story) => story.load?.()));
  const entries = new Map<string, ShotEntry>();
  const add = (id: string, title: string, group: string, canonical: boolean, spec: AnySpec) =>
    entries.set(id, { id, kind: spec.type === 'dashboard' ? 'dashboard' : 'chart', type: spec.type, title, group, canonical, spec });

  for (const story of allStories) add(story.id, story.title, story.group, true, defaultSpec(story));
  const shown = new Set([...entries.values()].map((entry) => entry.type));
  for (const { type, example } of listChartTypes()) if (!shown.has(type)) add(`starter-${type}`, type, 'Starters', false, example);
  for (const { id, sizeId, spec } of dashboardStressCases()) {
    if (sizeId === 'page' && !id.startsWith('catalog-')) add(`dashboard-stress-${id}`, id.replaceAll('-', ' '), 'Stress fixtures', false, spec);
  }
  return entries;
}

/** The entry's own spec, or its type's starter spec put through one of the library's hostile-data cases. */
export function shotSpec(entry: ShotEntry, dataCase: StressMutationId): AnySpec {
  if (dataCase === 'baseline') return entry.spec;
  if (entry.type === 'dashboard' || !mutationApplicability(entry.type, dataCase).applicable) throw new Error(`${dataCase} does not apply to ${entry.type}`);
  const spec = STRESS_MUTATORS.find(({ id }) => id === dataCase)?.apply(starterSpec(entry.type));
  if (!spec) throw new Error(`No fixture for ${entry.type}/${dataCase}`);
  return spec;
}
