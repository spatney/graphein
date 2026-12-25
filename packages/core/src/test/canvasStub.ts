import { estimateWidth } from '../render/text';

export interface CanvasStubCall {
  name: string;
  args: unknown[];
}

export interface CanvasStubOptions {
  width?: number;
  height?: number;
  measure?: (text: string, font: string) => number;
  record?: boolean;
  stateful?: boolean;
  getImageData?: boolean;
  nullContext?: boolean;
  onCall?: (name: string, args: unknown[], state: Record<PropertyKey, unknown>) => void;
  onSet?: (name: string, value: unknown, state: Record<PropertyKey, unknown>) => void;
}

export interface CanvasStub {
  ctx: CanvasRenderingContext2D;
  calls: CanvasStubCall[];
  texts: string[];
  methodCalls(name: string): number;
  alphas(): number[];
  reset(): void;
}

/** Keeps its color stops, so two drawings can be compared by what their gradients look like. */
class StubGradient {
  readonly stops: Array<[number, string]> = [];
  addColorStop(offset: number, color: string): void {
    this.stops.push([offset, color]);
  }
}

const previousGetContexts = new WeakMap<object, typeof HTMLCanvasElement.prototype.getContext>();

export function createCanvasStub(options: CanvasStubOptions = {}): CanvasStub {
  const calls: CanvasStubCall[] = [];
  const texts: string[] = [];
  const alphaValues: number[] = [];
  const measure = options.measure ?? estimateWidth;
  const stateKeys = ['globalAlpha', 'fillStyle', 'strokeStyle', 'lineWidth', 'font', 'textAlign', 'textBaseline'];
  const stack: Record<PropertyKey, unknown>[] = [];
  const data: Record<PropertyKey, unknown> = {
    canvas: { width: options.width ?? 640, height: options.height ?? 400 },
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    createLinearGradient: () => new StubGradient(),
    createRadialGradient: () => new StubGradient(),
    createPattern: () => ({}),
    measureText: (text: string) => {
      const width = measure(String(text), String(data.font));
      return { width, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 };
    },
    setLineDash() {},
    getLineDash: () => [],
    putImageData() {},
    ...(options.getImageData === false ? {} : { getImageData: () => ({ data: new Uint8ClampedArray(4) }) }),
  };
  data.save = () => stack.push(Object.fromEntries(stateKeys.map((key) => [key, data[key]])));
  data.restore = () => {
    const state = stack.pop();
    if (state) Object.assign(data, state);
  };
  const ctx = new Proxy(data, {
    get(target, property: PropertyKey) {
      if (property in target) return target[property];
      return (...args: unknown[]) => {
        const name = String(property);
        if (options.record !== false) calls.push({ name, args });
        if (name === 'fillText' || name === 'strokeText') texts.push(String(args[0]));
        options.onCall?.(name, args, target);
        return undefined;
      };
    },
    set(target, property: PropertyKey, value: unknown) {
      if (property === 'globalAlpha') alphaValues.push(Number(value));
      target[property] = value;
      options.onSet?.(String(property), value, target);
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return {
    ctx,
    calls,
    texts,
    methodCalls: (name) => calls.filter((call) => call.name === name).length,
    alphas: () => alphaValues,
    reset() {
      calls.length = 0;
      texts.length = 0;
      alphaValues.length = 0;
    },
  };
}

export function installCanvasStub(options: CanvasStubOptions = {}): () => void {
  if (typeof HTMLCanvasElement === 'undefined') return () => {};
  const proto = HTMLCanvasElement.prototype;
  if (!previousGetContexts.has(proto)) previousGetContexts.set(proto, proto.getContext);
  HTMLCanvasElement.prototype.getContext = (() =>
    options.nullContext ? null : createCanvasStub(options).ctx) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  return restoreCanvasStub;
}

export function restoreCanvasStub(): void {
  if (typeof HTMLCanvasElement !== 'undefined') {
    const proto = HTMLCanvasElement.prototype;
    const previous = previousGetContexts.get(proto);
    if (previous) {
      proto.getContext = previous;
      previousGetContexts.delete(proto);
    }
  }
}
