import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { setTheme, useTheme } from '../lib/theme';
import { Icon } from '../ui/Icon';
import { Mark } from './Mark';

export const REPOSITORY = 'https://github.com/spatney/graphein';
export const PACKAGE = 'https://www.npmjs.com/package/graphein';

const PLACES = [
  { to: '/', label: 'Gallery', covers: /^\/$/ },
  { to: '/edit', label: 'Editor', covers: /^\/(edit|charts)/ },
  { to: '/guides', label: 'Guides', covers: /^\/guides/ },
  { to: '/reference', label: 'Reference', covers: /^\/reference/ },
  { to: '/agents', label: 'Agents', covers: /^\/agents/ },
];

const ELSEWHERE = [
  { href: REPOSITORY, label: 'GitHub' },
  { href: PACKAGE, label: 'npm' },
];

const SHORTCUT = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';

function ThemeButton() {
  const theme = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className="icon-button" aria-label={`Use the ${next} theme`} title={`Use the ${next} theme`} onClick={() => setTheme(next)}>
      <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
    </button>
  );
}

export function TopBar({ onSearch }: { onSearch(): void }) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [open]);

  return (
    <header className="sticky top-0 z-20 border-b bg-paper">
      <div className="flex h-[calc(var(--bar)-1px)] items-stretch gap-7 pl-4 pr-3 sm:pl-5">
        <Link to="/" className="flex items-center gap-2 text-16 font-semibold tracking-[-0.01em]" aria-label="Graphein, gallery">
          <Mark />
          Graphein
        </Link>

        <nav aria-label="Main" className="hidden gap-6 text-14 md:flex">
          {PLACES.map(({ to, label, covers }) => (
            <Link
              key={to}
              to={to}
              aria-current={covers.test(pathname) ? 'page' : undefined}
              className="-mb-px flex items-center border-b-2 border-transparent text-ink-2 outline-offset-[-6px] hover:text-ink aria-[current=page]:border-ink aria-[current=page]:font-semibold aria-[current=page]:text-ink"
            >
              {label}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-1">
          <button type="button" className="button gap-3 text-ink-2 max-md:hidden" onClick={onSearch} aria-keyshortcuts="Control+K Meta+K /">
            <Icon name="search" size={14} />
            Search
            <kbd className="font-sans text-12">{SHORTCUT}</kbd>
          </button>
          <button type="button" className="icon-button md:hidden" onClick={onSearch} aria-label="Search">
            <Icon name="search" />
          </button>
          <ThemeButton />
          {ELSEWHERE.map(({ href, label }) => (
            <a key={href} href={href} className="link px-2 text-13 max-md:hidden">
              {label}
            </a>
          ))}
          <button
            type="button"
            className="icon-button md:hidden"
            aria-label={open ? 'Close the menu' : 'Open the menu'}
            aria-expanded={open}
            aria-controls="places"
            onClick={() => setOpen((value) => !value)}
          >
            <Icon name={open ? 'close' : 'menu'} />
          </button>
        </div>
      </div>

      {open && (
        <nav id="places" aria-label="Main" className="border-t text-16 md:hidden">
          <ul>
            {PLACES.map(({ to, label, covers }) => (
              <li key={to} className="border-b">
                <Link
                  to={to}
                  aria-current={covers.test(pathname) ? 'page' : undefined}
                  onClick={() => setOpen(false)}
                  className="block border-l-2 border-transparent px-4 py-3 outline-offset-[-4px] aria-[current=page]:border-ink aria-[current=page]:font-semibold"
                >
                  {label}
                </Link>
              </li>
            ))}
            {ELSEWHERE.map(({ href, label }) => (
              <li key={href} className="border-b last:border-b-0">
                <a href={href} className="block border-l-2 border-transparent px-4 py-3 outline-offset-[-4px]">
                  {label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </header>
  );
}
