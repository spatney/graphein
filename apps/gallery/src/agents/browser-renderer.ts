/**
 * Stands in for `@graphein/node` when the MCP tools run in the page (see the alias in
 * vite.config.ts): the same drawing code, on the browser's canvas instead of a native one.
 */
import { draft, renderToContext, type AnySpec, type DraftResult, type QualityOptions } from 'graphein';

interface ImageOptions {
  width?: number;
  height?: number;
  dpr?: number;
  quality?: boolean | QualityOptions;
}

export class NodeRenderError extends Error {
  constructor(readonly result: DraftResult) {
    super(result.renderError ?? 'The chart could not be drawn.');
  }
}

export function validateRenderImageOptions(options: ImageOptions = {}, spec?: AnySpec) {
  const { width = spec?.dimensions?.width ?? 800, height = spec?.dimensions?.height ?? 500, dpr = 2 } = options;
  for (const [name, value, most] of [['width', width, 8192], ['height', height, 8192], ['dpr', dpr, 4]] as const) {
    if (!(value > 0 && value <= most)) throw new RangeError(`"${name}" must be a number above 0, and ${most} at most.`);
  }
  return { width, height, dpr };
}

export function renderChart(spec: AnySpec, options: ImageOptions = {}) {
  const { width, height, dpr } = validateRenderImageOptions(options, spec);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const marks = canvas.getContext('2d')!;
  marks.scale(dpr, dpr);

  const target = { marks, width, height };
  const selected = options.quality ? draft(spec, { target, repair: false, quality: options.quality }) : null;
  if (selected && !selected.report) throw new NodeRenderError(selected);
  const report = selected?.report ?? renderToContext(target, spec);

  return {
    // The tools ask a Node buffer for its base64 text, and this answers the same way.
    png: { toString: () => canvas.toDataURL('image/png').split(',')[1] },
    report,
    spec: (selected?.spec as AnySpec | undefined) ?? spec,
    quality: selected?.quality,
    width: canvas.width,
    height: canvas.height,
  };
}
