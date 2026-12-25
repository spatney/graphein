/** Finds what is wrong with the text in the editor, where, and what would put it right. */
import { applyPatch, repairSpec, toPointer, validateSpec, type AnySpec, type JsonPatchOp, type ValidationError } from 'graphein';
import { fromPointer, locate, parseJson, toPath, type Path } from '../lib/json';
import type { Misspelling } from '../reference/schema';

export interface Fix {
  label: string;
  patch: JsonPatchOp[];
}

export interface Problem {
  /** Advice about a spec that does what it says is `info`. It can be right to ignore it. */
  severity: 'error' | 'warning' | 'info';
  /** Where it is in the spec, as `encoding.y.field`. Empty for the whole of it. */
  path: string;
  message: string;
  from: number;
  to: number;
  fixes: Fix[];
}

export interface Checked {
  text: string;
  /** The parsed text. `undefined` while it isn't valid JSON. */
  value: unknown;
  /** The spec, when there is nothing in the way of drawing it. */
  spec: AnySpec | null;
  problems: Problem[];
}

const short = (value: unknown) => {
  const text = JSON.stringify(value) ?? '';
  return text.length > 32 ? `${text.slice(0, 30)}…` : text;
};

export function describeChange(op: JsonPatchOp): string {
  if (op.path === '') return 'Rewrite it';
  if (op.op === 'remove') return 'Remove it';
  return `${op.op === 'add' ? 'Add' : 'Change to'} ${short(op.value)}`;
}

/** Points at a value, or at the name of the thing that is missing it. */
function rangeOf(text: string, path: Path): { from: number; to: number } {
  const place = locate(text, path);
  const isContainer = text[place.from] === '{' || text[place.from] === '[';
  if (isContainer) return place.key ?? { from: place.from, to: place.from + 1 };
  return place;
}

/** The new name, when two steps of a patch add a property and remove another beside it. That is how a misspelled one is renamed. */
function renamedTo(first?: JsonPatchOp, second?: JsonPatchOp): string | undefined {
  if (first?.op !== 'add' || second?.op !== 'remove') return undefined;
  const [added, removed] = [first, second].map(({ path }) => fromPointer(path));
  return added.slice(0, -1).join() === removed.slice(0, -1).join() ? String(added[added.length - 1]) : undefined;
}

function fixesFor(problem: ValidationError, value: unknown): Fix[] {
  if (problem.fix) {
    const name = renamedTo(...problem.fix);
    return [name ? rename(value, toPath(problem.path), name) : { label: describeChange(problem.fix[0]), patch: problem.fix }];
  }
  return (problem.suggestion?.candidates ?? []).slice(0, 2).map((value) => {
    const op: JsonPatchOp = { op: 'replace', path: toPointer(problem.path), value };
    return { label: describeChange(op), patch: [op] };
  });
}

export function check(text: string, spelling: ((document: unknown) => Misspelling[]) | null): Checked {
  const parsed = parseJson(text);
  if (!parsed.ok) {
    return { text, value: undefined, spec: null, problems: [{ severity: 'error', path: '', ...parsed.problem, fixes: [] }] };
  }
  const { value } = parsed;
  const first = validateSpec(value);
  // A misspelled type hides everything else that is wrong, so look past it.
  const type = first.errors.find(({ path }) => path === 'type')?.suggestion?.candidates[0];
  const readable = type === undefined ? value : { ...(value as object), type };
  const beyond = type === undefined ? { errors: [], warnings: [] } : validateSpec(readable);
  const problems = [
    ...[...first.errors, ...beyond.errors].map((problem) => ({ problem, severity: 'error' as const })),
    ...[...first.warnings, ...beyond.warnings].map((problem) => ({ problem, severity: problem.rule && !problem.requiresDecision ? ('info' as const) : ('warning' as const) })),
  ].map(({ problem, severity }): Problem => {
    const fixes = fixesFor(problem, value);
    // Once there is a suggestion, the list of every other possibility is noise.
    const message = fixes.length ? problem.message.replace(/ Expected one of: .*$/, '') : problem.message;
    return { severity, path: problem.path, message, ...rangeOf(text, toPath(problem.path)), fixes };
  });

  const seen = new Set(problems.map(({ path }) => path));
  for (const { path, what, message, candidates } of spelling?.(readable) ?? []) {
    const dotted = path.reduce<string>((all, step) => (typeof step === 'number' ? `${all}[${step}]` : all ? `${all}.${step}` : step), '');
    if (seen.has(dotted)) continue;
    const place = locate(text, path);
    problems.push({
      severity: 'warning',
      path: dotted,
      message,
      ...(what === 'name' && place.key ? place.key : { from: place.from, to: place.to }),
      fixes: candidates.slice(0, 1).map((candidate) => (what === 'value' ? respell(dotted, candidate) : rename(value, path, candidate))),
    });
  }
  return { text, value, spec: first.valid ? (value as AnySpec) : null, problems };
}

const respell = (path: string, value: string): Fix => {
  const op: JsonPatchOp = { op: 'replace', path: toPointer(path), value };
  return { label: describeChange(op), patch: [op] };
};

/** Patches can't rename, so the property's owner is written again with the new name in the old place. */
function rename(document: unknown, path: Path, name: string): Fix {
  const owner = path.slice(0, -1).reduce<unknown>((value, step) => (value as Record<string | number, unknown>)[step], document) as Record<string, unknown>;
  const renamed = Object.fromEntries(Object.entries(owner).map(([key, value]) => [key === path[path.length - 1] ? name : key, value]));
  const pointer = path.slice(0, -1).map((step) => `/${String(step).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
  return { label: `Change to ${JSON.stringify(name)}`, patch: [{ op: 'replace', path: pointer, value: renamed }] };
}

export type RepairLevel = 'safe' | 'data';

interface Repair {
  spec: unknown;
  /** Each change in words: what it is about, what happens, and why. */
  changes: { path: string; change: string; reason: string }[];
}

/** Everything that can be fixed at once: what the library is sure about, then the misspellings. */
export function repair(value: unknown, level: RepairLevel, spelling: ((document: unknown) => Misspelling[]) | null): Repair {
  const { spec: repaired, appliedDetails } = repairSpec(value, { level });
  const ops = appliedDetails.map(({ op }) => op);
  const changes = appliedDetails.flatMap(({ op, rationale }, at) => {
    // A rename is one change, told where the old name is removed.
    if (renamedTo(op, ops[at + 1])) return [];
    const name = renamedTo(ops[at - 1], op);
    return { path: fromPointer(op.path).join('.'), change: name ? `Change to ${JSON.stringify(name)}` : describeChange(op), reason: /^validator/.test(rationale) ? '' : rationale };
  });
  let spec = repaired;
  for (let more = true; more; ) {
    more = false;
    for (const { path, what, candidates } of spelling?.(spec) ?? []) {
      if (!candidates.length) continue;
      const fix = what === 'value' ? respell(path.join('.').replace(/\.(\d+)/g, '[$1]'), candidates[0]) : rename(spec, path, candidates[0]);
      spec = applyPatch(spec, fix.patch);
      changes.push({ path: path.join('.'), change: fix.label, reason: '' });
      more = true;
      break;
    }
  }
  return { spec, changes };
}
