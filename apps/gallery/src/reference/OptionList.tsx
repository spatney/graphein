import type { FieldRoleInfo } from 'graphein';
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { plural } from '../lib/plural';
import { Rich, RichText } from '../ui/Rich';
import { defaultOf, optionsOf, pageFor, entryFor, type Option } from './entries';
import { typeOf, valuesOf, type Schema } from './schema';

interface OptionListProps {
  /** The page the options are on. */
  page: string;
  options: Option[];
  /** The option in the address, which is shown opened and marked. */
  active?: string;
}

/** Options one under the other: what each is called, what it takes, and what it does. */
export function OptionList({ page, options, active }: OptionListProps) {
  return (
    <ul className="border-b">
      {options.map((option, index) => (
        // Options of the same kind share a description. It is worth reading once.
        <OptionRow key={option.path} page={page} option={option} active={active} repeats={options.findIndex(({ description }) => description === option.description) < index} />
      ))}
    </ul>
  );
}

const ROLES: Record<string, string> = { quantitative: 'numbers', temporal: 'dates', ordinal: 'ordered names', nominal: 'names' };

/** The channels of a chart, then once for all of them what a channel can say about its column. */
export function ChannelList({ page, channels, roles, active }: { page: string; channels: Option[]; roles: FieldRoleInfo[]; active?: string }) {
  const owner = channels.find(({ path }) => active?.startsWith(`${path}.`)) ?? channels[0];
  return (
    <>
      <ul className="border-b">
        {channels.map(({ name, path, required, description }) => {
          const types = roles.find((role) => role.path === path)?.types;
          return (
            <li key={path} id={`option-${path}`} data-active={active === path || undefined} className={`${ROW} grid gap-x-6 gap-y-1 sm:grid-cols-[180px_minmax(0,1fr)]`}>
              <OptionName page={page} path={path} name={name} required={required} />
              <div>
                {types && <p className="text-12 leading-[18px] text-ink-2">{types.length < 4 ? `a column of ${types.map((type) => ROLES[type]).join(' or ')}` : 'any column'}</p>}
                {!description.startsWith('How a data field') && (
                  <p className="mt-1">
                    <Rich>{description}</Rich>
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <details className="mt-3" open={active?.startsWith(`${owner.path}.`) || undefined}>
        <summary className="w-fit text-14">What each channel can say about its column</summary>
        <div className="mt-3">
          <OptionList page={page} options={optionsOf(owner.schema, owner.path)} active={active} />
        </div>
      </details>
    </>
  );
}

const ROW = 'scroll-mt-24 border-t py-3 data-active:shadow-[-14px_0_0_var(--paper),-16px_0_0_var(--ink)]';

function OptionName({ page, path, name, required }: { page: string; path: string; name: string; required: boolean }) {
  return (
    <div>
      <Link to={`/reference/${page}/${path}`} replace className="break-words font-mono text-13 font-semibold hover:underline" title="Link to this option">
        {name}
      </Link>
      {required && <span className="ml-2 text-12 text-ink-2">required</span>}
    </div>
  );
}

/** What an option takes when it is left out, as it would be written in a spec. */
function Default({ schema, description }: { schema: Schema; description: string }) {
  const found = defaultOf(description);
  if (!found) return null;
  const isWord = (valuesOf(schema) as unknown[]).includes(found.text) && !/^(?:true|false)$/.test(found.text);
  return (
    <>
      <span aria-hidden="true"> · </span>
      default {found.code || isWord ? <span className="font-mono">{isWord ? JSON.stringify(found.text) : found.text}</span> : found.text}
    </>
  );
}

function OptionRow({ page, option, active, repeats }: { page: string; option: Option; active?: string; repeats: boolean }) {
  const { path, name, schema, required, description } = option;
  const inside = useMemo(() => optionsOf(schema, path), [schema, path]);
  const elsewhere = pageFor(schema);
  const isActive = active === path;

  return (
    <li id={`option-${path}`} data-active={isActive || undefined} className={ROW}>
      <div className="grid gap-x-6 gap-y-1 sm:grid-cols-[180px_minmax(0,1fr)]">
        <OptionName page={page} path={path} name={name} required={required} />
        <div className="min-w-0">
          <p className="text-12 leading-[18px] text-ink-2">
            <span className="break-words font-mono">{typeOf(schema)}</span>
            <Default schema={schema} description={description} />
          </p>
          {description && !repeats && (
            <div className="mt-1 grid gap-2 text-14">
              <RichText>{description}</RichText>
            </div>
          )}
          {elsewhere !== undefined && (
            <p className="mt-1.5 text-13">
              <Link to={`/reference/${elsewhere}`} className="link">
                {elsewhere ? `See ${entryFor(elsewhere)?.label ?? elsewhere}` : 'See all chart types'}
              </Link>
            </p>
          )}
          {inside.length > 0 && (
            <details className="mt-2" open={active?.startsWith(`${path}.`) || isActive || undefined}>
              <summary className="w-fit text-13">{plural(inside.length, 'option')} inside</summary>
              <div className="mt-2 border-l pl-4">
                <OptionList page={page} options={inside} active={active} />
              </div>
            </details>
          )}
        </div>
      </div>
    </li>
  );
}

export function Note({ children }: { children: string }) {
  return (
    <li className="ml-4 list-disc marker:text-rule-2">
      <Rich>{children}</Rich>
    </li>
  );
}
