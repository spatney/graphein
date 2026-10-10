// @vitest-environment jsdom
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import type { InteractionModel } from './types';
import { InteractionController } from './controller';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const makeSurface = () => {
  const root = document.createElement('div');
  Object.assign(root.style, { position: 'relative', width: '200px', height: '120px' });
  Object.defineProperty(root, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 10, top: 20, width: 200, height: 120, right: 210, bottom: 140, x: 10, y: 20, toJSON: () => ({}) }),
  });
  document.body.appendChild(root);
  const ctx = {
    clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D;
  const surface = {
    root,
    width: 200,
    height: 120,
    interaction: { ctx },
  } as unknown as Surface;
  return { surface, root, ctx: ctx as CanvasRenderingContext2D & { clearRect: ReturnType<typeof vi.fn> } };
};

const pointer = (type: string, x: number, y: number): Event =>
  new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }) as unknown as PointerEvent;

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('InteractionController', () => {
  it('hit-tests pointer moves, paints highlights, and shows a tooltip once per active key', () => {
    let raf: FrameRequestCallback | undefined;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      raf = cb;
      return 1;
    });

    const { surface, root, ctx } = makeSurface();
    const draw = vi.fn();
    const model: InteractionModel = {
      region: { x: 0, y: 0, width: 200, height: 120 },
      hitTest: vi.fn(() => ({
        key: 'A',
        anchorX: 50,
        anchorY: 40,
        content: { title: 'Point A', rows: [{ label: 'value', value: '10' }] },
        draw,
      })),
    };

    const ctl = new InteractionController(surface, resolveTheme());
    ctl.setModel(model, resolveTheme());
    root.dispatchEvent(pointer('pointermove', 60, 65));
    raf?.(1);

    expect(model.hitTest).toHaveBeenCalledWith(50, 45);
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 200, 120);
    expect(draw).toHaveBeenCalledWith(ctx);
    expect(root.querySelector('.graphein-tooltip')?.textContent).toContain('Point A');

    root.dispatchEvent(pointer('pointermove', 62, 66));
    raf?.(2);
    expect(draw).toHaveBeenCalledTimes(1);
    ctl.destroy();
  });

  it('converts CSS-scaled pointer coordinates to surface coordinates for hover and clicks', () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(1);
      return 1;
    });
    const { surface, root } = makeSurface();
    surface.width = 100;
    surface.height = 60;
    Object.defineProperty(root, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 200, height: 120, right: 200, bottom: 120, x: 0, y: 0, toJSON: () => ({}) }),
    });
    const onPick = vi.fn();
    const hitTest = vi.fn(() => ({
      key: 'scaled',
      anchorX: 50,
      anchorY: 25,
      content: { rows: [{ label: 'Scaled', value: '1' }] },
    }));
    const pick = vi.fn(() => ({ kind: 'point' as const, fields: ['x'], tuples: [[1]] }));
    const ctl = new InteractionController(surface, resolveTheme());
    ctl.setModel({ region: { x: 0, y: 0, width: 100, height: 60 }, hitTest, pick }, resolveTheme());
    ctl.setSelect({ onPick });

    root.dispatchEvent(pointer('pointermove', 100, 50));
    expect(hitTest).toHaveBeenCalledWith(50, 25);

    root.dispatchEvent(pointer('click', 100, 50));
    expect(pick).toHaveBeenCalledWith(50, 25);
    expect(onPick).toHaveBeenCalledWith({ kind: 'point', fields: ['x'], tuples: [[1]] });
    ctl.destroy();
  });

  it('clears hover on misses and pointer leave, including pending animation frames', () => {
    const cancel = vi.fn();
    let raf: FrameRequestCallback | undefined;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      raf = cb;
      return 7;
    });
    vi.stubGlobal('cancelAnimationFrame', cancel);
    const { surface, root, ctx } = makeSurface();
    const hitTest = vi.fn().mockReturnValueOnce({
      key: 'A',
      anchorX: 20,
      anchorY: 20,
      content: { rows: [{ label: 'A', value: '1' }] },
    }).mockReturnValueOnce(null);

    const ctl = new InteractionController(surface, resolveTheme());
    ctl.setModel({ region: { x: 0, y: 0, width: 200, height: 120 }, hitTest }, resolveTheme());
    root.dispatchEvent(pointer('pointermove', 25, 25));
    raf?.(1);
    expect((root.querySelector('.graphein-tooltip') as HTMLElement).style.opacity).toBe('1');

    root.dispatchEvent(pointer('pointermove', 26, 26));
    raf?.(2);
    expect((root.querySelector('.graphein-tooltip') as HTMLElement).style.opacity).toBe('0');

    root.dispatchEvent(pointer('pointermove', 30, 30));
    root.dispatchEvent(new Event('pointerleave'));
    expect(cancel).toHaveBeenCalledWith(7);
    expect(ctx.clearRect).toHaveBeenCalled();
    ctl.destroy();
  });

  it('publishes clicks through pick, toggles cursor for pickable hover, and removes listeners on destroy', () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(1);
      return 1;
    });
    const { surface, root } = makeSurface();
    const onPick = vi.fn();
    const hitTest = vi.fn(() => ({
      key: 'B',
      anchorX: 30,
      anchorY: 30,
      content: { rows: [{ label: 'B', value: '2' }] },
    }));
    const pick = vi.fn(() => ({ kind: 'point' as const, fields: ['category'], tuples: [['B']] }));
    const model: InteractionModel = { region: { x: 0, y: 0, width: 200, height: 120 }, hitTest, pick };

    const ctl = new InteractionController(surface, resolveTheme());
    ctl.setModel(model, resolveTheme());
    ctl.setSelect({ onPick });
    root.dispatchEvent(pointer('pointermove', 40, 50));
    expect(root.style.cursor).toBe('pointer');

    root.dispatchEvent(pointer('click', 45, 55));
    expect(pick).toHaveBeenCalledWith(35, 35);
    expect(onPick).toHaveBeenCalledWith({ kind: 'point', fields: ['category'], tuples: [['B']] });

    ctl.setModel(null, resolveTheme());
    expect((root.querySelector('.graphein-tooltip') as HTMLElement).style.opacity).toBe('0');
    ctl.destroy();
    root.dispatchEvent(pointer('click', 45, 55));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.graphein-tooltip')).toBeNull();
  });

  it('fades focus in, glides between hovers, and fades out on leave', () => {
    let time = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => time);
    let frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    const run = (ms: number) => {
      time += ms;
      const due = frames;
      frames = [];
      for (const cb of due) cb(time);
    };
    const { surface, root } = makeSurface();
    const paints: Array<{ key: string; focus: number; glide: number; from?: string }> = [];
    const hoverFor = (key: string, x: number) => ({
      key,
      anchorX: x,
      anchorY: 40,
      content: { rows: [{ label: key, value: '1' }] },
      paint: (_: CanvasRenderingContext2D, state: { focus: number; glide: number; from?: { key: string } }) =>
        paints.push({ key, focus: state.focus, glide: state.glide, from: state.from?.key }),
    });
    const hitTest = vi.fn((px: number) => (px < 100 ? hoverFor('A', 40) : hoverFor('B', 140)));
    const ctl = new InteractionController(surface, resolveTheme());
    ctl.setModel({ region: { x: 0, y: 0, width: 200, height: 120 }, hitTest }, resolveTheme());

    root.dispatchEvent(pointer('pointermove', 60, 60));
    run(16); // pointer flush → starts the focus fade
    run(40);
    const fadingIn = paints.at(-1)!;
    expect(fadingIn.key).toBe('A');
    expect(fadingIn.focus).toBeGreaterThan(0);
    expect(fadingIn.focus).toBeLessThan(1);
    run(400);
    expect(paints.at(-1)!.focus).toBe(1);

    root.dispatchEvent(pointer('pointermove', 160, 60));
    run(16);
    run(60);
    const gliding = paints.at(-1)!;
    expect(gliding).toMatchObject({ key: 'B', from: 'A' });
    expect(gliding.glide).toBeGreaterThan(0);
    expect(gliding.glide).toBeLessThan(1);
    run(400);
    expect(paints.at(-1)).toMatchObject({ key: 'B', glide: 1, focus: 1 });

    root.dispatchEvent(new Event('pointerleave'));
    run(40);
    expect(paints.at(-1)!.focus).toBeLessThan(1);
    const count = paints.length;
    run(400);
    run(16);
    expect(frames).toHaveLength(0);
    expect(paints.length).toBeGreaterThan(count - 1);
    ctl.destroy();
  });

  it('hides a tooltip left up by a redraw when the pointer now rests over nothing', () => {
    let frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    const run = () => {
      const due = frames;
      frames = [];
      for (const cb of due) cb(0);
    };
    const { surface, root } = makeSurface();
    const hit = { key: 'A', anchorX: 20, anchorY: 20, content: { rows: [{ label: 'A', value: '1' }] }, draw: vi.fn() };
    const ctl = new InteractionController(surface, resolveTheme());
    ctl.setModel({ region: { x: 0, y: 0, width: 200, height: 120 }, hitTest: () => hit }, resolveTheme());
    root.dispatchEvent(pointer('pointermove', 30, 30));
    run();
    const card = root.querySelector('.graphein-tooltip') as HTMLElement;
    expect(card.style.opacity).toBe('1');

    // The redraw moved the mark away from the resting pointer.
    ctl.setModel({ region: { x: 0, y: 0, width: 200, height: 120 }, hitTest: () => null }, resolveTheme());
    run();
    expect(card.style.opacity).toBe('0');
    ctl.destroy();
  });

  it('re-resolves the hover under a resting pointer after a redraw, keeping full focus', () => {
    let time = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => time);
    let frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    const run = (ms: number) => {
      time += ms;
      const due = frames;
      frames = [];
      for (const cb of due) cb(time);
    };
    const { surface, root } = makeSurface();
    const paints: Array<{ model: string; focus: number }> = [];
    const modelFor = (name: string): InteractionModel => ({
      region: { x: 0, y: 0, width: 200, height: 120 },
      hitTest: () => ({
        key: 'A',
        anchorX: 40,
        anchorY: 40,
        content: { rows: [{ label: 'A', value: '1' }] },
        paint: (_ctx, state) => paints.push({ model: name, focus: state.focus }),
      }),
    });
    const ctl = new InteractionController(surface, resolveTheme());
    ctl.setModel(modelFor('first'), resolveTheme());
    root.dispatchEvent(pointer('pointermove', 60, 60));
    run(16);
    run(400);
    expect(paints.at(-1)).toMatchObject({ model: 'first', focus: 1 });

    ctl.setModel(modelFor('second'), resolveTheme());
    run(16);
    run(16);
    expect(paints.at(-1)).toMatchObject({ model: 'second', focus: 1 });

    paints.length = 0;
    ctl.refresh();
    expect(paints).toEqual([{ model: 'second', focus: 1 }]);
    ctl.destroy();
  });

  it('settles animated highlights immediately when requestAnimationFrame is synchronous', () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(1);
      return 1;
    });
    const { surface, root } = makeSurface();
    const paint = vi.fn();
    const hitTest = vi.fn(() => ({ key: 'A', anchorX: 20, anchorY: 20, content: { rows: [{ label: 'A', value: '1' }] }, paint }));
    const ctl = new InteractionController(surface, resolveTheme());
    ctl.setModel({ region: { x: 0, y: 0, width: 200, height: 120 }, hitTest }, resolveTheme());
    root.dispatchEvent(pointer('pointermove', 30, 30));
    expect(paint).toHaveBeenCalledTimes(1);
    expect(paint.mock.calls[0][1]).toMatchObject({ focus: 1, glide: 1 });
    ctl.destroy();
  });
});
