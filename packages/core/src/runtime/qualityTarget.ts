import type { HeadlessTarget } from './headless';

interface SavedContext {
  view: CanvasRenderingContext2D;
  problem?: string;
  begin(): void;
  end(): void;
  restorePixels(): void;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function saveContext(ctx: CanvasRenderingContext2D): SavedContext {
  let pixels: ImageData | undefined;
  let problem: string | undefined;
  try {
    const { width, height } = ctx.canvas;
    if (!(width > 0 && height > 0)) throw new Error('The canvas has no readable pixel area.');
    pixels = ctx.getImageData(0, 0, width, height);
    if (!pixels || pixels.width !== width || pixels.height !== height ||
        pixels.data.length !== width * height * 4) {
      pixels = undefined;
      throw new Error('The context did not provide a pixel snapshot.');
    }
  } catch (error) {
    problem = `Cannot safely replay the supplied headless target: ${message(error)}`;
  }

  let depth = 0;
  let saved = false;
  const methods = new Map<PropertyKey, unknown>();
  const view = new Proxy(ctx, {
    get(target, key) {
      if (key === 'save') return () => { target.save(); depth++; };
      if (key === 'restore') return () => {
        if (depth > 0) { target.restore(); depth--; }
      };
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      if (!methods.has(key)) methods.set(key, (...args: unknown[]) => Reflect.apply(value, target, args));
      return methods.get(key);
    },
    set(target, key, value) {
      methods.delete(key);
      return Reflect.set(target, key, value, target);
    },
  });

  return {
    view,
    problem,
    begin() {
      ctx.save();
      saved = true;
      depth = 0;
    },
    end() {
      // Unwind renderer saves even when a failed paint never reached its restore.
      try {
        while (depth > 0) { depth--; ctx.restore(); }
      } finally {
        if (saved) { saved = false; ctx.restore(); }
      }
    },
    restorePixels() {
      if (!pixels) return;
      if (ctx.canvas.width !== pixels.width || ctx.canvas.height !== pixels.height) {
        throw new Error('The supplied canvas dimensions changed during quality evaluation.');
      }
      // ImageData ignores transform/clip/compositing, restoring the exact underlay
      // rather than clearing caller content or re-blending a transparent frame.
      ctx.putImageData(pixels, 0, 0);
    },
  };
}

export interface QualityTargetReplay {
  readonly problem?: string;
  paint<T>(draw: (target: HeadlessTarget) => T): T;
  restore(): void;
}

/** Private per-invocation baseline; never stored on the spec or returned report. */
export function createQualityTarget(target: HeadlessTarget): QualityTargetReplay {
  const marks = target.marks;
  const interaction = target.interaction;
  const first = saveContext(marks);
  const second = interaction && interaction !== marks && interaction.canvas !== marks.canvas
    ? saveContext(interaction) : undefined;
  const contexts = second ? [first, second] : [first];
  const replayTarget: HeadlessTarget = {
    ...target,
    marks: first.view,
    interaction: second?.view ?? first.view,
  };
  let painted = false;
  const restore = () => {
    for (const context of contexts) context.restorePixels();
  };
  return {
    problem: contexts.find((context) => context.problem)?.problem,
    restore,
    paint<T>(draw: (target: HeadlessTarget) => T): T {
      let outcome: { ok: true; value: T } | { ok: false; error: unknown };
      try {
        for (const context of contexts) context.begin();
        if (painted) restore();
        painted = true;
        outcome = { ok: true, value: draw(replayTarget) };
      } catch (error) {
        outcome = { ok: false, error };
      }
      let failure: unknown;
      let cleanupFailed = false;
      for (let i = contexts.length - 1; i >= 0; i--) {
        try { contexts[i].end(); } catch (error) {
          cleanupFailed = true;
          failure ??= error;
        }
      }
      if (!outcome.ok) throw outcome.error;
      if (cleanupFailed) throw failure;
      return outcome.value;
    },
  };
}
