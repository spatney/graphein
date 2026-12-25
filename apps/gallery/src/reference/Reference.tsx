import { useDeferredValue, useEffect, useMemo } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { plural } from '../lib/plural';
import { search } from '../lib/search';
import { usePageTitle } from '../lib/title';
import { NotFound } from '../shell/NotFound';
import { Rich } from '../ui/Rich';
import { SearchField } from '../ui/SearchField';
import { SideLink, SideList, SidePage } from '../ui/SidePage';
import { FunctionsArticle, Heading, OptionsArticle, Overview, ReportArticle, ThemeArticle, TransformArticle, TypeArticle } from './articles';
import { allOptions, entries, entryFor, isShared, typeInfo, type Entry, type Found } from './entries';
import { typeOf } from './schema';

/** Options that are explained on another page than the one they were asked for on. */
function homeOf(entry: Entry, option: string): string {
  const [first, ...rest] = option.split('.');
  if (first === 'transform' || first === 'theme') return ['/reference', first, rest.join('.')].filter(Boolean).join('/');
  return typeInfo(entry.id) && isShared(option) ? `/reference/common/${option}` : `/reference/${entry.id}/${option}`;
}

function Article({ entry, option }: { entry: Entry; option?: string }) {
  if (typeInfo(entry.id)) return <TypeArticle entry={entry} active={option} />;
  if (entry.id === 'transform') return <TransformArticle entry={entry} active={option} />;
  if (entry.id === 'theme') return <ThemeArticle entry={entry} active={option} />;
  if (entry.id === 'functions') return <FunctionsArticle entry={entry} />;
  if (entry.id === 'report') return <ReportArticle entry={entry} active={option} />;
  return <OptionsArticle entry={entry} active={option} />;
}

export function Reference() {
  const { type, option } = useParams();
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const entry = type ? entryFor(type) : undefined;

  usePageTitle(`${entry?.label ?? 'Reference'} · Graphein`);

  useEffect(() => {
    if (option) document.getElementById(`option-${option}`)?.scrollIntoView({ block: 'center' });
  }, [type, option]);

  if (type && !entry) return <NotFound />;
  if (entry && option) {
    const home = homeOf(entry, option);
    if (home !== `/reference/${type}/${option}`) return <Navigate to={home} replace />;
  }

  const groups = [...new Set(entries.map(({ group }) => group))];
  return (
    <SidePage
      label="Reference pages"
      current={query ? 'Search' : (entry?.label ?? 'Overview')}
      nav={
        <>
          <SearchField label="Search every option" value={query} onChange={(q) => setParams(q ? { q } : {}, { replace: true })} />
          {groups.map((group) => (
            <SideList key={group} title={group}>
              {entries
                .filter((item) => item.group === group)
                .map(({ id, label }) => (
                  <SideLink key={id} to={`/reference/${id}`} current={id === type && !query}>
                    {label}
                  </SideLink>
                ))}
            </SideList>
          ))}
        </>
      }
    >
      <article className="max-w-[920px] px-4 py-8 md:px-10 md:py-10">{query ? <Results query={query} /> : entry ? <Article entry={entry} option={option} /> : <Overview />}</article>
    </SidePage>
  );
}

/** More than this is not a result but a list. */
const MOST = 80;

function Results({ query }: { query: string }) {
  const wanted = useDeferredValue(query);
  const found = useMemo(
    () => search(allOptions(), wanted, ({ name, description, places }) => ({ name, text: `${description} ${places.map(({ entry, path }) => `${entry.label} ${path}`).join(' ')}` })),
    [wanted],
  );
  return (
    <>
      <Heading title={`Options for “${wanted}”`} />
      <p role="status" className="mt-3 text-14 text-ink-2">
        {found.length === 0 ? 'No option has this in its name or its description. Try a shorter word.' : `${plural(found.length, 'option')}${found.length > MOST ? `, the closest ${MOST} of them here` : ''}`}
      </p>
      <ul className="mt-6 border-b">
        {found.slice(0, MOST).map((option) => (
          <Result key={`${option.name}/${option.description}`} option={option} />
        ))}
      </ul>
    </>
  );
}

function Result({ option: { name, description, schema, places } }: { option: Found }) {
  const text = description.split(/\n{2,}|(?<=[.!?]) /)[0];
  return (
    <li className="grid gap-x-6 gap-y-1 border-t py-3 sm:grid-cols-[180px_minmax(0,1fr)]">
      <Link to={`/reference/${places[0].entry.id}/${places[0].path}`} className="break-words font-mono text-13 font-semibold hover:underline">
        {name}
      </Link>
      <div className="min-w-0 text-14">
        <p>{text ? <Rich>{text}</Rich> : <span className="font-mono text-12 text-ink-2">{typeOf(schema)}</span>}</p>
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-13 text-ink-2">
          {places.slice(0, 12).map(({ entry, path }) => (
            <Link key={entry.id + path} to={`/reference/${entry.id}/${path}`} className="link">
              {entry.label}
              {path !== name && <span className="font-mono text-12"> {path.split('.').slice(0, -1).join('.')}</span>}
            </Link>
          ))}
          {places.length > 12 && <span>and {places.length - 12} more</span>}
        </p>
      </div>
    </li>
  );
}
