import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const STORE = 'graphein.scroll';

function saved(): Record<string, number> {
  try {
    return JSON.parse(sessionStorage.getItem(STORE) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}

const positions = saved();

/** What a position belongs to: an entry in the history, or an address typed by hand, which has no key of its own. */
function usePlace(): string {
  const { key, pathname, search } = useLocation();
  return key === 'default' ? pathname + search : key;
}

/** Starts a page at one of its parts instead of its top, unless the reader is coming back to it. */
export function useStart(part: RefObject<HTMLElement | null>, isWanted: boolean): void {
  const place = usePlace();
  const arrival = useRef(isWanted ? place : null);
  useLayoutEffect(() => {
    if (arrival.current !== place || place in positions) return;
    part.current!.scrollIntoView();
    positions[place] = window.scrollY;
  }, [part, place]);
}

/**
 * Back and forward return to where the reader was; a new page starts at its top. Browsers
 * do this for documents, but not for pages that swap their content.
 */
export function useScrollMemory(): void {
  const place = usePlace();
  const type = useNavigationType();

  useEffect(() => {
    history.scrollRestoration = 'manual';
    const save = () => {
      try {
        sessionStorage.setItem(STORE, JSON.stringify(positions));
      } catch {
        // Without storage, only a reload forgets the position.
      }
    };
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  }, []);

  useLayoutEffect(() => {
    const remember = () => {
      positions[place] = window.scrollY;
    };
    // Changing a filter replaces the entry in the history, and leaves the reader where they are.
    const stop = type === 'REPLACE' ? remember() : scrollBackTo(positions[place] ?? 0);
    window.addEventListener('scroll', remember, { passive: true });
    return () => {
      stop?.();
      window.removeEventListener('scroll', remember);
    };
  }, [place, type]);
}

/** Pages fill in after they appear, so this keeps trying until there is enough page to scroll. */
function scrollBackTo(top: number): () => void {
  let frame = 0;
  const until = performance.now() + 1500;
  const stop = () => cancelAnimationFrame(frame);
  const go = () => {
    window.scrollTo(0, top);
    const { scrollHeight, clientHeight } = document.documentElement;
    if (scrollHeight - clientHeight < top && performance.now() < until) frame = requestAnimationFrame(go);
  };
  go();
  // A reader who starts scrolling has the last word.
  for (const event of ['wheel', 'touchstart', 'keydown']) window.addEventListener(event, stop, { once: true, passive: true });
  return stop;
}
