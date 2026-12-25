import type { Surface } from '../render/surface';
import type { DataRepresentation } from '../render/evidence';
import type { ThemeTokens } from '../theme';
import { word, type BuiltInWord } from '../format';
import type { Rect } from '../types';
import { addOverlayText, CHROME_PAD } from './chrome';

export function drawNoData(
  surface: Surface,
  tokens: ThemeTokens,
  content: Rect,
  text: BuiltInWord = 'No data',
  representation: DataRepresentation = 'rows',
): void {
  surface.evidence?.data(0, representation);
  addOverlayText(surface, tokens, {
    left: content.x,
    top: content.y + Math.max(CHROME_PAD.top, content.height / 2 - tokens.font.size.small / 2),
    width: content.width,
    text: word(text),
    color: tokens.color.textMuted,
    size: tokens.font.size.small,
    align: 'center',
  });
}
