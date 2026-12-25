import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

/** Text with `code` and [links](/guides) in it. Straight apostrophes, which are easier to type, come out curved. */
export function Rich({ children }: { children: string }): ReactNode {
  return children.split(/(`[^`\n]+`|\[[^\]\n]+\]\(\/[^)\s]*\))/).map((part, index) => {
    if (index % 2 === 0) return part.replace(/(\w)'(\w)/g, '$1’$2');
    if (part[0] === '`') {
      return (
        <code key={index} className="code">
          {part.slice(1, -1)}
        </code>
      );
    }
    const [label, to] = part.slice(1, -1).split('](');
    return (
      <Link key={index} to={to} className="link">
        {label}
      </Link>
    );
  });
}

/** The same for longer text: blank lines separate paragraphs, and lines starting with a dash make a list. */
export function RichText({ children }: { children: string }): ReactNode {
  return children.split(/\n{2,}/).map((block, index) => {
    const [first, ...items] = block.split(/(?:^|\n)\s*- /);
    return (
      <div key={index} className="grid gap-1.5">
        {first.trim() && (
          <p>
            <Rich>{first.trim()}</Rich>
          </p>
        )}
        {items.length > 0 && (
          <ul className="grid gap-1">
            {items.map((item, position) => (
              <li key={position} className="ml-4 list-disc marker:text-rule-2">
                <Rich>{item.trim()}</Rich>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  });
}
