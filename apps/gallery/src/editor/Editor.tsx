import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { AnyRenderReport, AnySpec } from 'graphein';
import { neighbours } from '../gallery/order';
import type { LiveChart } from '../lib/engine';
import { useTheme } from '../lib/theme';
import { usePageTitle } from '../lib/title';
import { NotFound } from '../shell/NotFound';
import { storyById } from '../stories/registry';
import type { Story } from '../stories/types';
import { copyText, CopyButton } from '../ui/CopyButton';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';
import { Menu, type MenuItem } from '../ui/Menu';
import { Rich } from '../ui/Rich';
import { Tabs } from '../ui/Tabs';
import { awkwardCases } from './awkward';
import type { RepairLevel } from './check';
import { codeFor, PLATFORMS, type Platform } from './code';
import { CodePanel } from './CodePanel';
import { Check, Choice, Controls, Strip } from './Controls';
import { DataPanel } from './DataPanel';
import './editor.css';
import { csvOf, save } from './files';
import { LINK_LIMIT, writeLink } from './link';
import { readSpec } from './literal';
import { open, type Opened } from './open';
import { ReportPanel } from './ReportPanel';
import { isTable } from './rows';
import { SIZES } from './sizes';
import { SpecPanel } from './SpecPanel';
import { Split } from './Split';
import { Stage } from './Stage';
import { useWorkspace, type Workspace as State } from './useWorkspace';
import { headline, toCheck } from './words';

/** One place for every spec: the gallery's examples at `/charts/:id`, and your own at `/edit`. */
export function Editor() {
  const { id } = useParams();
  const { pathname, search } = useLocation();
  const site = useTheme();
  const written = useRef('');
  const [visit, setVisit] = useState({ key: 0, id, search, site });

  // Anyone but the editor itself changing the address, such as the back button, opens it anew.
  const address = pathname + search;
  if (visit.id !== id || (visit.search !== search && written.current !== address)) setVisit({ key: visit.key + 1, id, search, site });

  const opening = open(visit.id, visit.search, visit.site);
  const opened = opening instanceof Promise ? use(opening) : opening;
  if (!opened) return <NotFound />;
  return <Workspace key={visit.key} opened={opened} onAddress={(next) => (written.current = next)} />;
}

/** The panel that was open last. Going to the next example keeps it. */
let lastTab = 'spec';

