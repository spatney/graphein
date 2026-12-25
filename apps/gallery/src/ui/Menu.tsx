import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export interface MenuItem {
  label: string;
  /** Returns what to confirm, such as "Copied React code", when there is something to confirm. */
  onSelect(): void | string | Promise<void | string>;
  disabled?: boolean;
}

interface MenuProps {
  /** Names the button when its content is an icon. */
  label: string;
  children: ReactNode;
  groups: MenuItem[][];
  className?: string;
}

/** A button with a menu: arrows move, Enter picks, Escape and Tab close. */
export function Menu({ label, children, groups, className = 'button' }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  const items = () => [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled])') ?? [])];
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(''), 1800);
    return () => window.clearTimeout(timer);
  }, [done]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (!open) return;
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go = (index: number) => {
      event.preventDefault();
      all[(index + all.length) % all.length]?.focus();
    };
    if (event.key === 'ArrowDown') go(at + 1);
    else if (event.key === 'ArrowUp') go(at - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(all.length - 1);
    else if (event.key === 'Tab') close(false);
    else if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    }
  };

  const pick = async (item: MenuItem) => {
    close(true);
    setDone((await item.onSelect()) || '');
  };

  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={trigger}
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        title={className.includes('icon') ? label : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {done || children}
      </button>
      <span role="status" className="sr-only">
        {done}
      </span>
      {open && (
        <div
          id={id}
          role="menu"
          aria-label={label}
          className="absolute right-0 top-full z-30 mt-1.5 min-w-56 rounded border border-rule-2 bg-paper py-1.5 text-13 shadow-[0_8px_24px_rgb(0_0_0/0.14)]"
        >
          {groups.map((group, index) => (
            <div key={index} role="group" className={index > 0 ? 'mt-1.5 border-t pt-1.5' : ''}>
              {group.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  tabIndex={-1}
                  role="menuitem"
                  aria-disabled={item.disabled || undefined}
                  className="block w-full px-3 py-1.5 text-left outline-offset-[-2px] hover:bg-surface focus:bg-surface aria-disabled:text-ink-2"
                  onClick={() => !item.disabled && void pick(item)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
