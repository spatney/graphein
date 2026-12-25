/**
 * Minimal, apply-only JSON Patch (RFC 6902) used by `repairSpec` to apply the
 * safe `fix` operations that `validateSpec` attaches to errors. Pure: returns a
 * new document, never mutates the input. Only the objects along a patched path
 * are copied; everything else — the data rows above all — is shared.
 */

export type JsonPatchOp =
  | { op: 'add'; path: string; value: unknown }
  | { op: 'replace'; path: string; value: unknown }
  | { op: 'remove'; path: string };

/** Decode a single JSON Pointer reference token (~1 → /, ~0 → ~). */
function decode(token: string): string {
  if (/~(?:[^01]|$)/.test(token)) throw new Error(`Invalid JSON Pointer token: ${token}`);
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** Parse a JSON Pointer ("/a/b/0") into its decoded segments. */
function parsePointer(pointer: string): string[] {
  if (pointer === '') return [];
  if (pointer[0] !== '/') throw new Error(`Invalid JSON Pointer: ${pointer}`);
  return pointer.slice(1).split('/').map(decode);
}

/**
 * Convert a dotted/bracketed validation path (`encoding.x.type`,
 * `transform[0].calculate`, `values[2].op`) into a JSON Pointer
 * (`/encoding/x/type`, `/transform/0/calculate`, `/values/2/op`). Authoring
 * fixes from the same `path` an error already reports keeps the two in sync.
 */
export function toPointer(path: string): string {
  if (path === '') return '';
  const parts: string[] = [];
  for (const seg of path.replace(/\[(\d+)\]/g, '.$1').split('.')) {
    if (seg === '') continue;
    parts.push(pointerSegment(seg));
  }
  return '/' + parts.join('/');
}

/** One property name as it is written in a JSON Pointer. */
export function pointerSegment(name: string): string {
  return name.replace(/~/g, '~0').replace(/\//g, '~1');
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
}

function isBlockedSegment(seg: string): boolean {
  return seg === '__proto__' || seg === 'constructor' || seg === 'prototype';
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function arrayIndex(seg: string, allowAppend: boolean): number | 'append' | null {
  if (seg === '-') return allowAppend ? 'append' : null;
  if (!/^(0|[1-9]\d*)$/.test(seg)) return null;
  const index = Number(seg);
  return Number.isSafeInteger(index) ? index : null;
}

/** The container at `key`, replaced by a copy the first time this patch touches it. */
function ownedChild(parent: Record<string, unknown> | unknown[], key: string | number, owned: Set<unknown>): unknown {
  const container = parent as Record<string | number, unknown>;
  return (container[key] = ownedCopy(container[key], owned));
}

function ownedCopy(value: unknown, owned: Set<unknown>): unknown {
  if (owned.has(value) || (!Array.isArray(value) && !isObject(value))) return value;
  const copy = Array.isArray(value) ? [...value] : { ...value };
  owned.add(copy);
  return copy;
}

/** Apply one op to `doc`, whose root this patch already owns. */
function applyOne(doc: unknown, op: JsonPatchOp, owned: Set<unknown>): unknown {
  let segments: string[];
  try {
    segments = parsePointer(op.path);
  } catch {
    return doc;
  }
  if (segments.some(isBlockedSegment)) return doc;
  if (segments.length === 0) {
    // Whole-document replace/add; remove of root is a no-op we ignore.
    return op.op === 'remove' ? doc : (op as { value: unknown }).value;
  }

  // Navigate to the parent container of the target.
  let parent: unknown = doc;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (Array.isArray(parent)) {
      const idx = arrayIndex(seg, false);
      if (idx === null || idx === 'append' || idx < 0 || idx >= parent.length) return doc;
      parent = ownedChild(parent, idx, owned);
    } else if (isObject(parent)) {
      if (!hasOwn(parent, seg)) return doc;
      parent = ownedChild(parent, seg, owned);
    } else {
      // Path does not resolve; skip this op rather than throw — repair is best-effort.
      return doc;
    }
    if (parent === undefined || parent === null) return doc;
  }

  const key = segments[segments.length - 1];

  if (Array.isArray(parent)) {
    const parsed = arrayIndex(key, op.op === 'add');
    if (parsed === null) return doc;
    const idx = parsed === 'append' ? parent.length : parsed;
    if (op.op === 'remove') {
      if (idx >= 0 && idx < parent.length) parent.splice(idx, 1);
    } else if (op.op === 'add') {
      if (idx >= 0 && idx <= parent.length) parent.splice(idx, 0, op.value);
    } else {
      if (idx >= 0 && idx < parent.length) parent[idx] = op.value;
    }
  } else if (isObject(parent)) {
    if (op.op === 'remove') {
      if (hasOwn(parent, key)) delete parent[key];
    } else {
      parent[key] = (op as { value: unknown }).value;
    }
  }
  return doc;
}

/** Apply an ordered list of patch ops, returning a new document that shares untouched parts with `doc`. */
export function applyPatch<T>(doc: T, ops: readonly JsonPatchOp[]): T {
  const owned = new Set<unknown>();
  let out: unknown = ownedCopy(doc, owned);
  for (const op of ops) out = ownedCopy(applyOne(out, op, owned), owned);
  return out as T;
}
