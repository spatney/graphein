/**
 * Just enough highlighting for the snippets on this site. The page has no color of its own,
 * so there are two tones: values stay ink, and keys, punctuation and comments step back.
 */
const TOKENS = {
  json: /("(?:[^"\\]|\\.)*")(?=\s*:)|("(?:[^"\\]|\\.)*"|-?\b\d[\d.eE+-]*\b|\b(?:true|false|null)\b)|([^"\w-]+|[\w-]+)/g,
  ts: /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|\b\d[\d_.]*\b|\b[\w$]+\b|[@#][\w/-]+)|([^\w$'"`/]+|\/)/g,
  bash: /(#[^\n]*)|([^\s]+)|(\s+)/g,
};

export type CodeLanguage = keyof typeof TOKENS;

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Code as HTML in which `<b>` marks what to read first. Everything else is dimmed by `.syntax`. */
export function highlight(code: string, language: CodeLanguage): string {
  return code.replace(TOKENS[language], (match, quiet: string | undefined, loud: string | undefined) => {
    const text = escape(match);
    return loud !== undefined && quiet === undefined ? `<b>${text}</b>` : text;
  });
}
