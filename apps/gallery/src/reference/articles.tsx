import { Chart } from '@graphein/react';
import { DIAGNOSTIC_CATALOG, resolveTheme, type ChartSpec } from 'graphein';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import api from 'virtual:graphein-api';
import type { ApiFunction, ApiType } from '../../plugins/api-docs';
import { withTheme } from '../lib/engine';
import { plural } from '../lib/plural';
import { useTheme } from '../lib/theme';
import { sheetStories } from '../stories/registry';
import { highlight } from '../ui/highlight';
import { Rich, RichText } from '../ui/Rich';
import { entries, optionsFor, transforms, typePage, type Entry } from './entries';
import { ChannelList, Note, OptionList } from './OptionList';
import { plain } from './schema';

export function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header>
      <h1 className="title text-34">{title}</h1>
      {children}
    </header>
  );
}

export function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="mb-3 text-20 font-semibold tracking-[-0.01em]">{title}</h2>
      {children}
    </section>
  );
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

export function Overview() {
  const groups = [...new Set(entries.map(({ group }) => group))];
  return (
    <>
      <Heading title="Reference">
        <p className="mt-3 max-w-[60ch] text-16">Every chart type, option, function and report code. Search for an option to find every chart that has it.</p>
      </Heading>
      {groups.map((group) => (
        <Part key={group} title={group}>
          <ul className="border-b">
            {entries
              .filter((entry) => entry.group === group)
              .map(({ id, label, summary }) => (
                <li key={id} className="grid gap-x-6 border-t py-2 sm:grid-cols-[180px_minmax(0,1fr)]">
                  <Link to={`/reference/${id}`} className="link font-semibold">
                    {label}
                  </Link>
                  <p>{sentence(summary)}</p>
                </li>
              ))}
          </ul>
        </Part>
      ))}
    </>
  );
}

const listed = (names: string[]) => names.map((name) => `\`${name}\``).join(', ').replace(/, ([^,]*)$/, ' and $1');

export function TypeArticle({ entry, active }: { entry: Entry; active?: string }) {
  const theme = useTheme();
  const page = typePage(entry.id)!;
  const { info, channels, own, ignored } = page;
  const examples = sheetStories.filter((story) => story.type === entry.id).length;
  const { requirements = [], cardinality = [], aggregation } = info.capabilities ?? {};
  const notes = [...new Set([...(aggregation?.caveats ?? []), ...requirements.map(({ description }) => description), ...cardinality.map(({ description }) => description)])];

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-6">
        <Heading title={entry.label}>
          <p className="mt-3 text-16">{sentence(entry.summary)}</p>
          <p className="mt-2 text-14 text-ink-2">
            <Rich>{`Written as \`"type": "${info.type}"\`.${info.requiredChannels.length > 0 ? ` Needs ${listed(info.requiredChannels)}.` : ''}`}</Rich>
          </p>
          <p className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link to={`/charts/starter-${info.type}`} className="button" data-primary>
              Open this example
            </Link>
            {examples > 0 && (
              <Link to={`/?type=${info.type}`} className="link text-14">
                {plural(examples, 'more example')} in the gallery
              </Link>
            )}
          </p>
        </Heading>
        <div className="h-[220px] w-[360px] max-w-full border p-3">
          <Chart spec={withTheme(info.example, theme) as ChartSpec} style={{ width: '100%', height: '100%' }} />
        </div>
      </div>
      {channels.length > 0 && (
        <Part title="Encoding">
          <ChannelList page={entry.id} channels={channels} roles={info.capabilities?.fieldRoles ?? []} active={active} />
          {ignored.length > 0 && (
            <p className="mt-3 text-13 text-ink-2">
              <Rich>{`The schema accepts ${listed(ignored)} here as well. They are meant for other chart types.`}</Rich>
            </p>
          )}
        </Part>
      )}
      <Part title="Options">
        <OptionList page={entry.id} options={own} active={active} />
        <p className="mt-3 text-14">
          Every chart also takes{' '}
          {optionsFor('common').map(({ name }, index, all) => (
            <span key={name}>
              <Link to={`/reference/common/${name}`} className="link font-mono text-13">
                {name}
              </Link>
              {index < all.length - 2 ? ', ' : index === all.length - 2 ? ' and ' : '.'}
            </span>
          ))}
        </p>
      </Part>
      {notes.length > 0 && (
        <Part title="Good to know">
          <ul className="grid max-w-[70ch] gap-2">
            {notes.map((note) => (
              <Note key={note}>{note}</Note>
            ))}
          </ul>
        </Part>
      )}
    </>
  );
}