function Workspace({ opened: { story, state, notice }, onAddress }: { opened: Opened; onAddress(address: string): void }) {
  const workspace = useWorkspace(story, state);
  const { drawn, checked, actions } = workspace;
  const site = useTheme();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const chart = useRef<LiveChart | null>(null);
  const [tab, setTab] = useState(lastTab);
  const [platform, setPlatform] = useState<Platform>('js');
  const [repairLevel, setRepairLevel] = useState<RepairLevel>('data');
  const [replay, setReplay] = useState(0);
  const [result, setResult] = useState<{ report: AnyRenderReport | null; failure?: string }>({ report: null });
  const [message, setMessage] = useState(notice ?? '');
  const [tooLong, setTooLong] = useState(0);
  const [table, setTable] = useState('');

  usePageTitle(`${story?.title ?? 'Editor'} · Graphein`);

  const show = (next: string) => {
    setTab(next);
    lastTab = next;
  };

  // The address follows the work, so that a reload, a bookmark or the back button keeps it.
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(async () => {
      const params = await writeLink(workspace, story, site);
      if (!current) return;
      if ((params.get('spec')?.length ?? 0) > LINK_LIMIT) params.delete('spec');
      const query = String(params) && `?${params}`;
      onAddress(pathname + query);
      if (query !== search) navigate(pathname + query, { replace: true, preventScrollReset: true });
    }, 300);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [workspace.text, workspace.args, workspace.dataCase, workspace.size, site]);

  /** Opens a pasted spec, mistakes and all, or asks what to make of a table. `false` when the text is neither. */
  const paste = (text: string): boolean => {
    const spec = readSpec(text);
    if (spec) {
      actions.replace(spec.text);
      show('spec');
      setMessage(spec.converted ? 'Pasted, and written out as JSON.' : 'Pasted.');
      return true;
    }
    if (!isTable(text)) return false;
    setTable(text);
    show('data');
    setMessage('Pasted a table. Choose what to make of it.');
    return true;
  };

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if ((event.target as HTMLElement).closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (paste(event.clipboardData?.getData('text/plain') ?? '')) event.preventDefault();
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 5000);
    return () => window.clearTimeout(timer);
  }, [message]);

  const onReport = useCallback((report: AnyRenderReport | null, failure?: string) => setResult({ report, failure }), []);

  const link = async () => {
    const params = await writeLink(workspace, story, site, true);
    const length = params.get('spec')?.length ?? 0;
    if (length > LINK_LIMIT) {
      setTooLong(length);
      return null;
    }
    return `${window.location.origin}${window.location.pathname}#${pathname}?${params}`;
  };

  const broken = checked.spec === null;

  return (
    <div className="workspace">
      <Header story={story} workspace={workspace} chart={chart} link={link} />
      <Split
        left={
          <>
            {drawn ? (
              <Stage spec={drawn} size={workspace.size} height={story?.height} replay={replay} chart={chart} onSize={actions.setSize} onReport={onReport} />
            ) : (
              <NothingToDraw workspace={workspace} />
            )}
            {story?.controls && <Controls controls={story.controls} args={workspace.args} disabled={checked.value === undefined} onChange={actions.setArg} />}
            <TryIt workspace={workspace} onReplay={() => setReplay(replay + 1)} />
            <Status report={result.report} failure={result.failure} stale={broken && drawn !== null} drawing={drawn !== null} message={message} onOpen={() => show('report')} />
          </>
        }
        right={
          <Tabs
            label="Spec, data, code and report"
            value={tab}
            onChange={show}
            actions={
              tab === 'spec' && (
                <>
                  <button type="button" className="button" data-quiet onClick={actions.format} disabled={checked.value === undefined}>
                    Format
                  </button>
                  <button type="button" className="button" data-quiet onClick={actions.reset} disabled={workspace.pristine}>
                    Reset
                  </button>
                </>
              )
            }
            tabs={[
              { id: 'spec', label: 'Spec', panel: <SpecPanel workspace={workspace} onPasteOver={paste} repairLevel={repairLevel} /> },
              { id: 'data', label: 'Data', panel: tab === 'data' && <DataPanel key={table} workspace={workspace} pasted={table} onDone={() => (setTable(''), setMessage(''))} /> },
              { id: 'code', label: 'Code', panel: tab === 'code' && <CodePanel spec={drawn} platform={platform} onPlatform={setPlatform} /> },
              {
                id: 'report',
                label: 'Report',
                panel: tab === 'report' && (
                  <ReportPanel
                    workspace={workspace}
                    {...result}
                    measure={() => document.querySelector('[data-stage]')?.getBoundingClientRect() ?? { width: 820, height: 460 }}
                    repairLevel={repairLevel}
                    onRepairLevel={setRepairLevel}
                  />
                ),
              },
            ]}
          />
        }
      />
      <Dialog open={tooLong > 0} label="Too long for a link" onClose={() => setTooLong(0)} className="m-auto w-[min(420px,calc(100vw-32px))] rounded border border-rule-2 p-5">
        <h2 className="text-16 font-semibold">This spec is too long for a link</h2>
        <p className="mt-2 text-14">
          Links hold about {LINK_LIMIT.toLocaleString('en')} characters, and this one would need {tooLong.toLocaleString('en')}. Copy the spec or download it instead.
        </p>
        <div className="mt-4 flex gap-2">
          <CopyButton text={() => workspace.text} primary>
            Copy spec
          </CopyButton>
          <button type="button" className="button" onClick={() => save(workspace.text, 'spec.json', 'application/json')}>
            Download spec
          </button>
          <button type="button" className="button ml-auto" data-quiet onClick={() => setTooLong(0)}>
            Close
          </button>
        </div>
      </Dialog>
    </div>
  );
}

interface HeaderProps {
  story: Story | null;
  workspace: State;
  chart: React.RefObject<LiveChart | null>;
  /** The link to copy, or `null` when the spec doesn't fit in one. */
  link(): Promise<string | null>;
}

