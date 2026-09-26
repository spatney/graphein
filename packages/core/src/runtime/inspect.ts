/**
 * DOM spec publishing — makes a rendered chart identifiable and editable by
 * external tools (agents, devtools extensions, page scripts) straight from the
 * DOM, with no JS handle required.
 *
 * Each chart/dashboard root carries:
 *   - `data-graphein-spec`: the effective spec **minus its `data` array** (config
 *     only), JSON-serialized. Compact, and no row-level data leaks into the DOM.
 *   - `data-graphein-type`: the chart/dashboard `type`, so a tool can find and
 *     filter Graphein visuals cheaply (`querySelectorAll('[data-graphein-spec]')`)
 *     without parsing JSON.
 *
 * Editing `data-graphein-spec` is **two-way**: a {@link MutationObserver} reports
 * the change and the runtime re-renders, merging the edited config with the
 * chart's existing in-memory data (see the runtime's `onExternalEdit`). Malformed
 * edits are ignored so a tool can't break a live chart mid-keystroke.
 */

/** Attribute holding the JSON-serialized config (spec without `data`). */
export const SPEC_ATTR = 'data-graphein-spec';
/** Attribute holding the chart/dashboard type, for cheap querying. */
export const TYPE_ATTR = 'data-graphein-type';

interface SpecLike {
  type?: unknown;
  data?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function stripDataDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripDataDeep);
  if (!isRecord(value)) return value;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === 'data') continue;
    result[key] = stripDataDeep(child);
  }
  return result;
}

function restoreDataDeep(config: unknown, source: unknown): unknown {
  if (Array.isArray(config)) {
    return config.map((child, index) => restoreDataDeep(child, Array.isArray(source) ? source[index] : undefined));
  }
  if (!isRecord(config)) return config;
  const result: Record<string, unknown> = { ...config };
  const sourceRecord = isRecord(source) ? source : undefined;
  if (sourceRecord && Object.prototype.hasOwnProperty.call(sourceRecord, 'data') &&
      !Object.prototype.hasOwnProperty.call(result, 'data')) {
    result.data = sourceRecord.data;
  }
  for (const [key, child] of Object.entries(config)) {
    result[key] = restoreDataDeep(child, sourceRecord?.[key]);
  }
  return result;
}

/** A copy of a spec without any nested `data` arrays (config only). */
export function stripData<T extends SpecLike>(spec: T): Omit<T, 'data'> {
  return stripDataDeep(spec) as Omit<T, 'data'>;
}

/** Serialize a spec's config (its `data` excluded) to a JSON string. */
export function serializeSpec(spec: SpecLike): string {
  return JSON.stringify(stripData(spec));
}

export interface Inspector {
  /**
   * Publish `spec`'s config to the root. Writes `data-graphein-spec` only when the
   * serialized config actually changed (so resize/animation frames don't churn the
   * DOM), and refreshes `data-graphein-type`.
   */
  write(spec: SpecLike): void;
  /** Stop observing. Leaves the published attributes in place. */
  destroy(): void;
}

export interface InspectorOptions {
  /**
   * Invoked when an external agent edits `data-graphein-spec` to a value the
   * inspector didn't write, with the parsed config object. JSON parse failures and
   * non-object payloads are swallowed (the last good render is kept).
   */
  onExternalEdit(config: Record<string, unknown>): void;
}

/**
 * Wire spec-publishing + two-way editing onto a chart/dashboard root element.
 *
 * The {@link MutationObserver} is created only when the API exists, so this is a
 * no-op observer in SSR/Node/headless environments (attributes are still set,
 * which is harmless).
 */
export function createInspector(root: HTMLElement, options: InspectorOptions): Inspector {
  // The exact string we last wrote. Doubles as the loop guard: a mutation whose
  // value equals it is our own write (or an identical re-normalization) and is
  // ignored, so external edits never echo back into a render loop.
  let lastWritten: string | null = null;
  let lastSpec: SpecLike | null = null;
  let disposed = false;

  const write = (spec: SpecLike): void => {
    const type = typeof spec.type === 'string' ? spec.type : '';
    if (type) root.setAttribute(TYPE_ATTR, type);
    const json = serializeSpec(spec);
    lastSpec = spec;
    if (json === lastWritten) return;
    lastWritten = json;
    root.setAttribute(SPEC_ATTR, json);
  };

  let observer: MutationObserver | undefined;
  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(() => {
      if (disposed) return;
      const current = root.getAttribute(SPEC_ATTR);
      if (current == null || current === lastWritten) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(current);
      } catch {
        return; // malformed JSON — keep the last good render
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      // Adopt the tool's text as the new baseline before re-rendering, so the
      // runtime's normalized re-write (and its identical follow-up mutation) is
      // recognized as ours and doesn't loop.
      lastWritten = current;
      options.onExternalEdit(restoreDataDeep(parsed, lastSpec) as Record<string, unknown>);
    });
    observer.observe(root, { attributes: true, attributeFilter: [SPEC_ATTR] });
  }

  return {
    write,
    destroy(): void {
      disposed = true;
      observer?.disconnect();
    },
  };
}
