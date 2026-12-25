/**
 * Fonts for characters the chart's own typeface lacks: Chinese, Japanese, Korean, Indic
 * and other scripts, and emoji. A browser finds one by itself. This canvas only tries
 * the families it is given, so text with such characters gets the installed ones appended.
 */

import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas';
import type { AnySpec, RenderDiagnostic } from 'graphein';

type Region = 'ja' | 'zh' | 'zh-Hant' | 'ko';

/** Usual typefaces for scripts whose characters look different from one region to the next. */
const REGIONAL: Record<Region, readonly string[]> = {
  ja: ['Noto Sans CJK JP', 'Noto Sans JP', 'Hiragino Sans', 'Yu Gothic', 'Meiryo', 'IPAexGothic', 'TakaoPGothic', 'MS Gothic'],
  zh: ['Noto Sans CJK SC', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', 'Source Han Sans SC', 'WenQuanYi Micro Hei', 'WenQuanYi Zen Hei', 'SimSun'],
  'zh-Hant': ['Noto Sans CJK TC', 'Noto Sans TC', 'PingFang TC', 'Microsoft JhengHei'],
  ko: ['Noto Sans CJK KR', 'Noto Sans KR', 'Apple SD Gothic Neo', 'Malgun Gothic', 'NanumGothic'],
};

const OTHERS = [
  'Noto Sans Arabic', 'Geeza Pro', 'Noto Sans Hebrew', 'Arial Hebrew', 'Noto Sans Devanagari', 'Noto Sans Bengali', 'Noto Sans Tamil',
  'Kohinoor Devanagari', 'Nirmala UI', 'Noto Sans Thai', 'Thonburi', 'Leelawadee UI', 'Segoe UI', 'Arial Unicode MS', 'DejaVu Sans',
  'Droid Sans Fallback', 'Noto Color Emoji', 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Sans Symbols 2', 'Segoe UI Symbol',
];

const SCRIPTS: ReadonlyArray<readonly [name: string, characters: RegExp]> = [
  ['Japanese', /[\u3040-\u30ff\uff66-\uff9f]/u],
  ['Korean', /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/u],
  ['Chinese or Japanese', /[\u2e80-\u2fdf\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2ffff}]/u],
  ['Hebrew', /[\u05d0-\u05ea]/u],
  ['Arabic', /[\u0620-\u06ff\u0750-\u077f]/u],
  ['Indic', /[\u0904-\u0dff]/u],
  ['Southeast Asian', /[\u0e01-\u0eff\u1000-\u109f\u1780-\u17ff]/u],
  ['emoji', /[\u{1f000}-\u{1faff}\u2600-\u27bf]/u],
];

/** Text beyond Latin, Greek and Cyrillic, which any typeface may lack. */
const UNUSUAL = /[\u0590-\u1dff\u2600-\u27bf\u2e80-\ud7ff\uf900-\ufdff\ufe30-\uffef]|[\ud800-\udbff]/;

export interface GlyphFonts {
  /** Make a context draw and measure with these fonts where its own runs out. */
  apply(ctx: SKRSContext2D): SKRSContext2D;
  /** What no installed font could draw. */
  findings(): RenderDiagnostic[];
}

/**
 * Fallback fonts for one picture of `spec`: the ones `registered` for it, then the usual
 * ones that are `installed`, starting with those of its language.
 */
export function glyphFonts(
  spec: AnySpec,
  registered: readonly string[] = [],
  installed: () => readonly string[] = () => GlobalFonts.families.map(({ family }) => family),
): GlyphFonts {
  let fallback: string | undefined;
  const missing = new Map<string, string>();
  const checked = new Set<string>();

  const families = (): string => {
    const available = new Set(installed());
    const region = regionOf(spec);
    const usual = [...REGIONAL[region], ...Object.values(REGIONAL).flat(), ...OTHERS].filter((family) => available.has(family));
    return [...new Set([...registered, ...usual])].map((family) => `, "${family}"`).join('');
  };

  const extended = (font: string, text: string): string => {
    const full = font + (fallback ??= families());
    const typefaces = full.slice(full.indexOf('px') + 2);
    for (const [script, characters] of SCRIPTS) {
      const character = characters.exec(text)?.[0];
      if (!character || checked.has(script + typefaces)) continue;
      checked.add(script + typefaces);
      if (isMissing(`20px${typefaces}`, character) && !missing.has(script)) missing.set(script, text);
    }
    return full;
  };

  return {
    apply(ctx) {
      const measure = ctx.measureText.bind(ctx);
      const ascent = (baseline: CanvasTextBaseline): number => {
        ctx.textBaseline = baseline;
        return measure('x').actualBoundingBoxAscent;
      };
      const replace = <Rest extends unknown[], Result>(method: 'fillText' | 'strokeText' | 'measureText', call: (text: string, ...rest: Rest) => Result): void => {
        const native = ctx[method].bind(ctx) as unknown as (text: string, ...rest: Rest) => Result;
        Object.defineProperty(ctx, method, {
          configurable: true,
          value: (text: string, ...rest: Rest) => (UNUSUAL.test(text) ? call(text, ...rest) : native(text, ...rest)),
        });
      };
      for (const method of ['fillText', 'strokeText'] as const) {
        const native = ctx[method].bind(ctx);
        replace(method, (text, x: number, y: number, maxWidth?: number) => {
          const { font, textBaseline } = ctx;
          // Another typeface has another top and middle. Its letters still stand on the line the chart's own would.
          const line = y + (textBaseline === 'alphabetic' ? 0 : ascent('alphabetic') - ascent(textBaseline));
          ctx.font = extended(font, text);
          ctx.textBaseline = 'alphabetic';
          native(text, x, line, maxWidth);
          ctx.font = font;
          ctx.textBaseline = textBaseline;
        });
      }
      replace('measureText', (text) => {
        const { font } = ctx;
        ctx.font = extended(font, text);
        const metrics = measure(text);
        ctx.font = font;
        return metrics;
      });
      return ctx;
    },
    findings: () =>
      [...missing].map(([script, example]) => ({
        code: 'missing-glyphs', severity: 'warning' as const,
        message: `No installed font has the ${script} characters in "${example}", so they are drawn as empty boxes.`,
        details: { script, example },
        hint: 'Install a font that covers them, such as Noto Sans CJK, or pass one with the "fonts" option.',
      })),
  };
}

/** The region whose character shapes a chart should use: its locale's, or the one its text suggests. */
function regionOf(spec: AnySpec): Region {
  const tag = typeof spec.locale === 'object' ? spec.locale.tag : spec.locale;
  if (tag) {
    if (/^zh(?:-Hant|-(?:TW|HK|MO))\b/i.test(tag)) return 'zh-Hant';
    const language = tag.slice(0, 2).toLowerCase();
    if (language === 'ja' || language === 'zh' || language === 'ko') return language;
  }
  // Kana is only ever Japanese. The first rows say as much about it as all of them.
  const text = JSON.stringify(spec, (_key, value: unknown) => (Array.isArray(value) ? value.slice(0, 50) : value));
  return SCRIPTS[0][1].test(text) ? 'ja' : SCRIPTS[1][1].test(text) ? 'ko' : 'zh';
}

/** Whether a font list draws `character` the way it draws one that no font has. */
function isMissing(font: string, character: string): boolean {
  const draw = (text: string): Buffer => {
    const canvas = createCanvas(32, 32);
    const ctx = canvas.getContext('2d');
    ctx.font = font;
    ctx.fillText(text, 2, 24);
    return Buffer.from(ctx.getImageData(0, 0, 32, 32).data);
  };
  return draw(character).equals(draw('\u{10ffff}'));
}
