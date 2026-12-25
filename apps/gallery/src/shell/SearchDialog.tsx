import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';
import { find, loadDestinations, type Destination } from './destinations';

/** Finds any example, guide, chart type or option by name. */
export function SearchDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  return (
    <Dialog
      open={open}
      label="Search"
      onClose={onClose}
      className="m-0 mx-auto mt-[10vh] w-[min(640px,calc(100vw-24px))] max-w-none rounded border border-rule-2 shadow-[0_16px_48px_rgb(0_0_0/0.18)]"
    >
      <Search onClose={onClose} />
    </Dialog>
  );
}

function Search({ onClose }: { onClose(): void }) {
  const id = useId();
  const navigate = useNavigate();
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [destinations, setDestinations] = useState<Destination[] | null>(null);

  useEffect(() => {
    let current = true;
    void loadDestinations().then((all) => current && setDestinations(all));
    return () => {
      current = false;
    };
  }, []);

  const results = useMemo(() => find(destinations, query), [destinations, query]);

  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, results]);

  const go = (destination: Destination | undefined) => {
    if (!destination) return;
    onClose();
    navigate(destination.to);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      go(results[active]);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      if (results.length) setActive((active + step + results.length) % results.length);
    }
  };

  return (
    <>
      <div className="flex items-center gap-3 border-b px-4">
        <Icon name="search" className="shrink-0 text-ink-2" />
        <input
          autoFocus
          type="text"
          role="combobox"
          aria-label="Search examples, guides and options"
          aria-expanded="true"
          aria-controls={id}
          aria-activedescendant={results.length ? `${id}-${active}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          placeholder="Search examples, guides and options"
          className="h-12 min-w-0 flex-1 bg-transparent text-16 outline-none"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <button type="button" className="button" data-quiet onClick={onClose}>
          Close
        </button>
      </div>
      <ul ref={list} id={id} role="listbox" aria-label="Results" className="max-h-[56vh] overflow-y-auto py-1.5">
        {results.map((result, index) => (
          // The input keeps the focus and handles the keys; options only take the pointer.
          <li
            key={result.to}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === active}
            className="flex cursor-pointer items-baseline justify-between gap-4 px-4 py-1.5 aria-selected:bg-surface aria-selected:shadow-[inset_2px_0_0_var(--ink)]"
            onPointerMove={() => index !== active && setActive(index)}
            onClick={() => go(result)}
          >
            <span className={`min-w-0 truncate ${result.code ? 'font-mono text-13' : 'text-14'}`}>{result.name}</span>
            <span className="shrink-0 text-12 text-ink-2">{result.kind}</span>
          </li>
        ))}
      </ul>
      <p role="status" className={results.length ? 'sr-only' : 'px-4 pb-5 pt-2 text-14'}>
        {results.length ? `${results.length} results` : destinations ? `Nothing is called “${query}”. Try a chart type, a technique, or the name of an option.` : 'Looking through the reference…'}
      </p>
    </>
  );
}