/** Pages that are nothing but options: the shared ones, and dashboards. */
export function OptionsArticle({ entry, active }: { entry: Entry; active?: string }) {
  return (
    <>
      <Heading title={entry.label}>
        <p className="mt-3 max-w-[60ch] text-16">{entry.summary}</p>
      </Heading>
      <div className="mt-8">
        <OptionList page={entry.id} options={optionsFor(entry.id)} active={active} />
      </div>
    </>
  );
}

export function TransformArticle({ entry, active }: { entry: Entry; active?: string }) {
  return (
    <>
      <Heading title={entry.label}>
        <p className="mt-3 max-w-[64ch] text-16">
          <Rich>{'`transform` takes a list of steps. Each one is an object with one of the operators below, and hands its rows to the next.'}</Rich>
        </p>
      </Heading>
      {transforms.map(({ name, description, options }) => (
        <Part key={name} title={name}>
          <div className="mb-3 grid max-w-[70ch] gap-2">
            <RichText>{description}</RichText>
          </div>
          <OptionList page={entry.id} options={options} active={active} />
        </Part>
      ))}
    </>
  );
}

type Tokens = Record<string, unknown>;

function flat(value: unknown, path = ''): [string, unknown][] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [[path, value]];
  return Object.entries(value as Tokens).flatMap(([key, item]) => flat(item, path ? `${path}.${key}` : key));
}

