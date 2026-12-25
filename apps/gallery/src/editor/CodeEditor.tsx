import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, startCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { bracketMatching, codeFolding, foldEffect, foldGutter, foldKeymap, HighlightStyle, syntaxHighlighting, unfoldAll } from '@codemirror/language';
import { forEachDiagnostic, lintKeymap, setDiagnostics } from '@codemirror/lint';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Annotation, EditorState, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, hoverTooltip, keymap, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { helpAt, suggestionsAt, type Help, type Suggestion } from './assist';
import type { Fix, Problem } from './check';
import './code-editor.css';

export interface CodeEditorHandle {
  focus(): void;
  /** Selects a range and brings it into view, opening whatever is folded around it. */
  goTo(from: number, to: number): void;
}

interface CodeEditorProps {
  /** Names the text for screen readers. */
  label?: string;
  text: string;
  /**
   * The parsed spec, or the last one that parsed, for the suggestions to look things up in.
   * `undefined` for JSON that isn't a spec, about which there is nothing to suggest.
   */
  document: unknown;
  problems: Problem[];
  handle?: Ref<CodeEditorHandle>;
  onChange(text: string): void;
  /** Gets what is pasted over the whole text, and says whether it dealt with it. */
  onPasteOver?(text: string): boolean;
  onFix(fix: Fix): void;
  onFormat(): void;
  onHelp(help: Help | null): void;
}

/** Marks changes that came from outside: a control, a fix, a paste into the page. */
const outside = Annotation.define<boolean>();

/* ---- Rows are folded away, so the part of the spec worth reading is what you see -------- */

const ROWS = /"(?:data|features)": \[\n/g;

/** Long lists of rows between `from` and `to`, as ranges to fold. */
function rowsToFold(text: string, from = 0, to = text.length): { from: number; to: number }[] {
  const ranges = [];
  for (const match of text.matchAll(ROWS)) {
    const open = match.index + match[0].length - 1;
    // Every list is written with one row per line, so it ends at the first line indented like its name.
    const indent = /[ \t]*$/.exec(text.slice(0, match.index))![0];
    const close = text.indexOf(`\n${indent}]`, open);
    if (close < 0 || match.index < from - 1 || match.index > to) continue;
    if (text.slice(open, close).split('\n', 11).length > 10) ranges.push({ from: open, to: close + 1 + indent.length });
  }
  return ranges;
}

const folding = codeFolding({
  preparePlaceholder: (state, { from, to }) => {
    const lines = state.doc.lineAt(to).number - state.doc.lineAt(from).number - 1;
    return state.sliceDoc(from - 1, from) === '[' ? `…${lines.toLocaleString('en')} rows` : '…';
  },
  placeholderDOM: (_view, onclick, label: string) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-foldPlaceholder';
    button.textContent = ` ${label} `;
    button.setAttribute('aria-label', `${label}, folded. Unfold`);
    button.onclick = onclick;
    return button;
  },
});

/* ---- What a control rewrote stays marked for a moment ----------------------------------- */

const markChange = StateEffect.define<{ from: number; to: number } | null>();
const changedLine = Decoration.line({ class: 'cm-changed' });

const changed = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    let next = marks.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(markChange)) continue;
      if (!effect.value) next = Decoration.none;
      else {
        const { doc } = transaction.state;
        const lines = [];
        const last = Math.min(doc.lineAt(effect.value.to).number, doc.lineAt(effect.value.from).number + 60);
        for (let line = doc.lineAt(effect.value.from).number; line <= last; line++) lines.push(changedLine.range(doc.line(line).from));
        next = Decoration.set(lines);
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** The one stretch in which two texts differ. */
function difference(before: string, after: string): { from: number; to: number; insert: string } {
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let end = 0;
  while (end < most - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}

/* ---- Looks ------------------------------------------------------------------------------ */

/** Lines too long for the pane continue under their own beginning, not at the margin. */
const hangingIndent = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.measure(view);
    }
    update({ docChanged, viewportChanged, view }: ViewUpdate) {
      if (docChanged || viewportChanged) this.decorations = this.measure(view);
    }
    measure({ state, visibleRanges }: EditorView): DecorationSet {
      const lines = [];
      for (const { from, to } of visibleRanges) {
        for (let at = from; at <= to; ) {
          const line = state.doc.lineAt(at);
          const columns = /^ */.exec(line.text)![0].length + 2;
          lines.push(Decoration.line({ attributes: { style: `padding-left:calc(${columns}ch + 2px);text-indent:-${columns}ch` } }).range(line.from));
          at = line.to + 1;
        }
      }
      return Decoration.set(lines);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** Values are ink; names and brackets step back. See `.syntax` in app.css. */
const highlighting = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [tags.propertyName, tags.punctuation, tags.brace, tags.squareBracket, tags.separator], color: 'var(--ink-2)' },
    { tag: [tags.string, tags.number, tags.bool, tags.null], color: 'var(--ink)' },
  ]),
);

function suggestionInfo({ description }: Suggestion) {
  if (!description) return undefined;
  return () => {
    const box = document.createElement('div');
    box.textContent = description;
    return box;
  };
}

