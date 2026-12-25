import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ChartInstance } from 'graphein';
import { engine } from '../lib/engine';
import { useTheme } from '../lib/theme';
import { CopyButton } from '../ui/CopyButton';
import { FIRST, following, heroLines, heroSpec, type HeroState } from './hero-spec';

const INSTALL = 'npm install graphein';

function SpecToPoke({ state, onPoke }: { state: HeroState; onPoke(key: keyof HeroState): void }) {
  return (
    <div className="hero-spec">
      <pre className="syntax leading-[22px]" aria-label="The spec of the chart beside it">
        {heroLines(state).map(({ before, key, after }, index) => (
          <span key={index} className="block">
            {before}
            {key && (
              <button
                type="button"
                className="poke"
                onClick={() => onPoke(key)}
                aria-label={`${key} is ${JSON.stringify(state[key])}. Change it to ${JSON.stringify(following(key, state[key]))}.`}
              >
                {JSON.stringify(state[key])}
              </button>
            )}
            {after}
          </span>
        ))}
      </pre>
      <p className="mt-2 text-12 text-ink-2">Click an underlined value to change it.</p>
    </div>
  );
}

function LiveChart({ state }: { state: HeroState }) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<ChartInstance | null>(null);
  const latest = useRef(state);
  latest.current = state;

  useEffect(() => {
    let gone = false;
    void engine().then(({ render }) => {
      if (!gone && box.current) chart.current = render(box.current, heroSpec(latest.current));
    });
    return () => {
      gone = true;
      chart.current?.destroy();
      chart.current = null;
    };
  }, []);

  // The same instance throughout, so every change is a movement rather than a redraw.
  useEffect(() => chart.current?.update(heroSpec(state)), [state]);

  return <div ref={box} className="hero-chart" />;
}

export function Hero() {
  const theme = useTheme();
  const [state, setState] = useState<HeroState>({ ...FIRST, theme });
  const [said, setSaid] = useState('');

  useEffect(() => setState((current) => ({ ...current, theme })), [theme]);

  const poke = (key: keyof HeroState) => {
    const value = following(key, state[key]);
    setState({ ...state, [key]: value });
    setSaid(`${key} is now ${JSON.stringify(value)}`);
  };

  return (
    <section className="hero" aria-label="Introduction">
      <div className="hero-text">
        <h1 className="title text-[clamp(44px,5.2vw,56px)] leading-none tracking-[-0.035em] min-[1392px]:text-[68px]">Graphein</h1>
        <p className="mt-4 max-w-[34ch] text-[17px] leading-[26px]">
          A charting library that draws a finished chart from one JSON object, written by you or by your coding agent.
        </p>
        <div className="mt-6 flex max-w-[300px] items-center justify-between rounded border border-rule-2 py-0.5 pl-3 pr-0.5">
          <code className="font-mono text-13">{INSTALL}</code>
          <CopyButton text={INSTALL} icon>
            Copy install command
          </CopyButton>
        </div>
        <p className="mt-4 text-14">
          <Link to="/guides/get-started" className="link">
            Get started
          </Link>
        </p>
      </div>
      <SpecToPoke state={state} onPoke={poke} />
      <div className={`hero-stage theme-${state.theme}`}>
        <LiveChart state={state} />
      </div>
      <p role="status" className="sr-only">
        {said}
      </p>
    </section>
  );
}
