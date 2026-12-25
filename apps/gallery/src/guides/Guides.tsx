import { use } from 'react';
import { Link, useParams } from 'react-router-dom';
import { usePageTitle } from '../lib/title';
import { NotFound } from '../shell/NotFound';
import { Icon } from '../ui/Icon';
import { SideLink, SideList, SidePage } from '../ui/SidePage';
import { Example } from './Example';
import { Exercise } from './Exercise';
import './guides.css';
import { Markdown } from './Markdown';
import { startOver, useProgress } from './progress';
import { chapters, guides, type GuideMeta } from './registry';

/** The text of every guide and chapter, each loaded when it is opened. */
const texts = import.meta.glob<string>(['./text/*.md', './tutorial/*.md'], { query: '?raw', import: 'default' });
const loaded = new Map<string, Promise<string>>();

function textOf(path: string): Promise<string> {
  let text = loaded.get(path);
  if (!text) loaded.set(path, (text = texts[`./${path}.md`]()));
  return text;
}

const figure = (name: string, caption: string) => <Example name={name} caption={caption} />;

export function Guides() {
  const { id, chapter } = useParams();
  const list = chapter ? chapters : guides;
  const wanted = chapter ?? id;
  const at = list.findIndex((item) => item.id === wanted);
  const done = useProgress();

  if (wanted && at < 0) return <NotFound />;
  const [start, ...rest] = guides;

  return (
    <SidePage
      label="Guides"
      current={wanted ? list[at].title : 'All guides'}
      nav={
        <>
          <SideList title="Start here">
            <SideLink to={`/guides/${start.id}`} current={start.id === id}>
              {start.title}
            </SideLink>
          </SideList>
          <SideList title="Tutorial">
            {chapters.map((item) => (
              <SideLink key={item.id} to={`/guides/tutorial/${item.id}`} current={item.id === chapter}>
                <span className="flex items-center justify-between gap-2">
                  {item.title}
                  {done.has(item.id) && (
                    <>
                      <Icon name="check" size={13} />
                      <span className="sr-only">, done</span>
                    </>
                  )}
                </span>
              </SideLink>
            ))}
          </SideList>
          <SideList title="Guides">
            {rest.map((item) => (
              <SideLink key={item.id} to={`/guides/${item.id}`} current={item.id === id}>
                {item.title}
              </SideLink>
            ))}
          </SideList>
        </>
      }
    >
      {!wanted ? <Contents /> : chapter ? <Chapter key={chapter} at={at} /> : <Guide key={id} at={at} />}
    </SidePage>
  );
}

function Guide({ at }: { at: number }) {
  const { id, title } = guides[at];
  const text = use(textOf(`text/${id}`));
  const next = guides[at + 1];
  usePageTitle(`${title} · Graphein`);
  return (
    <article className="max-w-[840px] px-4 py-8 md:px-10 md:py-10">
      <h1 className="title text-34">{title}</h1>
      <div className="prose guide mt-4">
        <Markdown text={text} figure={figure} />
      </div>
      {next && (
        <p className="mt-12 border-t pt-4">
          Next:{' '}
          <Link to={`/guides/${next.id}`} className="link font-semibold">
            {next.title}
          </Link>
        </p>
      )}
    </article>
  );
}

function Chapter({ at }: { at: number }) {
  const { id, title } = chapters[at];
  const text = use(textOf(`tutorial/${id}`));
  usePageTitle(`${title} · Graphein tutorial`);
  return (
    <article className="max-w-[1240px] px-4 py-8 md:px-10 md:py-10">
      <h1 className="title text-34">{title}</h1>
      <p className="mt-1 text-14 text-ink-2">
        Chapter {at + 1} of {chapters.length}
      </p>
      <div className="prose guide mt-4">
        <Markdown text={text} />
      </div>
      <Exercise chapter={id} />
    </article>
  );
}

function List({ items, base, done }: { items: GuideMeta[]; base: string; done?: ReadonlySet<string> }) {
  return (
    <ul className="border-b">
      {items.map(({ id, title, summary }) => (
        <li key={id} className="grid gap-x-6 border-t py-2 sm:grid-cols-[230px_minmax(0,1fr)_20px]">
          <Link to={`${base}/${id}`} className="link w-fit font-semibold">
            {title}
          </Link>
          <p>{summary}</p>
          {done?.has(id) && (
            <span>
              <Icon name="check" />
              <span className="sr-only">Done</span>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function Contents() {
  const done = useProgress();
  const next = chapters.find(({ id }) => !done.has(id));
  const finished = chapters.filter(({ id }) => done.has(id)).length;
  usePageTitle('Guides · Graphein');
  return (
    <div className="max-w-[920px] px-4 py-8 md:px-10 md:py-10">
      <h1 className="title text-34">Guides</h1>
      <p className="mt-3 max-w-[60ch] text-16">
        New here? <Link to="/guides/get-started" className="link">Get started</Link> installs Graphein and draws a first chart. The tutorial then teaches specs by letting you change them.
      </p>
      <section className="mt-10">
        <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2">
          <h2 className="text-20 font-semibold tracking-[-0.01em]">Tutorial</h2>
          {next && (
            <Link to={`/guides/tutorial/${next.id}`} className="button" data-primary>
              {finished === 0 ? 'Start' : `Continue with ${next.title}`}
            </Link>
          )}
          {finished > 0 && (
            <p className="text-13 text-ink-2">
              {finished} of {chapters.length} done.{' '}
              <button type="button" className="link" onClick={startOver}>
                Start over
              </button>
            </p>
          )}
        </div>
        <List items={chapters} base="/guides/tutorial" done={done} />
      </section>
      <section className="mt-10">
        <h2 className="mb-3 text-20 font-semibold tracking-[-0.01em]">Guides</h2>
        <List items={guides} base="/guides" />
      </section>
    </div>
  );
}
