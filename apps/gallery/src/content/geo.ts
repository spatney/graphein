import type { GeoFeatureCollection } from 'graphein';

/**
 * State outlines, fetched on demand because they weigh more than the rest of the stories
 * together. `albers` is already projected, with Alaska and Hawaii inset; `degrees` is
 * longitude and latitude.
 */
let outlines: { albers: GeoFeatureCollection; degrees: GeoFeatureCollection } | undefined;

export async function loadUsStates(): Promise<void> {
  if (outlines) return;
  const [albers, degrees] = await Promise.all([import('./us-states.albers.json'), import('./us-states.geo.json')]);
  outlines = {
    albers: albers.default as unknown as GeoFeatureCollection,
    degrees: degrees.default as unknown as GeoFeatureCollection,
  };
}

function loaded() {
  if (!outlines) throw new Error('Await loadUsStates() before reading the state outlines.');
  return outlines;
}

export const usStatesAlbers = (): GeoFeatureCollection => loaded().albers;

/** The 48 adjoining states and D.C., in degrees. */
export function lower48(): GeoFeatureCollection {
  const apart = ['Alaska', 'Hawaii', 'Puerto Rico'];
  return {
    type: 'FeatureCollection',
    features: loaded().degrees.features.filter((feature) => !apart.includes(String(feature.properties?.name))),
  };
}

/** The states in the order of their outlines, which seeded data depends on. */
export const usStateNames = (): string[] =>
  loaded()
    .albers.features.map((feature) => String(feature.properties?.name ?? ''))
    .filter((name) => name && name !== 'Puerto Rico');