function Header({ story, workspace, chart, link }: HeaderProps) {
  const { previous, next } = useMemo(() => neighbours(story?.id), [story]);
  const name = story?.id ?? 'chart';
  const { drawn, text } = workspace;

  const file = (label: string, run: (live: LiveChart) => void | Promise<void>): MenuItem => ({
    label: `Download ${label}`,
    disabled: !drawn,
    onSelect: async () => {
      if (!chart.current) return;
      await run(chart.current);
      return `Downloaded ${label}`;
    },
  });
  const groups: MenuItem[][] = [
    [
      file('PNG', async (live) => save(await live.toPNG(), `${name}.png`)),
      file('SVG', (live) => save(live.toSVG(), `${name}.svg`, 'image/svg+xml')),
      file('CSV', (live) => save(csvOf(live), `${name}.csv`, 'text/csv')),
      { label: 'Download spec', onSelect: () => (save(text, `${name}.json`, 'application/json'), 'Downloaded spec') },
    ],
    PLATFORMS.map(({ id, label }) => ({
      label: `Copy ${label} code`,
      disabled: !drawn,
      onSelect: async () => {
        await copyText(codeFor(id, drawn!));
        return `Copied ${label} code`;
      },
    })),
  ];

  return (
    <div className="workspace-head">
      {story && storyById(story.id) && (
        <nav aria-label="Other examples" className="flex shrink-0 max-md:-ml-2">
          <Link to={`/charts/${previous.id}`} className="icon-button" aria-label={`Previous: ${previous.title}`} title={`Previous: ${previous.title}`}>
            <Icon name="back" />
          </Link>
          <Link to={`/charts/${next.id}`} className="icon-button" aria-label={`Next: ${next.title}`} title={`Next: ${next.title}`}>
            <Icon name="forward" />
          </Link>
        </nav>
      )}
      <div className="workspace-name">
        <h1 className="text-16 font-semibold tracking-[-0.01em]">{story ? story.title : 'Your own spec'}</h1>
        {story && (
          <Link to={`/reference/${story.type}`} className="link font-mono text-12 text-ink-2" aria-label={`Reference for ${story.type}`}>
            {story.type}
          </Link>
        )}
      </div>
      <p className="workspace-blurb">
        {story ? <Rich>{story.blurb}</Rich> : 'Paste a spec or a table anywhere on this page, or start from this one. Mistakes are pointed out where they are, and most can be fixed with a click.'}
      </p>
      <div className="flex shrink-0 gap-2">
        <CopyButton text={() => text} primary>
          Copy spec
        </CopyButton>
        <CopyButton text={link}>Copy link</CopyButton>
        <Menu label="Download, or copy as code" groups={groups}>
          Download
          <Icon name="down" size={12} />
        </Menu>
      </div>
    </div>
  );
}

/** Says why there is no chart, when there never was one to keep showing. */
function NothingToDraw({ workspace }: { workspace: State }) {
  const errors = workspace.checked.problems.filter(({ severity }) => severity === 'error');
  return (
    <div className="grid min-h-60 flex-1 place-content-center p-6">
      <div className="max-w-md">
        <h2 className="text-16 font-semibold">This spec can’t be drawn yet</h2>
        <ul className="mt-2 grid gap-1.5">
          {errors.slice(0, 4).map(({ path, message }, index) => (
            <li key={index}>
              {path && <span className="font-mono text-13">{path} </span>}
              {message}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function TryIt({ workspace, onReplay }: { workspace: State; onReplay(): void }) {
  const { drawn, dataCase, size, theme, actions, checked } = workspace;
  const cases = useMemo(() => (drawn ? awkwardCases((workspace.clean ?? drawn) as AnySpec) : []), [drawn, workspace.clean]);
  const sizes = SIZES.some(({ id }) => id === size) ? SIZES : [...SIZES, { id: size, label: size.replace('x', ' × ') }];
  const sketch = Boolean((checked.value as { sketch?: unknown } | undefined)?.sketch);
  const locked = checked.value === undefined;

  return (
    <Strip label="Try the chart with" disabled={locked}>
      <Choice label="Size" value={size} options={sizes} onChange={actions.setSize} />
      <Choice label="Data" value={dataCase} options={[{ id: '', label: 'As written' }, ...cases]} onChange={actions.setDataCase} />
      <Check label="Dark" on={theme === 'dark'} onChange={(on) => actions.setTheme(on ? 'dark' : 'light')} />
      {drawn?.type !== 'dashboard' && <Check label="Sketch" on={sketch} onChange={actions.setSketch} />}
      <div className="ml-auto">
        <Menu
          label="Watch it move"
          className="icon-button"
          groups={[
            [
              { label: 'Replay the entrance', onSelect: onReplay },
              { label: 'Change the numbers', onSelect: actions.newNumbers },
            ],
          ]}
        >
          <Icon name="replay" />
        </Menu>
      </div>
    </Strip>
  );
}

interface StatusProps {
  report: AnyRenderReport | null;
  failure?: string;
  stale: boolean;
  drawing: boolean;
  /** What just happened. It takes the place of the report for a moment. */
  message: string;
  onOpen(): void;
}

function Status({ report, failure, stale, drawing, message, onOpen }: StatusProps) {
  const good = report !== null && toCheck(report).length === 0 && !stale && !failure;
  const text = message ? message : failure ? 'Drawing this spec failed' : stale ? 'Showing the last version that worked' : report ? headline(report) : drawing ? 'Drawing…' : 'Nothing drawn yet';
  return (
    <button type="button" className="status" onClick={onOpen}>
      <Icon name={good ? 'check' : failure ? 'error' : 'warning'} size={14} className={good ? 'text-good' : failure ? 'text-bad' : 'text-ink-2'} />
      <span aria-live="polite">{text}</span>
      <span className="sr-only">. Open the</span>
      <span className="link ml-auto text-ink-2">Report</span>
    </button>
  );
}
