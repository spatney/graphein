import type { StoryControl } from './types';

export const toggle = (id: string, label: string, on = false): StoryControl => ({ id, kind: 'toggle', label, default: on });

export const range = (id: string, label: string, min: number, max: number, step: number, value: number): StoryControl => ({
  id,
  kind: 'range',
  label,
  min,
  max,
  step,
  default: value,
});

/** Options are values, or `[value, label]` pairs. The first one is the default. */
export const select = (id: string, label: string, options: (string | [string, string])[], value?: string): StoryControl => {
  const entries = options.map((option) => (typeof option === 'string' ? { value: option } : { value: option[0], label: option[1] }));
  return { id, kind: 'select', label, options: entries, default: value ?? entries[0].value };
};
