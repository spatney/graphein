import { fitLabel } from '../render/labelLedger';
import { overlayTextToCanvasCmd } from '../render/overlayText';
import type { Surface } from '../render/surface';
import { fontString } from '../render/text';
import type { ThemeTokens } from '../theme';
import { addOverlayText } from './chrome';

/** Overlay text with a soft outline in the color behind it, so it reads over lines and marks that run beneath it. */
export function addHaloText(surface: Surface, tokens: ThemeTokens, text: Parameters<typeof addOverlayText>[2], halo: string): void {
  if (surface.headless) {
    // Headless text is painted straight onto the marks canvas: lay the halo down first.
    const font = fontString(text.size, tokens.font.family, text.weight ?? tokens.font.weight.normal);
    const fitted = fitLabel(text.text, text.maxWidth ?? text.width, font).text;
    const cmd = overlayTextToCanvasCmd({ ...text, text: fitted }, font);
    const { ctx } = surface.marks;
    ctx.save();
    ctx.globalAlpha = text.opacity ?? 1;
    ctx.font = font;
    ctx.textAlign = cmd.align ?? 'left';
    ctx.textBaseline = cmd.baseline ?? 'top';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = halo;
    ctx.strokeText(fitted, cmd.x, cmd.y);
    ctx.restore();
  }
  const el = addOverlayText(surface, tokens, text);
  if (el) el.style.textShadow = [1, 1.5, 3].map((blur) => `0 0 ${blur}px ${halo}`).join(', ');
}
