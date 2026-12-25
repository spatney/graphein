import { useEffect, useRef, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Icon } from './Icon';

interface SidePageProps {
  /** Names the list of pages. */
  label: string;
  /** The page being read, which stands for the closed list on a phone. */
  current: string;
  nav: ReactNode;
  children: ReactNode;
}

/** A page with a list of its neighbours: a column on a desktop, a fold-out above the text on a phone. */
export function SidePage({ label, current, nav, children }: SidePageProps) {
  const { pathname } = useLocation();
  const rail = useRef<HTMLDivElement>(null);

  // The current page can be far down a long list.
  useEffect(() => {
    const item = rail.current?.querySelector<HTMLElement>('[aria-current=page]');
    if (item && rail.current && item.offsetTop + item.offsetHeight > rail.current.clientHeight + rail.current.scrollTop) rail.current.scrollTop = item.offsetTop - rail.current.clientHeight / 2;
  }, [pathname]);

  return (
    <div className="flex flex-1 items-stretch max-md:flex-col">
      <aside aria-label={label} className="w-[var(--rail)] shrink-0 border-r max-md:hidden">
        <div ref={rail} className="sticky top-[var(--bar)] flex max-h-[calc(100dvh-var(--bar))] flex-col gap-5 overflow-y-auto py-5 pl-5 pr-4">
          {nav}
        </div>
      </aside>
      <details key={pathname} className="group border-b md:hidden">
        <summary className="flex list-none items-center justify-between px-4 py-3 text-14 font-semibold [&::-webkit-details-marker]:hidden">
          <span>
            <span className="sr-only">{label}: </span>
            {current}
          </span>
          <Icon name="down" size={14} className="transition-transform group-open:rotate-180" />
        </summary>
        <div className="flex max-h-[70dvh] flex-col gap-5 overflow-y-auto px-4 pb-5 pt-1">{nav}</div>
      </details>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function SideList({ title, children }: { title: string; children: ReactNode }) {
  return (
    <nav aria-label={title}>
      <h2 className="mb-1 text-13 font-semibold">{title}</h2>
      <ul>{children}</ul>
    </nav>
  );
}

export function SideLink({ to, current, children }: { to: string; current: boolean; children: ReactNode }) {
  return (
    <li>
      <Link
        to={to}
        aria-current={current ? 'page' : undefined}
        className="block py-1 text-13 text-ink-2 outline-offset-[-1px] hover:text-ink aria-[current=page]:-ml-2.5 aria-[current=page]:pl-2.5 aria-[current=page]:font-semibold aria-[current=page]:text-ink aria-[current=page]:shadow-[inset_2px_0_0_var(--ink)]"
      >
        {children}
      </Link>
    </li>
  );
}
