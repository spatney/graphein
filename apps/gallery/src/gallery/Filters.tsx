import { useState } from 'react';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';
import { SearchField } from '../ui/SearchField';
import type { FilterState, Option } from './useFilters';

function Options({ legend, options, onToggle }: { legend: string; options: Option[]; onToggle(id: string): void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-13 font-semibold">{legend}</legend>
      <ul>
        {options.map(({ id, label, on, count }) => (
          <li key={id}>
            <button
              type="button"
              aria-pressed={on}
              disabled={count === 0 && !on}
              onClick={() => onToggle(id)}
              className="option flex w-full items-baseline justify-between gap-3 py-[5px] text-left text-13 outline-offset-[-2px]"
            >
              <span>{label}</span>
              <span className="text-12 tabular-nums text-ink-2" aria-label={count === null ? undefined : `${count} examples`}>
                {count}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

const Search = ({ state }: { state: FilterState }) => <SearchField label="Search the examples" value={state.filters.query} onChange={(query) => state.set({ query })} />;

function FilterLists({ state }: { state: FilterState }) {
  return (
    <>
      <Options legend="To show" options={state.questions} onToggle={(id) => state.toggle('asks', id)} />
      <Options legend="Using" options={state.features} onToggle={(id) => state.toggle('uses', id)} />
    </>
  );
}

/** Desktop: a column beside the sheet that stays in view. */
export function FilterRail({ state }: { state: FilterState }) {
  return (
    <aside aria-label="Filter the examples" className="rail border-r max-md:hidden">
      <div className="sticky top-[var(--bar)] flex max-h-[calc(100dvh-var(--bar))] flex-col gap-6 overflow-y-auto py-4 pl-5 pr-4">
        <Search state={state} />
        <FilterLists state={state} />
      </div>
    </aside>
  );
}

/** Phones: one line that stays in view, with the lists behind a button. */
export function FilterBar({ state }: { state: FilterState }) {
  const [open, setOpen] = useState(false);
  const active = state.filters.asks.length + state.filters.uses.length;
  return (
    <div className="sticky top-[var(--bar)] z-10 flex gap-2 border-b bg-paper px-4 py-2 md:hidden">
      <div className="flex-1">
        <Search state={state} />
      </div>
      <button type="button" className="button" onClick={() => setOpen(true)}>
        <Icon name="filter" size={14} />
        Filter{active > 0 && ` (${active})`}
      </button>
      <Dialog open={open} label="Filter the examples" onClose={() => setOpen(false)} className="m-0 ml-auto h-dvh max-h-none w-80 max-w-[88vw] border-l">
        <div className="flex min-h-full flex-col">
          <div className="flex flex-1 flex-col gap-6 px-4 pb-6 pt-4">
            <FilterLists state={state} />
          </div>
          <div className="sticky bottom-0 border-t bg-paper p-3">
            <button type="button" className="button w-full" data-primary onClick={() => setOpen(false)}>
              Show {state.stories?.length ?? ''} examples
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

/** Says what is on the sheet and offers the way back to all of it. */
export function FilterSummary({ state }: { state: FilterState }) {
  const { filters, stories, total } = state;
  const chosen = [
    ...state.questions.filter(({ on }) => on).map(({ id, label }) => ({ label, clear: () => state.toggle('asks', id) })),
    ...state.features.filter(({ on }) => on).map(({ id, label }) => ({ label, clear: () => state.toggle('uses', id) })),
    ...(filters.type ? [{ label: filters.type, clear: () => state.set({ type: '' }) }] : []),
    ...(filters.query ? [{ label: `“${filters.query}”`, clear: () => state.set({ query: '' }) }] : []),
  ];
  const count = stories?.length ?? 0;
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-1.5 text-13">
      <h2 aria-live="polite" className="font-semibold">
        {chosen.length === 0 ? `${total} examples` : `${count} of ${total} examples`}
      </h2>
      {chosen.map(({ label, clear }) => (
        <button key={label} type="button" className="group flex items-center gap-1" onClick={clear} aria-label={`Remove ${label}`}>
          <span className="link group-hover:decoration-ink">{label}</span>
          <Icon name="close" size={11} />
        </button>
      ))}
      {chosen.length > 1 && (
        <button type="button" className="link text-ink-2" onClick={() => state.set({ query: '', asks: [], uses: [], type: '' })}>
          Clear all
        </button>
      )}
    </div>
  );
}

export function NothingFound({ state }: { state: FilterState }) {
  const { filters, withoutFilters } = state;
  const filtered = filters.asks.length + filters.uses.length > 0 || filters.type;
  return (
    <div className="max-w-md px-4 py-12">
      <p className="text-16 font-semibold">Nothing here matches {filters.query ? `“${filters.query}”` : 'all of these filters'}.</p>
      {filters.query && withoutFilters === 0 && <p className="mt-1">Try a chart type, such as sankey, or a technique, such as labels.</p>}
      <div className="mt-4 flex gap-2">
        {filtered && (
          <button type="button" className="button" data-primary onClick={() => state.set({ asks: [], uses: [], type: '' })}>
            {withoutFilters > 0 ? `Remove the filters (${withoutFilters} match)` : 'Remove the filters'}
          </button>
        )}
        {filters.query && (
          <button type="button" className="button" onClick={() => state.set({ query: '' })}>
            Clear the search
          </button>
        )}
      </div>
    </div>
  );
}
