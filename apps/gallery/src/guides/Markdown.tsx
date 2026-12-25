import { Fragment, type ReactNode } from 'react';
import { CodeBlock } from '../ui/CodeBlock';
import type { CodeLanguage } from '../ui/highlight';
import { RichText } from '../ui/Rich';

interface MarkdownProps {
  text: string;
  /** Draws `![caption](name)`, which in the guides is a live chart. */
  figure?(name: string, caption: string): ReactNode;
}

const FENCE = /^```(\w+)\n([^]*?)\n```$/;
const FIGURE = /^!\[([^]*)\]\(([\w-]+)\)$/;

/** Blank lines part the blocks, except inside code. */
const blocks = (text: string) => text.replace(/\r/g, '').trim().match(/```[^]*?\n```|(?:(?!\n\s*\n|```)[^])+/g) ?? [];

/** The part of Markdown the guides use: headings, paragraphs, lists, code and figures. */
export function Markdown({ text, figure }: MarkdownProps) {
  return blocks(text)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block, index) => {
      const [, language, code] = FENCE.exec(block) ?? [];
      // An excerpt with an ellipsis in it is no use on the clipboard.
      if (language) return <CodeBlock key={index} code={code} language={language as CodeLanguage} copy={code.includes('…') ? false : code} />;
      const [, caption, name] = FIGURE.exec(block) ?? [];
      if (name) return <Fragment key={index}>{figure?.(name, caption)}</Fragment>;
      if (block.startsWith('## ')) return <h2 key={index}>{block.slice(3)}</h2>;
      return <RichText key={index}>{block}</RichText>;
    });
}
