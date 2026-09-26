import { describe, expect, it, vi } from 'vitest';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as core from 'graphein';
import * as internal from 'graphein/internal';
import { renderChart } from './index';

// Keep real rendering/evidence and the production controller. A test-only finding
// drives acceptance independently of how good the renderer's automatic axes are.
vi.mock('graphein', async () =>
  vi.importActual<typeof import('graphein')>('../../core/src/index'));
vi.mock('graphein/internal', async () =>
  vi.importActual<typeof import('graphein/internal')>('../../core/src/internal'));
vi.mock('../../core/src/runtime/report', async (importOriginal) => {
  const actual = await importOriginal<Pick<typeof import('graphein/internal'), 'buildRenderReport'>>();
  return {
    ...actual,
    buildRenderReport(input: internal.ReportInput): core.RenderReport {
      const report = actual.buildRenderReport(input);
      if (input.spec.title !== 'Controlled presentation replay' || input.spec.legend !== undefined) return report;
      const diagnostic: core.RenderDiagnostic = {
        code: 'test-legend-position', severity: 'warning',
        message: 'Controlled fixture requests an unspecified legend position.',
        fix: [{ op: 'add', path: '/legend', value: { position: 'bottom' } }],
        action: { kind: 'presentation', safety: 'default-only', paths: ['/legend'] },
      };
      return { ...report, ok: false, diagnostics: [...report.diagnostics, diagnostic] };
    },
  };
});

function longCategories(background: string): core.BarSpec {
  return {
    type: 'bar',
    background,
    data: Array.from({ length: 44 }, (_, i) => ({ category: `Long category ${i}`, value: i + 1 })),
    encoding: { x: { field: 'category' }, y: { field: 'value' } },
  };
}

function acceptedCandidate(background: string): core.BarSpec {
  return {
    type: 'bar',
    background,
    title: 'Controlled presentation replay',
    data: [
      { category: 'A', series: 'East', value: 2 },
      { category: 'B', series: 'East', value: 5 },
      { category: 'A', series: 'West', value: 4 },
      { category: 'B', series: 'West', value: 3 },
    ],
    encoding: { x: { field: 'category' }, y: { field: 'value' }, series: { field: 'series' } },
  };
}

function regressing(background: string): core.BarSpec {
  return {
    type: 'bar',
    background,
    data: Array.from({ length: 24 }, (_, i) => ({
      category: 'Total', value: i + 1, series: `A long series name ${i}`,
    })),
    encoding: { x: { field: 'category' }, y: { field: 'value' }, series: { field: 'series' } },
  };
}

function differentPixels(actual: ArrayLike<number>, expected: ArrayLike<number>): number {
  expect(actual.length).toBe(expected.length);
  let different = 0;
  for (let i = 0; i < actual.length; i += 4) {
    if (actual[i] !== expected[i] || actual[i + 1] !== expected[i + 1] ||
        actual[i + 2] !== expected[i + 2] || actual[i + 3] !== expected[i + 3]) different++;
  }
  return different;
}

async function decoded(png: Buffer): Promise<Uint8ClampedArray> {
  const image = await loadImage(png);
  const ctx = createCanvas(image.width, image.height).getContext('2d');
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, image.width, image.height).data;
}

function suppliedSurface(width: number, height: number) {
  const canvas = createCanvas(Math.ceil(width * 1.25 + 70), Math.ceil(height * 1.125 + 60));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#d8e7e8';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y += 11) {
    for (let x = 0; x < canvas.width; x += 11) {
      ctx.fillStyle = (x + y) % 22 ? '#416a84' : 'rgba(210,40,110,0.35)';
      ctx.fillRect(x, y, 8, 8);
    }
  }
  ctx.clearRect(0, 0, 24, 24);
  ctx.fillStyle = 'rgba(17,91,151,0.35)';
  ctx.fillRect(0, 0, 24, 24);
  ctx.save();
  ctx.translate(31, 23);
  ctx.scale(1.25, 1.125);
  const clip = { x: 5, y: 7, width: width - 10, height: height - 14 };
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.width, clip.height);
  ctx.clip();
  ctx.globalAlpha = 0.75;
  ctx.globalCompositeOperation = 'multiply';
  const matrix = ctx.getTransform();
  const transform = [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f];
  return { canvas, ctx, clip, transform };
}

