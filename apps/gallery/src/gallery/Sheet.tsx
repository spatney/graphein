import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useNavigationType } from 'react-router-dom';
import { carry } from '../lib/transition';
import type { Story } from '../stories/types';
import { layOut } from './layout';
import { SheetFrame } from './SheetFrame';

/** The narrowest a frame gets before the sheet drops a column. */
const FRAME = 290;

/** Which example was opened last, so that coming back to the sheet finds it again. */
let lastOpened = '';

/** On a phone two small columns beat one long one: pictures are drawn at a readable size and shown smaller. */
const isNarrow = (width: number) => width < 640;

export function Sheet({ stories }: { stories: readonly Story[] }) {
  const sheet = useRef<HTMLUListElement>(null);
  const [width, setWidth] = useState(0);
  const navigate = useNavigate();
  const arrivedBy = useNavigationType();

  useLayoutEffect(() => {
    const element = sheet.current!;
    setWidth(element.clientWidth);
    let timer = 0;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setWidth(element.clientWidth), 120);
    });
    observer.observe(element);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  const columns = isNarrow(width) ? 2 : Math.max(2, Math.floor(width / FRAME));
  const frames = useMemo(() => (width ? layOut(stories, columns) : []), [stories, columns, width]);

  // Coming back puts the keyboard on the example it left from.
  const returning = useRef(arrivedBy === 'POP');
  useEffect(() => {
    if (!returning.current || frames.length === 0) return;
    returning.current = false;
    document.getElementById(`frame-${lastOpened}`)?.focus({ preventScroll: true });
  }, [frames]);

  const open = (id: string, chart: HTMLElement) => {
    lastOpened = id;
    carry(chart, () => navigate(`/charts/${id}`));
  };

  return (
    <ul ref={sheet} className="sheet" data-narrow={isNarrow(width) || undefined} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {frames.map((frame) => (
        <SheetFrame
          key={frame.story.id}
          frame={frame}
          width={width}
          scale={isNarrow(width) ? 0.56 : 1}
          picked={frame.story.id === lastOpened}
          onOpen={open}
        />
      ))}
    </ul>
  );
}
