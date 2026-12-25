import type { AnyRenderReport, AnySpec } from 'graphein';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type Ref } from 'react';
import * as engine from '../lib/engine-api';
import { mount, type LiveChart } from '../lib/engine';
import { chartArrived, isCarrying } from '../lib/transition';
import { themeOf } from './link';
import { customSize, dimensionsOf, type StageSize } from './sizes';

interface StageProps {
  spec: AnySpec;
  size: StageSize;
  /** Natural height of small things, such as a filter, that look wrong stretched. */
  height?: number;
  /** Counts up to play the entrance again. */
  replay: number;
  chart: Ref<LiveChart | null>;
  onSize(size: StageSize): void;
  onReport(report: AnyRenderReport | null, failure?: string): void;
}

const kindOf = (spec: AnySpec) => (spec.type === 'dashboard' ? 'dashboard' : 'chart');

export function Stage({ spec, size, height, replay, chart, onSize, onReport }: StageProps) {
  const box = useRef<HTMLDivElement>(null);
  const live = useRef<{ chart: LiveChart; kind: string; replay: number } | null>(null);
  // Stays for good: the browser looks at it only once the chart has arrived.
  const [travels] = useState(isCarrying);
  const latest = useRef(onReport);
  latest.current = onReport;
  const reading = useRef(0);

  const readReport = (attempt = 1) => {
    window.clearTimeout(reading.current);
    const report = live.current?.chart.report();
    if (!report) return;
    // While marks are still entering there is a lot to find fault with, so a problem has to last.
    const isEarly = report.diagnostics.some(({ code }) => code === 'render-evidence-incomplete');
    if (attempt < (isEarly ? 20 : report.ok ? 0 : 4)) reading.current = window.setTimeout(() => readReport(attempt + 1), 120);
    else latest.current(report);
  };
  const dimensions = dimensionsOf(size);

  const hold = (next: LiveChart | null) => {
    if (typeof chart === 'function') chart(next);
    else if (chart) chart.current = next;
  };

  useEffect(() => {
    const element = box.current!;
    const kind = kindOf(spec);
    try {
      if (live.current?.kind === kind && live.current.replay === replay) live.current.chart.update(spec as never);
      else {
        live.current?.chart.destroy();
        live.current = null;
        // A chart that has just flown in from the gallery is drawn already. It doesn't enter twice.
        const options = { synchronous: isCarrying() };
        live.current = { chart: mount(engine, element, spec, options), kind, replay };
        options.synchronous = false;
        hold(live.current.chart);
      }
      readReport();
    } catch (error) {
      latest.current(null, (error as Error).message);
    }
    chartArrived();
  }, [spec, replay]);

  useEffect(
    () => () => {
      window.clearTimeout(reading.current);
      live.current?.chart.destroy();
      live.current = null;
      hold(null);
    },
    [],
  );

  // The library redraws by itself when its box changes. The report has to be read again after.
  useEffect(() => {
    let timer = 0;
    const again = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => readReport(), 160);
    };
    const observer = new ResizeObserver(again);
    observer.observe(box.current!);
    void document.fonts.ready.then(again);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  const style = dimensions ?? { width: '100%', height: spec.type === 'dashboard' ? 'auto' : '100%', maxHeight: height, minHeight: spec.type === 'dashboard' ? '100%' : undefined };

  return (
    <div className={`stage ${themeOf(spec) === 'dark' ? 'theme-dark' : 'theme-light'}`} data-sized={dimensions ? '' : undefined} data-page={spec.type === 'dashboard' && !dimensions ? '' : undefined}>
      <div className="stage-frame" style={{ ...style, viewTransitionName: travels ? 'chart' : undefined }}>
        <div ref={box} className="size-full" data-stage />
        <ResizeHandle frame={box} onSize={onSize} />
      </div>
    </div>
  );
}

/** Drags the corner of the chart. The arrow keys do the same. */
function ResizeHandle({ frame, onSize }: { frame: React.RefObject<HTMLDivElement | null>; onSize(size: StageSize): void }) {
  const [measure, setMeasure] = useState('');
  const from = useRef<{ x: number; y: number; width: number; height: number; both: number } | null>(null);

  const resize = (width: number, height: number) => {
    const next = customSize(width, height);
    onSize(next);
    setMeasure(next.replace('x', ' × '));
  };
  const current = () => frame.current!.getBoundingClientRect();

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const { width, height } = current();
    const stage = frame.current!.closest('.stage')!;
    // A chart smaller than its stage sits in the middle, so its other side moves as well.
    from.current = { x: event.clientX, y: event.clientY, width, height, both: width < stage.clientWidth - 48 ? 2 : 1 };
  };
  const onPointerMove = (event: PointerEvent) => {
    const start = from.current;
    if (start) resize(start.width + (event.clientX - start.x) * start.both, start.height + (event.clientY - start.y) * start.both);
  };
  const end = () => {
    from.current = null;
    setMeasure('');
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 50 : 10;
    const [x, y] = { ArrowRight: [step, 0], ArrowLeft: [-step, 0], ArrowDown: [0, step], ArrowUp: [0, -step] }[event.key] ?? [0, 0];
    if (!x && !y) return;
    event.preventDefault();
    const { width, height } = current();
    resize(width + x, height + y);
  };

  return (
    <button
      type="button"
      className="stage-handle"
      aria-label="Resize the chart with the arrow keys, or drag"
      title="Drag to resize"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={onKeyDown}
      onBlur={() => setMeasure('')}
    >
      <span role="status" className={measure ? 'stage-measure' : 'sr-only'}>
        {measure}
      </span>
    </button>
  );
}