function Token({ value }: { value: unknown }) {
  const colors = Array.isArray(value) ? value : /^(?:#|rgb)/.test(String(value)) ? [value] : [];
  return (
    <span className="flex flex-wrap items-center gap-1.5 font-mono text-12">
      {colors.map((color, index) => (
        <span key={index} className="size-3.5 border" style={{ background: String(color) }} title={String(color)} />
      ))}
      {!Array.isArray(value) && <span className="break-all">{String(value)}</span>}
    </span>
  );
}

export function ThemeArticle({ entry, active }: { entry: Entry; active?: string }) {
  const dark = new Map(flat(resolveTheme('dark')));
  const tokens = flat(resolveTheme('light')).filter(([path]) => path !== 'name' && path !== 'dark');
  return (
    <>
      <Heading title={entry.label}>
        <p className="mt-3 max-w-[64ch] text-16">
          <Rich>{'`"theme": "dark"` picks one of the built-in themes. An object starts from one of them and replaces what it names: `"theme": { "base": "dark", "color": { "accent": "#f59e0b" } }`.'}</Rich>
        </p>
      </Heading>
      <Part title="Options">
        <OptionList page={entry.id} options={optionsFor('theme')} active={active} />
      </Part>
      <Part title="Built-in values">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-13">
            <thead className="text-ink-2">
              <tr>
                {['Token', 'Light', 'Dark'].map((name) => (
                  <th key={name} scope="col" className="border-b py-1.5 pr-6 font-normal">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tokens.map(([path, value]) => (
                <tr key={path} className="border-b">
                  <th scope="row" className="py-1.5 pr-6 align-top font-mono text-12 font-normal">
                    {path}
                  </th>
                  <td className="py-1.5 pr-6">
                    <Token value={value} />
                  </td>
                  <td className="py-1.5">
                    <Token value={dark.get(path)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Part>
    </>
  );
}

/** The library's folders, in the order someone new needs them. */
const AREAS: [string, string][] = [
  ['runtime', 'Drawing'],
  ['spec', 'Checking and repairing'],
  ['analyze', 'Understanding data'],
  ['interaction', 'Selections'],
  ['theme', 'Themes'],
  ['format', 'Formatting'],
  ['color', 'Color'],
  ['scales', 'Scales'],
  ['ticks', 'Ticks'],
];

function Signature({ code }: { code: string }) {
  return <pre className="syntax whitespace-pre-wrap break-words" dangerouslySetInnerHTML={{ __html: highlight(code, 'ts') }} />;
}

function TypeMembers({ type }: { type: ApiType }) {
  return (
    <details className="mt-2">
      <summary className="w-fit text-13">
        {plural(type.members.length, 'member')} of <span className="font-mono text-12">{type.name}</span>
      </summary>
      <ul className="mt-2 border-b border-l pl-4">
        {type.members.map(({ name, signature, doc }) => (
          <li key={name} className="border-t py-2">
            <Signature code={signature} />
            {doc && (
              <div className="mt-0.5 grid gap-1.5 text-14">
                <RichText>{plain(doc)}</RichText>
              </div>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function FunctionsArticle({ entry }: { entry: Entry }) {
  const areas = new Map<string, ApiFunction[]>();
  for (const item of api.functions) areas.set(item.area, [...(areas.get(item.area) ?? []), item]);
  const names = new Map(AREAS);
  const order = [...AREAS.map(([area]) => area).filter((area) => areas.has(area)), ...[...areas.keys()].filter((area) => !names.has(area))];
  return (
    <>
      <Heading title={entry.label}>
        <p className="mt-3 max-w-[64ch] text-16">
          <Rich>{'Everything here is exported by the `graphein` package. The React, Node and MCP packages build on it.'}</Rich>
        </p>
      </Heading>
      {order.map((area) => (
        <Part key={area} title={names.get(area) ?? area[0].toUpperCase() + area.slice(1)}>
          <ul className="border-b">
            {areas.get(area)!.map(({ name, signatures, doc, types }) => (
              <li key={name} id={`option-${name}`} className="scroll-mt-24 border-t py-3">
                {signatures.map((signature) => (
                  <Signature key={signature} code={signature} />
                ))}
                {doc && (
                  <div className="mt-1.5 grid max-w-[74ch] gap-2 text-14">
                    <RichText>{plain(doc)}</RichText>
                  </div>
                )}
                {types.map((type) => (
                  <TypeMembers key={type} type={api.types[type]} />
                ))}
              </li>
            ))}
          </ul>
        </Part>
      ))}
    </>
  );
}

export function ReportArticle({ entry, active }: { entry: Entry; active?: string }) {
  return (
    <>
      <Heading title={entry.label}>
        <p className="mt-3 max-w-[64ch] text-16">
          <Rich>{'`chart.report()` lists what it found under `diagnostics`, each with one of these codes. `report.ok` is true when none of them is an error or a warning.'}</Rich>
        </p>
      </Heading>
      <ul className="mt-8 border-b">
        {Object.entries(DIAGNOSTIC_CATALOG).map(([code, { severities, summary, whatToDo }]) => (
          <li key={code} id={`option-${code}`} data-active={code === active || undefined} className="grid scroll-mt-24 gap-x-6 gap-y-1 border-t py-3 data-active:shadow-[-14px_0_0_var(--paper),-16px_0_0_var(--ink)] sm:grid-cols-[210px_minmax(0,1fr)]">
            <div>
              <Link to={`/reference/report/${code}`} replace className="font-mono text-13 font-semibold hover:underline" title="Link to this code">
                {code}
              </Link>
              <p className="text-12 text-ink-2">{severities.join(' or ')}</p>
            </div>
            <div className="text-14">
              <p>{summary}</p>
              <p className="mt-1 text-ink-2">{whatToDo}</p>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
