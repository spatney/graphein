/**
 * What brushing selects on a cartesian chart.
 *
 * A stretch of a continuous axis is a range of its field; over categories it is
 * the set of those whose middle it covers. Both are ordinary selections, so
 * anything that filters or highlights by a slicer works with a brush.
 */

import type { SelectionDef, SelectionValue } from '../spec/selection';
import type { CartesianModel } from '../runtime/cartesian';
import { selectedView, viewSelection } from '../runtime/viewport';
import { accessor, toKey, toNumber } from '../util/data';
import type { BrushTarget, Span } from './gestures';

/** The brush a param's `interval` selection asks for: along `y` when its `fields` name the y field, else `x`. */
export function cartesianBrush(model: CartesianModel, def: SelectionDef): BrushTarget {
  const horizontal = model.orientation === 'horizontal';
  const onValues = def.fields?.[0] !== undefined && def.fields[0] === model.y.field && def.fields[0] !== model.x.field;
  return {
    region: model.plot,
    axis: onValues === horizontal ? 'x' : 'y',
    ...(onValues ? valueBrush(model) : model.x.continuous ? continuousBrush(model) : categoryBrush(model)),
  };
}

type Mapping = Pick<BrushTarget, 'select' | 'spanOf'>;

function valueBrush({ y }: CartesianModel): Mapping {
  const field = y.field ?? '';
  return {
    select: ([from, to]) => {
      const [a, b] = [y.scale.invert(from), y.scale.invert(to)];
      return to > from ? { kind: 'range', field, min: Math.min(a, b), max: Math.max(a, b) } : null;
    },
    spanOf: (value) => {
      if (value?.kind !== 'range' || value.field !== field) return null;
      const ends = [value.min, value.max].map((bound, i) => (bound == null ? y.scale.range[i] : y.scale.map(toNumber(bound))));
      return ends.every(Number.isFinite) ? [Math.min(...ends), Math.max(...ends)] : null;
    },
  };
}

function continuousBrush({ x }: CartesianModel): Mapping {
  const scale = x.continuous!;
  return {
    select: ([from, to]) => {
      const [a, b] = [scale.invert(from), scale.invert(to)];
      return to > from ? viewSelection(x, [Math.min(a, b), Math.max(a, b)]) : null;
    },
    spanOf: (value) => {
      const view = selectedView(value, x.field);
      if (!view) return null;
      const [a, b] = view.map((bound) => scale.map(bound));
      return [Math.min(a, b), Math.max(a, b)];
    },
  };
}

function categoryBrush(model: CartesianModel): Mapping {
  const { x } = model;
  const keys = x.categories ?? [];
  // Half the distance to the next category, so neighbours' brushes meet.
  const half = (x.bandwidth || Math.abs((x.pixel(keys[1]) ?? 0) - (x.pixel(keys[0]) ?? 0))) / 2;
  const at = (key: string): number => x.pixel(key) ?? NaN;
  return {
    select: ([from, to]: Span): SelectionValue | null => {
      const covered = new Set(keys.filter((key) => at(key) >= from && at(key) <= to));
      const values = new Map<string, unknown>();
      const read = accessor(x.field);
      for (const row of model.spec.data ?? []) {
        const key = toKey(read(row));
        if (covered.has(key) && !values.has(key)) values.set(key, read(row));
      }
      return values.size ? { kind: 'set', field: x.field, values: [...values.values()] } : null;
    },
    spanOf: (value) => {
      if (value?.kind !== 'set' || value.field !== x.field) return null;
      const centers = value.values.map((v) => at(toKey(v))).filter(Number.isFinite);
      return centers.length ? [Math.min(...centers) - half, Math.max(...centers) + half] : null;
    },
  };
}
