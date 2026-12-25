import { useMemo } from 'react';
import { CopyButton } from './CopyButton';
import { highlight, type CodeLanguage } from './highlight';

interface CodeBlockProps {
  code: string;
  language?: CodeLanguage;
  /** What "Copy" puts on the clipboard, when that is more than what is shown. */
  copy?: string | (() => string) | false;
  /** Names the scrollable region, and the file or tool the code is for. */
  label?: string;
  className?: string;
}

export function CodeBlock({ code, language = 'ts', copy = code, label, className = '' }: CodeBlockProps) {
  const html = useMemo(() => highlight(code, language), [code, language]);
  return (
    <figure className={`relative border-y ${className}`}>
      {label && <figcaption className="border-b py-1.5 text-12 text-ink-2">{label}</figcaption>}
      {/* Focusable, so that a snippet wider than the page can be scrolled from the keyboard. */}
      <pre className="syntax overflow-x-auto py-3 pr-12" tabIndex={0} role="group" aria-label={label ?? 'Code'}>
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
      {copy !== false && (
        <div className={`absolute right-0 ${label ? 'top-9' : 'top-1.5'}`}>
          <CopyButton text={copy} icon className="bg-paper">
            Copy code
          </CopyButton>
        </div>
      )}
    </figure>
  );
}
