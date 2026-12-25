import { REPOSITORY } from '../shell/TopBar';

export function Footer() {
  return (
    <footer className="flex flex-wrap gap-x-5 gap-y-1 border-t px-5 py-4 text-13 text-ink-2">
      <span>Graphein is free under the MIT license.</span>
      <a href={REPOSITORY} className="link">
        Source on GitHub
      </a>
      <a href="https://www.npmjs.com/package/graphein" className="link">
        Package on npm
      </a>
    </footer>
  );
}
