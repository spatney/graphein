import { useId } from 'react';
import { Icon } from './Icon';

export function SearchField({ label, value, onChange }: { label: string; value: string; onChange(value: string): void }) {
  const id = useId();
  return (
    <div className="relative">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Icon name="search" size={14} className="pointer-events-none absolute left-2.5 top-[9px] text-ink-2" />
      <input
        id={id}
        type="search"
        className="field pl-8"
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
