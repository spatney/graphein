import { useId, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';

export interface Tab {
  id: string;
  label: ReactNode;
  panel: ReactNode;
}

interface TabsProps {
  label: string;
  tabs: Tab[];
  value: string;
  onChange(id: string): void;
  /** Controls for the open tab, on the same line. */
  actions?: ReactNode;
}

/** Some buttons disappear with what they do, such as fixing a problem. The keyboard continues with what is left around them. */
function keepPlace({ currentTarget: panel, nativeEvent }: MouseEvent<HTMLElement>) {
  const around = nativeEvent.composedPath() as HTMLElement[];
  setTimeout(() => {
    if (document.activeElement !== document.body) return;
    const left = around.find((element) => element.isConnected);
    const next = left === panel ? null : left?.querySelector<HTMLElement>('button, a, select, input');
    (next ?? panel).focus({ preventScroll: true });
  });
}

/** Panels stay mounted while hidden, so an editor keeps its undo history and scroll position. */
export function Tabs({ label, tabs, value, onChange, actions }: TabsProps) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);

  const onKeyDown = (event: KeyboardEvent) => {
    const at = tabs.findIndex((tab) => tab.id === value);
    const step = { ArrowRight: 1, ArrowLeft: -1, Home: -at, End: tabs.length - 1 - at }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = tabs[(at + step + tabs.length) % tabs.length];
    onChange(next.id);
    list.current?.querySelector<HTMLElement>(`#${CSS.escape(`${id}-${next.id}`)}`)?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b pl-4 pr-2">
        <div ref={list} role="tablist" aria-label={label} className="flex h-full gap-5 text-13" onKeyDown={onKeyDown}>
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`${id}-${tab.id}`}
              aria-selected={tab.id === value}
              aria-controls={`${id}-${tab.id}-panel`}
              tabIndex={tab.id === value ? 0 : -1}
              onClick={() => onChange(tab.id)}
              className="-mb-px border-b-2 border-transparent text-ink-2 outline-offset-[-4px] hover:text-ink aria-selected:border-ink aria-selected:font-semibold aria-selected:text-ink"
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">{actions}</div>
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`${id}-${tab.id}-panel`}
          aria-labelledby={`${id}-${tab.id}`}
          hidden={tab.id !== value}
          tabIndex={-1}
          onClick={keepPlace}
          className="min-h-0 flex-1 outline-none [&:not([hidden])]:flex [&:not([hidden])]:flex-col"
        >
          {tab.panel}
        </div>
      ))}
    </div>
  );
}
