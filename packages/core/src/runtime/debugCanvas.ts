/**
 * The debug view without a DOM: a plain-text dump of the type, the validation
 * totals and the spec, painted onto the canvas a headless caller supplied.
 */

import type { Surface } from '../render/surface';
import type { ChartSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Size } from '../types';
import { validateSpec } from '../spec/validate';
import { fontString } from '../render/text';
import { stripData } from './inspect';

export function drawDebugCanvas(surface: Surface, spec: ChartSpec, tokens: ThemeTokens, size: Size): void {
  const ctx = surface.marks.ctx;
  const pad = tokens.spacing.md;
  const lineH = tokens.font.size.small * 1.5;
  let y = pad + tokens.font.size.large;

  ctx.save();
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = tokens.color.text;
  ctx.font = fontString(tokens.font.size.large, tokens.font.family, tokens.font.weight.bold);
  ctx.fillText(`DEBUG · ${spec.type}`, pad, y);
  y += lineH * 1.5;

  const result = validateSpec(spec);
  const header = [
    `rows: ${spec.data?.length ?? 0}`,
    `errors: ${result.errors.length}`,
    `warnings: ${result.warnings.length}`,
  ].join('    ');
  ctx.fillStyle = result.valid ? tokens.color.textMuted : tokens.color.negative;
  ctx.font = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
  ctx.fillText(header, pad, y);
  y += lineH * 1.5;

  ctx.fillStyle = tokens.color.text;
  ctx.font = fontString(
    tokens.font.size.small,
    'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    tokens.font.weight.normal,
  );
  for (const line of JSON.stringify(stripData(spec), null, 2).split('\n')) {
    if (y > size.height - pad) {
      ctx.fillStyle = tokens.color.textMuted;
      ctx.fillText('…', pad, y);
      break;
    }
    ctx.fillText(line, pad, y);
    y += lineH;
  }
  ctx.restore();
}