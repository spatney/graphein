import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation, useNavigationType } from 'react-router-dom';
import { useScrollMemory } from '../lib/scroll';
import { ErrorBoundary } from './ErrorBoundary';
import { SearchDialog } from './SearchDialog';
import { TopBar } from './TopBar';

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export function Shell() {
  const { pathname } = useLocation();
  const navigation = useNavigationType();
  const main = useRef<HTMLElement>(null);
  const [searching, setSearching] = useState(false);
  const closeSearch = useCallback(() => setSearching(false), []);

  useScrollMemory();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const command = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
      if (!command && (event.key !== '/' || isTyping(event.target) || event.ctrlKey || event.metaKey || event.altKey)) return;
      event.preventDefault();
      setSearching(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Following a link starts the next page at its top for keyboards and screen readers too.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current && navigation === 'PUSH') main.current?.focus({ preventScroll: true });
    arrived.current = true;
  }, [pathname, navigation]);

  return (
    <div className="flex min-h-dvh flex-col">
      {/* A plain "#main" link would be read as a route. */}
      <button
        type="button"
        className="button fixed left-3 top-2.5 z-40 -translate-y-20 focus:translate-y-0"
        data-primary
        onClick={() => main.current?.focus()}
      >
        Skip to content
      </button>
      <TopBar onSearch={() => setSearching(true)} />
      <main ref={main} tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
        <ErrorBoundary key={pathname}>
          <Suspense fallback={<p className="p-5 text-ink-2">Loading…</p>}>
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </main>
      <SearchDialog open={searching} onClose={closeSearch} />
    </div>
  );
}