export function CodeEditor(props: CodeEditorProps) {
  const { text, problems, handle } = props;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;

  useImperativeHandle(handle, () => ({
    focus: () => view.current?.focus(),
    goTo: (from, to) => {
      const editor = view.current;
      if (!editor) return;
      const end = Math.min(to, editor.state.doc.length);
      editor.dispatch({ selection: { anchor: Math.min(from, end), head: end }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
      editor.focus();
    },
  }));

  useEffect(() => {
    const helpFor = (state: EditorState, position: number) => (latest.current.document === undefined ? null : helpAt(state.doc.toString(), latest.current.document, position));

    const complete = (context: CompletionContext): CompletionResult | null => {
      if (latest.current.document === undefined) return null;
      const found = suggestionsAt(context.state.doc.toString(), latest.current.document, context.pos);
      if (!found || (!context.explicit && !found.typed && !/["\s:[{,]/.test(context.state.sliceDoc(context.pos - 1, context.pos)))) return null;
      const start = found.from + (context.state.sliceDoc(found.from, found.from + 1) === '"' ? 1 : 0);
      return {
        from: start,
        options: found.items.map((item): Completion => ({
          label: item.label,
          detail: item.detail,
          info: suggestionInfo(item),
          sortText: String(item.rank).padStart(5, '0'),
          boost: -Math.min(98, item.rank / 10),
          apply: (editor) => {
            // The word may have grown since the list was made.
            const { from, to, commaAt } = suggestionsAt(editor.state.doc.toString(), latest.current.document, editor.state.selection.main.head) ?? found;
            const comma = commaAt === null ? [] : [{ from: commaAt, insert: ',' }];
            editor.dispatch({
              changes: [...comma, { from, to, insert: item.insert }],
              selection: { anchor: from + comma.length + item.cursor },
              userEvent: 'input.complete',
              scrollIntoView: true,
            });
            if (item.continues) startCompletion(editor);
          },
        })),
        validFor: /^[\w.$ -]*$/,
      };
    };

    const extensions: Extension[] = [
      history(),
      drawSelection(),
      EditorView.lineWrapping,
      hangingIndent,
      json(),
      highlighting,
      bracketMatching(),
      closeBrackets(),
      folding,
      foldGutter({ openText: '⌄', closedText: '›' }),
      changed,
      search({ top: true }),
      highlightSelectionMatches(),
      autocompletion({ override: [complete], icons: false, activateOnTyping: true, defaultKeymap: false }),
      keymap.of([
        { key: 'Shift-Alt-f', run: () => (latest.current.onFormat(), true) },
        {
          key: 'Mod-.',
          run: ({ state }) => {
            const { head } = state.selection.main;
            const here = latest.current.problems.find(({ from, to, fixes }) => fixes.length > 0 && from <= head && head <= to);
            if (here) latest.current.onFix(here.fixes[0]);
            return Boolean(here);
          },
        },
        // Tab leaves the editor, as it leaves every other field, unless it has a suggestion to take.
        { key: 'Tab', run: acceptCompletion },
        ...completionKeymap,
        ...closeBracketsKeymap,
        ...lintKeymap,
        ...foldKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...defaultKeymap,
      ]),
      hoverTooltip((editor, position) => {
        let onProblem = false;
        forEachDiagnostic(editor.state, (_diagnostic, from, to) => (onProblem ||= from <= position && position <= to));
        const help = onProblem ? null : helpFor(editor.state, position);
        if (!help?.description) return null;
        return {
          pos: position,
          above: true,
          create: () => {
            const dom = document.createElement('div');
            dom.className = 'cm-help';
            dom.textContent = help.description;
            return { dom };
          },
        };
      }),
      EditorView.domEventHandlers({
        paste: (event, { state }) => {
          const { from, to } = state.selection.main;
          if (to - from < state.doc.length || !latest.current.onPasteOver?.(event.clipboardData?.getData('text/plain') ?? '')) return false;
          event.preventDefault();
          return true;
        },
      }),
      EditorView.contentAttributes.of({ 'aria-label': latest.current.label ?? 'Spec, as JSON', tabindex: '0', spellcheck: 'false', autocapitalize: 'off' }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !update.transactions.some((transaction) => transaction.annotation(outside))) latest.current.onChange(update.state.doc.toString());
        if (update.docChanged || update.selectionSet) latest.current.onHelp(helpFor(update.state, update.state.selection.main.head));
      }),
    ];

    const start = latest.current.text;
    const editor = new EditorView({ parent: host.current!, state: EditorState.create({ doc: start, extensions }) });
    editor.dispatch({ effects: rowsToFold(start).map((range) => foldEffect.of(range)) });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, []);

  useEffect(() => {
    const editor = view.current;
    const before = editor?.state.doc.toString();
    if (!editor || before === undefined || before === text) return;
    const change = difference(before, text);
    const end = change.from + change.insert.length;
    const isNew = change.insert.length > text.length * 0.8;
    if (isNew) unfoldAll(editor);
    editor.dispatch({
      changes: change,
      annotations: outside.of(true),
      userEvent: 'input.outside',
      effects: isNew ? [] : [markChange.of({ from: Math.min(change.from + 1, end), to: end }), EditorView.scrollIntoView(change.from, { y: 'nearest', yMargin: 60 })],
    });
    editor.dispatch({ effects: rowsToFold(text, change.from, end).map((range) => foldEffect.of(range)) });
    const timer = window.setTimeout(() => editor.dispatch({ effects: markChange.of(null) }), 1200);
    return () => window.clearTimeout(timer);
  }, [text]);

  useEffect(() => {
    const editor = view.current;
    // Problems belong to a text. While the reader types on, the marks move along with it instead.
    if (!editor || editor.state.doc.toString() !== text) return;
    const { length } = editor.state.doc;
    editor.dispatch(
      setDiagnostics(
        editor.state,
        problems.map(({ from, to, severity, message, fixes }) => ({
          from: Math.min(from, length),
          to: Math.min(Math.max(to, from), length),
          severity,
          message,
          actions: fixes.map((fix) => ({ name: fix.label, apply: () => latest.current.onFix(fix) })),
        })),
      ),
    );
  }, [problems]);

  return <div ref={host} className="spec-editor min-h-0 flex-1" />;
}