function canvasPixels(surface: ReturnType<typeof suppliedSurface>): Uint8ClampedArray {
  return surface.ctx.getImageData(0, 0, surface.canvas.width, surface.canvas.height).data;
}

describe('quality replay preserves final pixels', () => {
  it.each(['transparent', 'rgba(26,48,72,0.35)'])(
    'retains the accepted candidate without stale pixels on %s', async (background) => {
      const input = acceptedCandidate(background);
      const before = structuredClone(input);
      const actual = renderChart(input, { width: 480, height: 300, quality: true });
      expect(actual.quality?.selectedPass).toBe(2);
      expect(actual.quality?.renderPasses).toBe(2);
      expect(actual.spec).toMatchObject({ background, legend: { position: 'bottom' } });
      expect(actual.quality?.applied).toEqual([expect.objectContaining({ diagnostic: 'test-legend-position' })]);
      const fresh = renderChart(actual.spec, { width: 480, height: 300 });
      expect(differentPixels(await decoded(actual.png), await decoded(fresh.png))).toBe(0);
      expect(actual.report).toEqual(fresh.report);
      expect(input).toEqual(before);
    },
  );

  it.each(['transparent', 'rgba(26,48,72,0.35)'])(
    'preserves the original long-category repro as an explicit rollback on %s', async (background) => {
      const input = longCategories(background);
      const actual = renderChart(input, { width: 240, height: 160, quality: true });
      expect(actual.quality?.renderPasses).toBe(3);
      expect(actual.quality?.selectedPass).toBe(3);
      expect(actual.quality?.stopReason).toBe('candidate-regressed');
      expect(actual.quality?.applied).toEqual([]);
      expect(actual.spec).toEqual(input);
      const fresh = renderChart(input, { width: 240, height: 160 });
      expect(differentPixels(await decoded(actual.png), await decoded(fresh.png))).toBe(0);
      expect(actual.report).toEqual(fresh.report);
    },
  );

  it.each(['transparent', 'rgba(26,48,72,0.35)'])(
    'restores the selected frame without accumulating pixels on %s', async (background) => {
      const input = regressing(background);
      const actual = renderChart(input, { width: 380, height: 260, quality: true });
      expect(actual.quality?.renderPasses).toBe(3);
      expect(actual.quality?.selectedPass).toBe(3);
      expect(actual.quality?.iterations.map((i) => i.phase)).toEqual(['initial', 'candidate', 'restore']);
      expect(actual.spec).toEqual(input);
      const fresh = renderChart(actual.spec, { width: 380, height: 260 });
      expect(differentPixels(await decoded(actual.png), await decoded(fresh.png))).toBe(0);
      expect(actual.report).toEqual(fresh.report);
    },
  );

  it.each([
    { name: 'accepted transparent candidate', spec: acceptedCandidate('transparent'), width: 480, height: 300, passes: 2 },
    { name: 'accepted opaque candidate with caller compositing', spec: acceptedCandidate('#ffffff'), width: 480, height: 300, passes: 2 },
    { name: 'transparent rollback', spec: regressing('transparent'), width: 380, height: 260, passes: 3 },
  ])('preserves caller content, transforms, clipping and state for $name', ({ spec, width, height, passes }) => {
    const actual = suppliedSurface(width, height);
    const fresh = suppliedSurface(width, height);
    const interaction = suppliedSurface(width, height);
    const originalInteraction = canvasPixels(interaction);
    const original = canvasPixels(actual);
    const fill = actual.ctx.fillRect.bind(actual.ctx);
    let renders = 0;
    actual.ctx.fillRect = (x, y, w, h) => {
      if (x === 0 && y === 0 && w === width && h === height) renders++;
      fill(x, y, w, h);
    };
    const measure = createCanvas(1, 1).getContext('2d');
    internal.setMeasureContext(measure as unknown as CanvasRenderingContext2D);
    try {
      const result = core.draft(spec, {
        repair: false, quality: true,
        target: {
          marks: actual.ctx as unknown as CanvasRenderingContext2D,
          interaction: interaction.ctx as unknown as CanvasRenderingContext2D,
          width, height, clip: actual.clip,
        },
      });
      expect(result.rendered).toBe(true);
      expect(result.quality?.renderPasses).toBe(passes);
      expect(result.quality?.selectedPass).toBe(passes);
      expect(renders).toBe(passes);
      expect(result.quality?.renderPasses).toBeLessThanOrEqual(3);
      if (passes === 2) {
        expect(result.quality?.applied).toEqual([expect.objectContaining({ diagnostic: 'test-legend-position' })]);
      } else {
        expect(result.quality?.applied).toEqual([]);
      }
      expect(result.valid).toBe(true);
      const selected = result.spec as core.AnySpec;
      const freshReport = internal.renderToContext({
        marks: fresh.ctx as unknown as CanvasRenderingContext2D,
        width, height, clip: fresh.clip,
      }, selected);
      expect(differentPixels(canvasPixels(actual), canvasPixels(fresh))).toBe(0);
      expect(result.report).toEqual(freshReport);
      expect(Array.from(canvasPixels(actual).slice(0, 4))).toEqual(Array.from(original.slice(0, 4)));
      expect(differentPixels(canvasPixels(interaction), originalInteraction)).toBe(0);
      const matrix = actual.ctx.getTransform();
      expect([matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f]).toEqual(actual.transform);
      expect(actual.ctx.globalAlpha).toBeCloseTo(0.75, 2);
      expect(actual.ctx.globalCompositeOperation).toBe('multiply');

      // A following caller paint must still obey exactly the same clip.
      for (const surface of [actual, fresh]) {
        surface.ctx.fillStyle = '#ed31ab';
        surface.ctx.fillRect(-100, -100, width + 200, height + 200);
      }
      expect(differentPixels(canvasPixels(actual), canvasPixels(fresh))).toBe(0);
      actual.ctx.restore();
      const restored = actual.ctx.getTransform();
      expect([restored.a, restored.b, restored.c, restored.d, restored.e, restored.f]).toEqual([1, 0, 0, 1, 0, 0]);
    } finally {
      internal.setMeasureContext(null);
    }
  });

  it('unwinds failed candidate transforms and restores the original underlay before rollback', () => {
    const width = 240;
    const height = 160;
    const input = longCategories('transparent');
    const actual = suppliedSurface(width, height);
    const fresh = suppliedSurface(width, height);
    const fill = actual.ctx.fillRect.bind(actual.ctx);
    let renders = 0;
    actual.ctx.fillRect = (x, y, w, h) => {
      if (x === 0 && y === 0 && w === width && h === height) renders++;
      fill(x, y, w, h);
      if (renders === 2) {
        actual.ctx.translate(37, 19);
        actual.ctx.beginPath();
        actual.ctx.rect(0, 0, 5, 5);
        actual.ctx.clip();
        actual.ctx.fillStyle = '#ff00ff';
        fill(0, 0, 5, 5);
        throw new Error('Candidate paint failed');
      }
    };
    internal.setMeasureContext(createCanvas(1, 1).getContext('2d') as unknown as CanvasRenderingContext2D);
    try {
      const result = core.draft(input, {
        repair: false, quality: true,
        target: { marks: actual.ctx as unknown as CanvasRenderingContext2D, width, height, clip: actual.clip },
      });
      expect(result.quality?.stopReason).toBe('candidate-failed');
      expect(result.quality?.renderPasses).toBe(3);
      expect(renders).toBe(3);
      expect(result.spec).toBe(input);
      const freshReport = internal.renderToContext({
        marks: fresh.ctx as unknown as CanvasRenderingContext2D, width, height, clip: fresh.clip,
      }, input);
      expect(differentPixels(canvasPixels(actual), canvasPixels(fresh))).toBe(0);
      expect(result.report).toEqual(freshReport);
      actual.ctx.restore();
      const restored = actual.ctx.getTransform();
      expect([restored.a, restored.b, restored.c, restored.d, restored.e, restored.f]).toEqual([1, 0, 0, 1, 0, 0]);
    } finally {
      internal.setMeasureContext(null);
    }
  });

  it('restores caller pixels and the save stack after an initial paint failure', () => {
    const width = 240;
    const height = 160;
    const actual = suppliedSurface(width, height);
    const original = canvasPixels(actual);
    const fill = actual.ctx.fillRect.bind(actual.ctx);
    let renders = 0;
    actual.ctx.fillRect = (x, y, w, h) => {
      if (x === 0 && y === 0 && w === width && h === height) renders++;
      actual.ctx.fillStyle = '#ff00ff';
      fill(x, y, w, h);
      throw new Error('Initial paint failed');
    };
    const result = core.draft(longCategories('transparent'), {
      repair: false, quality: true,
      target: { marks: actual.ctx as unknown as CanvasRenderingContext2D, width, height, clip: actual.clip },
    });
    expect(result.rendered).toBe(false);
    expect(result.renderError).toBe('Initial paint failed');
    expect(result.quality?.stopReason).toBe('render-failed');
    expect(result.quality?.renderPasses).toBe(1);
    expect(renders).toBe(1);
    expect(differentPixels(canvasPixels(actual), original)).toBe(0);
    actual.ctx.restore();
    const matrix = actual.ctx.getTransform();
    expect([matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f]).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('does not read or replace caller pixels on the default single-render path', () => {
    const width = 240;
    const height = 160;
    const input = longCategories('transparent');
    const actual = suppliedSurface(width, height);
    const fresh = suppliedSurface(width, height);
    const read = vi.spyOn(actual.ctx, 'getImageData');
    try {
      const result = core.draft(input, {
        repair: false,
        target: { marks: actual.ctx as unknown as CanvasRenderingContext2D, width, height, clip: actual.clip },
      });
      expect(result.rendered).toBe(true);
      expect(result.quality).toBeUndefined();
      expect(read).not.toHaveBeenCalled();
      internal.renderToContext({
        marks: fresh.ctx as unknown as CanvasRenderingContext2D, width, height, clip: fresh.clip,
      }, input);
      expect(differentPixels(canvasPixels(actual), canvasPixels(fresh))).toBe(0);
    } finally {
      read.mockRestore();
    }
  });

  it('explicitly blocks unsafe retries when a supplied target cannot provide a baseline', () => {
    const width = 240;
    const height = 160;
    const input = longCategories('transparent');
    const actual = suppliedSurface(width, height);
    const read = vi.spyOn(actual.ctx, 'getImageData').mockImplementation(() => {
      throw new Error('Pixel reads unavailable');
    });
    internal.setMeasureContext(createCanvas(1, 1).getContext('2d') as unknown as CanvasRenderingContext2D);
    try {
      const result = core.draft(input, {
        repair: false, quality: true,
        target: { marks: actual.ctx as unknown as CanvasRenderingContext2D, width, height, clip: actual.clip },
      });
      expect(result.rendered).toBe(true);
      expect(result.spec).toBe(input);
      expect(result.quality?.renderPasses).toBe(1);
      expect(result.quality?.stopReason).toBe('blocked');
      expect(result.quality?.applied).toEqual([]);
      expect(result.quality?.rejected).toContainEqual(expect.objectContaining({
        reason: expect.stringContaining('Pixel reads unavailable'),
      }));
    } finally {
      read.mockRestore();
      internal.setMeasureContext(null);
    }
  });
});
