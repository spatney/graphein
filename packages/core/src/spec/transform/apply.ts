/** The transform pipeline: dispatch each step by its operator key, in order. */

import type { Datum } from '../../types';
import type { Transform, TransformKind } from './types';
import { transformKind } from './types';
import { applyAggregate } from './aggregate';
import { applyBin } from './bin';
import { applyCalculate } from './calculate';
import { applyDensity } from './density';
import { applyFilter } from './filter';
import { applyFold } from './fold';
import { applyParse } from './parse';
import { applyImpute, applyLookup, applyPivot } from './reshape';
import { applyLimit, applySort, applyTop } from './sort';
import { applyTimeUnit } from './timeUnit';
import { applyWindow } from './window';

const STEPS: { [K in TransformKind]: (step: Extract<Transform, Record<K, unknown>>, data: Datum[]) => Datum[] } = {
  aggregate: applyAggregate,
  bin: applyBin,
  filter: applyFilter,
  fold: applyFold,
  timeUnit: applyTimeUnit,
  calculate: applyCalculate,
  limit: applyLimit,
  top: applyTop,
  window: applyWindow,
  pivot: applyPivot,
  lookup: applyLookup,
  impute: applyImpute,
  density: applyDensity,
  parse: applyParse,
  sort: applySort,
};

/** Apply a single {@link Transform} step, returning a new array (never mutating). */
export function applyTransform(transform: Transform, data: Datum[]): Datum[] {
  const kind = transformKind(transform);
  // Unknown step (validation flags it): pass data through unchanged.
  if (!kind) return data;
  return (STEPS[kind] as (step: Transform, data: Datum[]) => Datum[])(transform, data);
}

/**
 * Apply a transform pipeline in array order. Pure — the input array and rows are
 * never mutated. Returns the original reference unchanged when there are no
 * transforms, so callers can cheaply detect a no-op.
 */
export function applyTransforms(transforms: Transform[] | undefined, data: Datum[]): Datum[] {
  if (!transforms || transforms.length === 0) return data;
  let out = data;
  for (const transform of transforms) {
    out = applyTransform(transform, out);
  }
  return out;
}
