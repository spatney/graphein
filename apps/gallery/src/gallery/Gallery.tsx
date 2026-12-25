import { useEffect, useRef } from 'react';
import { useStart } from '../lib/scroll';
import { usePageTitle } from '../lib/title';
import { FilterBar, FilterRail, FilterSummary, NothingFound } from './Filters';
import { Footer } from './Footer';
import './gallery.css';
import { Hero } from './Hero';
import { setShown } from './order';
import { Sheet } from './Sheet';
import { isSelection, useFilters } from './useFilters';

export function Gallery() {
  const examples = useRef<HTMLElement>(null);
  const change = useRef<{ isPastStart: boolean } | null>(null);
  const state = useFilters(() => {
    change.current = { isPastStart: examples.current!.offsetTop < window.scrollY };
  });
  const { filters } = state;
  usePageTitle('Graphein: charts from JSON');
  if (state.stories) setShown(state.stories);

  // Whoever follows a link to a selection came for those examples, not for the introduction above them.
  useStart(examples, isSelection(filters));

  useEffect(() => {
    if (!change.current) return;
    // A selection made further down the sheet starts at its first example.
    if (change.current.isPastStart) examples.current!.scrollIntoView();
    // A button that removes a filter goes with it. The keyboard continues from here.
    if (document.activeElement === document.body) examples.current!.focus({ preventScroll: true });
    change.current = null;
  }, [filters]);

  return (
    <>
      <Hero />
      <div className="flex flex-1 items-stretch border-t">
        <FilterRail state={state} />
        <section ref={examples} tabIndex={-1} aria-label="Examples" className="min-h-[calc(100dvh-var(--bar))] min-w-0 flex-1 -scroll-mt-5 outline-none">
          <FilterBar state={state} />
          <FilterSummary state={state} />
          {state.stories?.length === 0 ? <NothingFound state={state} /> : <Sheet stories={state.stories ?? []} />}
        </section>
      </div>
      <Footer />
    </>
  );
}
