import { describe, expect, it, vi } from 'vitest';
import { renderChartHandler } from './handlers.js';

vi.mock('graphein', async (importOriginal) => ({
  ...(await importOriginal<typeof import('graphein')>()),
  renderToSVG: (spec: { type: string }, { width, height }: { width: number; height: number }) => ({
    svg: `<svg width="${width}" height="${height}"></svg>`,
    report: { type: spec.type, ok: true, diagnostics: [], summary: 'drawn', markCount: 2, seriesCount: 1, colorCount: 1 },
  }),
}));

describe('render_chart as SVG', () => {
  const spec = { type: 'bar', data: [{ a: 'x', b: 1 }, { a: 'y', b: 2 }], encoding: { x: { field: 'a' }, y: { field: 'b' } }, dimensions: { width: 300 } };

  it('returns the markup as a resource with the report of the vector pass', () => {
    const out = renderChartHandler({ spec, format: 'svg', height: 200 });
    expect(out.isError).toBe(false);
    expect(out.content.find((c) => c.type === 'resource')).toMatchObject({
      resource: { mimeType: 'image/svg+xml', text: '<svg width="300" height="200"></svg>' },
    });
    expect(out.content.some((c) => c.type === 'image')).toBe(false);
    expect(out.structuredContent).toMatchObject({ rendered: true, summary: 'drawn', pixelSize: { width: 300, height: 200 } });
  });
});
