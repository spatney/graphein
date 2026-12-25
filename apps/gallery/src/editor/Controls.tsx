import type { StoryArgs, StoryControl } from '../stories/types';
import { useId, type ReactNode } from 'react';

interface ControlsProps {
  controls: StoryControl[];
  args: StoryArgs;
  disabled: boolean;
  onChange(id: string, value: StoryArgs[string]): void;
}

/** The choices an example offers. Each one rewrites its part of the spec. */
export function Controls({ controls, args, disabled, onChange }: ControlsProps) {
  return (
    <Strip label="Controls for this example" disabled={disabled}>
      {controls.map((control) => (
        <Control key={control.id} control={control} value={args[control.id]} onChange={(value) => onChange(control.id, value)} />
      ))}
    </Strip>
  );
}

/**
 * A row of controls under the chart. Every other keystroke in the editor leaves the JSON broken
 * for a moment, so being out of order only shows once it lasts.
 */
export function Strip({ label, disabled, children }: { label: string; disabled: boolean; children: ReactNode }) {
  return (
    <fieldset inert={disabled} aria-label={label} className="shrink-0 border-t">
      <div className="strip">{children}</div>
    </fieldset>
  );
}

function Control({ control, value, onChange }: { control: StoryControl; value: StoryArgs[string]; onChange(value: StoryArgs[string]): void }) {
  const id = useId();
  if (control.kind === 'toggle') return <Check label={control.label} on={Boolean(value)} onChange={onChange} />;
  if (control.kind === 'select') {
    return (
      <Choice label={control.label} value={String(value)} options={control.options.map((option) => ({ id: option.value, label: option.label ?? option.value }))} onChange={onChange} />
    );
  }
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id}>{control.label}</label>
      <input id={id} type="range" min={control.min} max={control.max} step={control.step} value={Number(value)} onChange={(event) => onChange(Number(event.target.value))} />
      <output htmlFor={id} className="min-w-6 tabular-nums">
        {String(value)}
      </output>
    </div>
  );
}

export function Check({ label, on, onChange }: { label: string; on: boolean; onChange(on: boolean): void }) {
  return (
    <label className="flex items-center gap-1.5">
      <input type="checkbox" checked={on} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

interface ChoiceProps {
  label: string;
  value: string;
  options: { id: string; label: string }[];
  onChange(id: string): void;
}

export function Choice({ label, value, options, onChange }: ChoiceProps) {
  const id = useId();
  return (
    <div className="choice">
      <label htmlFor={id} className="shrink-0">
        {label}
      </label>
      <select id={id} className="field min-w-0" value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
