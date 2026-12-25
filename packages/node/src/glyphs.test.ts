import { GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas';
import type { AnySpec } from 'graphein';
import { describe, expect, it } from 'vitest';
import { glyphFonts } from './glyphs';
import { renderChart } from './index';

const bars = (names: string[], extra: object = {}): AnySpec => ({
  type: 'bar', data: names.map((name, i) => ({ name, value: i + 1 })),
  encoding: { x: { field: 'name' }, y: { field: 'value' } }, ...extra,
}) as AnySpec;

/** A context that notes the font, baseline and height of what it is asked to draw. */
function recorder() {
  const drawn: Array<{ text: string; font: string; baseline: string; y: number }> = [];
  const ctx = {
    font: '12px Inter', textBaseline: 'top',
    fillText(text: string, _x: number, y: number) { drawn.push({ text, font: ctx.font, baseline: ctx.textBaseline, y }); },
    strokeText() {},
    measureText: () => ({ width: 10, actualBoundingBoxAscent: ctx.textBaseline === 'top' ? -3 : 9 }),
  };
  return { ctx: ctx as unknown as SKRSContext2D, drawn };
}

const INSTALLED = ['Arial', 'Malgun Gothic', 'Microsoft YaHei', 'Yu Gothic', 'Segoe UI Emoji'];

describe('fallback fonts', () => {
  it('leaves ordinary text to the chart\'s own typeface', () => {
    const { ctx, drawn } = recorder();
    glyphFonts(bars(['a']), [], () => INSTALLED).apply(ctx).fillText('Crème brûlée – 42 €', 0, 5);
    expect(drawn).toEqual([{ text: 'Crème brûlée – 42 €', font: '12px Inter', baseline: 'top', y: 5 }]);
  });

  it.each([
    ['its locale', bars(['東京'], { locale: 'ja-JP' }), 'Yu Gothic'],
    ['kana elsewhere in the chart', bars(['東京', 'サッポロ']), 'Yu Gothic'],
    ['no other sign', bars(['东京']), 'Microsoft YaHei'],
  ])('prefers the character shapes of %s', (_, spec, family) => {
    const { ctx, drawn } = recorder();
    glyphFonts(spec, ['Brand Sans'], () => INSTALLED).apply(ctx).fillText('東京', 0, 5);
    expect(drawn[0].font).toMatch(new RegExp(`^12px Inter, "Brand Sans", "${family}"`));
    expect(ctx.font).toBe('12px Inter');
  });

  it('stands the letters of another typeface on the same line', () => {
    const { ctx, drawn } = recorder();
    glyphFonts(bars([]), [], () => INSTALLED).apply(ctx).fillText('한국어', 0, 5);
    // The top of the chart's typeface is 12px above its baseline.
    expect(drawn[0]).toMatchObject({ baseline: 'alphabetic', y: 17 });
    expect(ctx.textBaseline).toBe('top');
  });

  it('says so when no font has the characters, and only then', () => {
    const families = GlobalFonts.families.map(({ family }) => family);
    const covered = families.some((family) => /CJK KR|Sans KR|Malgun|Nanum|Apple SD/.test(family));
    const { report } = renderChart(bars(['서울', '부산']) as never);
    const missing = report.diagnostics.filter(({ code }) => code === 'missing-glyphs');
    expect(missing).toHaveLength(covered ? 0 : 1);
    if (!covered) expect(missing[0]).toMatchObject({ details: { script: 'Korean', example: '서울' } });
    expect(renderChart(bars(['Seoul']) as never).report.diagnostics.some(({ code }) => code === 'missing-glyphs')).toBe(false);
  });
});
