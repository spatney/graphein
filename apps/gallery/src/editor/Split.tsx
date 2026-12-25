import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

const KEY = 'graphein.split';
const [LEAST, MOST, START] = [30, 72, 58];
const limit = (percent: number) => Math.min(MOST, Math.max(LEAST, percent));

function remembered(): number {
  try {
    return limit(Number(localStorage.getItem(KEY)) || START);
  } catch {
    return START;
  }
}

/** Two panes with a rule between them that can be dragged, or moved with the arrow keys. */
export function Split({ left, right }: { left: ReactNode; right: ReactNode }) {
  const [percent, setPercent] = useState(remembered);
  const box = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  useEffect(() => {
    try {
      localStorage.setItem(KEY, String(Math.round(percent * 10) / 10));
    } catch {
      // Without storage the split lasts as long as the page.
    }
  }, [percent]);

  const onPointerMove = (event: PointerEvent) => {
    if (!dragging.current) return;
    const { left: start, width } = box.current!.getBoundingClientRect();
    setPercent(limit(((event.clientX - start) / width) * 100));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const next = { ArrowLeft: percent - 2, ArrowRight: percent + 2, Home: LEAST, End: MOST }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setPercent(limit(next));
  };

  return (
    <div ref={box} className="split" style={{ '--split': `${percent}%` } as React.CSSProperties}>
      <div className="split-pane">{left}</div>
      <div
        role="separator"
        aria-label="Divide the space between chart and spec"
        aria-orientation="vertical"
        aria-valuemin={LEAST}
        aria-valuemax={MOST}
        aria-valuenow={Math.round(percent)}
        tabIndex={0}
        className="split-rule"
        onPointerDown={(event) => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          dragging.current = true;
        }}
        onPointerMove={onPointerMove}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
        onDoubleClick={() => setPercent(START)}
        onKeyDown={onKeyDown}
      />
      <div className="split-pane">{right}</div>
    </div>
  );
}
