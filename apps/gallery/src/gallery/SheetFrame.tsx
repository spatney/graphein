import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { engine, mount, type LiveChart } from '../lib/engine';
import { useTheme } from '../lib/theme';
import type { Frame } from './layout';
import { frameSpec, scaleFor, showPicture } from './pictures';

interface SheetFrameProps {
  frame: Frame;
  /** See `Watched.scale`. */
  scale: number;
  /** Width of the sheet, so pictures are redrawn when their frames change size. */
  width: number;
  /** Marked the way a photographer marks a contact sheet: this is the one you opened. */
  picked: boolean;
  onOpen(id: string, chart: HTMLElement): void;
}

/** In a frame a chart is for looking at: the page keeps the wheel, and the Tab key goes from frame to frame. */
function settle(stage: HTMLElement): void {
  for (const element of stage.querySelectorAll<HTMLElement>('*')) {
    if (element.tabIndex >= 0) element.tabIndex = -1;
    if (/auto|scroll/.test(getComputedStyle(element).overflowY)) element.style.overflow = 'hidden';
  }
}

export function SheetFrame({ frame, scale, width, picked, onOpen }: SheetFrameProps) {
  const { story } = frame;
  const theme = useTheme();
  const still = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const live = useRef<{ timer: number; turn: number; chart?: LiveChart }>({ timer: 0, turn: 0 });

  useEffect(() => showPicture(still.current!, { story, theme, scale }), [story, theme, scale, width]);

  const sleep = () => {
    const state = live.current;
    window.clearTimeout(state.timer);
    state.turn += 1;
    state.chart?.destroy();
    state.chart = undefined;
    if (still.current) still.current.style.visibility = '';
  };

  const wake = () => {
    const state = live.current;
    window.clearTimeout(state.timer);
    if (state.chart || scale < 1) return;
    const turn = (state.turn += 1);
    // Whoever looks at an example may open it next.
    void import('../editor/Editor');
    state.timer = window.setTimeout(async () => {
      const [api, spec] = await Promise.all([engine(), frameSpec(story, theme)]);
      const shown = still.current && (await scaleFor(story, spec, still.current));
      if (state.turn !== turn || !stage.current || !still.current) return;
      stage.current.style.setProperty('--scale', String(shown));
      state.chart = mount(api, stage.current, spec);
      settle(stage.current);
      still.current.style.visibility = 'hidden';
    }, 150);
  };

  useEffect(() => sleep, [theme]);

  // Small things, such as a menu, keep their own height and sit in the middle.
  const place = { height: story.height ? `min(100%, ${story.height}px)` : '100%' };

  const open = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    onOpen(story.id, still.current!.parentElement!);
  };

  return (
    <li
      className="frame"
      style={{ gridColumn: `${frame.column + 1} / span ${frame.columns}`, gridRow: `${frame.row + 1} / span ${frame.rows}` }}
      data-picked={picked || undefined}
      onPointerEnter={(event: PointerEvent) => event.pointerType === 'mouse' && wake()}
      onPointerLeave={sleep}
    >
      <div className="frame-chart" aria-hidden="true">
        <div ref={still} data-thumb className="absolute inset-x-0 top-1/2 -translate-y-1/2 [&>svg]:block [&>svg]:size-full" style={place} />
        {/* Above the link, so the chart gets the pointer; its clicks still open the example. */}
        <div className="absolute inset-x-0 top-1/2 z-[1] -translate-y-1/2 has-[>:empty]:hidden" style={place}>
          <div ref={stage} className="frame-live" onClickCapture={open} />
        </div>
      </div>
      <h3 className="text-14 font-semibold">
        <Link
          to={`/charts/${story.id}`}
          id={`frame-${story.id}`}
          className="outline-none after:absolute after:inset-0"
          onClick={open}
          onFocus={(event) => event.currentTarget.matches(':focus-visible') && wake()}
          onBlur={sleep}
          aria-describedby={`type-${story.id}`}
        >
          {story.title}
        </Link>
      </h3>
      <p id={`type-${story.id}`} className="font-mono text-12 text-ink-2">
        {story.type}
      </p>
    </li>
  );
}
