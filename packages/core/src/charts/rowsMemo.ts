import type { Datum } from '../types';

/**
 * One derived value, kept while the rows, the config and the update revision it came
 * from stay the same. It belongs to a mounted visual rather than to the rows array:
 * rows may be edited in place, and only that visual's `update()` tells us so.
 */
export class RowsMemo<T> {
  private entry?: { rows: readonly Datum[]; config: string; revision?: number; value: T };

  get(rows: readonly Datum[], config: string, revision: number | undefined, derive: () => T): T {
    const { entry } = this;
    if (entry && entry.rows === rows && entry.config === config && entry.revision === revision) return entry.value;
    const value = derive();
    this.entry = { rows, config, revision, value };
    return value;
  }
}
