// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fontsLoading, onFontsReady } from './fonts';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('font readiness helpers', () => {
  it('coalesces callbacks onto one document.fonts.ready listener while fonts load', async () => {
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const thenSpy = vi.spyOn(ready, 'then');
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { status: 'loading', ready },
    });
    const a = vi.fn();
    const b = vi.fn();

    expect(fontsLoading()).toBe(true);
    onFontsReady(a);
    onFontsReady(b);
    expect(thenSpy).toHaveBeenCalledTimes(1);

    resolveReady();
    await ready;
    await Promise.resolve();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });
});
