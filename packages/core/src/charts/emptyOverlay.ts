import type { Surface } from '../render/surface';
import type { ThemeTokens } from '../theme';
import type { Rect } from '../types';
import { addOverlayText, CHROME_PAD } from './chrome';

export function addCenteredEmptyMessage(
  surface: Surface,
  tokens: ThemeTokens,
  content: Rect,
  text: string,
): void {
  addOverlayText(surface, tokens, {
    left: content.x,
    top: content.y + Math.max(CHROME_PAD.top, content.height / 2 - tokens.font.size.small / 2),
    width: content.width,
    text,
    color: tokens.color.textMuted,
    size: tokens.font.size.small,
    align: 'center',
  });
}
