import { applyPatch, type AnySpec, type JsonPatchOp } from 'graphein';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { withTheme } from '../lib/engine';
import { carryOver, formatJson, parseJson } from '../lib/json';
import { useTheme, type ThemeName } from '../lib/theme';
import type { Misspelling } from '../reference/schema';
import { defaultArgs, type Story, type StoryArgs } from '../stories/types';
import { withAwkwardData, withNewNumbers, withRowsOf } from './awkward';
import { check, type Checked } from './check';
import { exampleSpec } from './example';
import { themeOf, type EditorState } from './link';
import type { StageSize } from './sizes';

/** Typing settles for this long before the chart follows. */
const PAUSE = 140;

type Spelling = (document: unknown) => Misspelling[];

/**
 * The state of the editor. The text is the only source of truth: the controls, the theme and
 * the awkward data all rewrite it, so what is copied is what is on the stage.
 */
export function useWorkspace(story: Story | null, opened: EditorState) {
  const site = useTheme();
  const [state, setState] = useState(opened);
  const [settled, setSettled] = useState(opened.text);
  const [spelling, setSpelling] = useState<Spelling | null>(null);
  const [turn, setTurn] = useState(0);
  const pause = useRef(0);
  const current = useRef(state);
  current.current = state;

  useEffect(() => {
    let here = true;
    void import('../reference/schema').then(({ misspellings }) => here && setSpelling(() => misspellings));
    return () => {
      here = false;
      window.clearTimeout(pause.current);
    };
  }, []);

  const checked = useMemo(() => check(settled, spelling), [settled, spelling]);
  const drawable = useRef<AnySpec | null>(null);
  if (checked.spec) drawable.current = checked.spec;
  const parsed = useRef<unknown>(null);
  if (checked.value !== undefined) parsed.current = checked.value;

  const type = useCallback((text: string) => {
    setState((before) => ({ ...before, text }));
    window.clearTimeout(pause.current);
    pause.current = window.setTimeout(() => setSettled(text), PAUSE);
  }, []);

  const put = useCallback((change: Partial<EditorState>) => {
    window.clearTimeout(pause.current);
    const next = { ...current.current, ...change };
    current.current = next;
    setState(next);
    setSettled(next.text);
  }, []);

  /** The spec as it is now, or `null` while the text isn't JSON and nothing but typing can change it. */
  const read = () => {
    const result = parseJson(current.current.text);
    return result.ok && result.value && typeof result.value === 'object' && !Array.isArray(result.value) ? (result.value as AnySpec) : null;
  };
  const rewrite = (how: (spec: AnySpec) => unknown, change: Partial<EditorState> = {}) => {
    const spec = read();
    if (spec) put({ ...change, text: formatJson(how(spec)) });
  };

  const setTheme = (theme: ThemeName) => rewrite((spec) => withTheme(spec, theme));

  // A chart in the page's theme follows the page. One that was given another theme keeps it.
  const wasSite = useRef(site);
  useEffect(() => {
    const before = wasSite.current;
    wasSite.current = site;
    const spec = read();
    if (before !== site && spec && themeOf(spec) === before) setTheme(site);
  }, [site]);

  const actions = {
    type,
    /** Puts another spec in its place, as text that may still have mistakes or as a finished spec. */
    replace: (text: string) => put({ text, dataCase: '', clean: undefined }),
    replaceSpec: (spec: unknown) => put({ text: formatJson(spec) }),
    format: () => rewrite((spec) => spec),
    fix: (patch: JsonPatchOp[]) => rewrite((spec) => applyPatch(spec, patch)),
    setSize: (size: StageSize) => put({ size }),
    setTheme,
    setSketch: (on: boolean) => rewrite((spec) => (on ? { ...spec, sketch: true } : Object.fromEntries(Object.entries(spec).filter(([key]) => key !== 'sketch')))),
    /** Makes the change the control stands for, except where the spec has been edited by hand. */
    setArg: (id: string, value: StoryArgs[string]) => {
      if (!story) return;
      const { args: before, clean, dataCase } = current.current;
      const args = { ...before, [id]: value };
      const change = (spec: AnySpec, data: string) => {
        const as = (choice: StoryArgs) => JSON.parse(JSON.stringify(exampleSpec(story, { args: choice, dataCase: data, theme: themeOf(spec) }))) as unknown;
        return carryOver(spec, as(before), as(args)) as AnySpec;
      };
      rewrite((spec) => change(spec, dataCase), { args, clean: clean && change(clean, '') });
    },
    setDataCase: (dataCase: string) => {
      const clean = current.current.clean ?? read();
      rewrite((spec) => withAwkwardData(withRowsOf(spec, clean as AnySpec), dataCase), { dataCase, clean: dataCase ? (clean as AnySpec) : undefined });
    },
    newNumbers: () => {
      setTurn(turn + 1);
      rewrite((spec) => withNewNumbers(spec, turn + 1));
    },
    setRows: (rows: unknown[]) => rewrite((spec) => ({ ...spec, data: rows }), { dataCase: '', clean: undefined }),
    reset: () => {
      const args = story ? defaultArgs(story) : {};
      const spec = read();
      put({ args, dataCase: '', clean: undefined, text: formatJson(exampleSpec(story, { args, dataCase: '', theme: spec ? themeOf(spec) : site })) });
    },
  };

  const pristine = useMemo(() => {
    const args = story ? defaultArgs(story) : {};
    return settled === formatJson(exampleSpec(story, { args, dataCase: '', theme: themeOf(checked.value) }));
  }, [story, settled, checked]);

  return {
    ...state,
    checked: checked satisfies Checked,
    /** The last version that could be drawn. */
    drawn: drawable.current,
    /** The last version that could be parsed, for looking things up while the text is broken. */
    parsed: parsed.current,
    spelling,
    pristine,
    theme: themeOf(checked.value ?? drawable.current),
    actions,
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
