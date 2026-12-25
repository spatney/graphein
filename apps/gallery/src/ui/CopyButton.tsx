import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

/** Writes to the clipboard, falling back to a hidden field where the API is blocked. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const field = document.createElement('textarea');
    field.value = text;
    field.style.cssText = 'position:fixed;opacity:0';
    document.body.append(field);
    field.select();
    document.execCommand('copy');
    field.remove();
  }
}

interface CopyButtonProps {
  /** The text, or a function that makes it when asked. `null` when there turns out to be nothing to copy. */
  text: string | (() => string | null | Promise<string | null>);
  /** Says what it does: "Copy spec". The confirmation reuses its words: "Copied spec". */
  children: string;
  primary?: boolean;
  /** Only an icon, for tight spots. The label is still announced. */
  icon?: boolean;
  className?: string;
}

export function CopyButton({ text, children: label, primary, icon, className = '' }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    const content = typeof text === 'function' ? await text() : text;
    if (content === null) return;
    await copyText(content);
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };
  const done = label.replace(/^Copy\b/, 'Copied');

  let content: ReactNode = (
    // Both words share one cell, so the button keeps its width when the label changes.
    <span className="grid">
      <span className={`col-start-1 row-start-1 ${copied ? 'invisible' : ''}`}>{label}</span>
      <span className={`col-start-1 row-start-1 ${copied ? '' : 'invisible'}`} aria-hidden={!copied}>
        {done}
      </span>
    </span>
  );
  if (icon) content = <Icon name={copied ? 'check' : 'copy'} />;

  return (
    <>
      <button
        type="button"
        onClick={() => void copy()}
        className={`${icon ? 'icon-button' : 'button'} ${className}`}
        data-primary={primary || undefined}
        aria-label={label}
        title={icon ? label : undefined}
      >
        {content}
      </button>
      <span role="status" className="sr-only">
        {copied ? done : ''}
      </span>
    </>
  );
}
