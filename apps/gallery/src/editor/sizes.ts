/** The sizes to try a chart at: `fit`, one of the names below, or a width and height such as `620x340`. */
export type StageSize = string;

export const DEFAULT_SIZE: StageSize = 'fit';

export const SIZES: { id: StageSize; label: string; width?: number; height?: number }[] = [
  { id: 'fit', label: 'Fill' },
  { id: 'card', label: 'Card 380 × 260', width: 380, height: 260 },
  { id: 'phone', label: 'Phone 360 × 420', width: 360, height: 420 },
  { id: 'tile', label: 'Tile 240 × 160', width: 240, height: 160 },
  { id: 'wide', label: 'Banner 980 × 300', width: 980, height: 300 },
];

const MIN_SIDE = 120;
const MAX_SIDE = 2000;

const limit = (side: number) => Math.round(Math.min(MAX_SIDE, Math.max(MIN_SIDE, side)));

export const customSize = (width: number, height: number): StageSize => `${limit(width)}x${limit(height)}`;

export function readSize(text: string | null): StageSize {
  if (SIZES.some(({ id }) => id === text)) return text!;
  const [, width, height] = /^(\d+)x(\d+)$/.exec(text ?? '') ?? [];
  return width ? customSize(Number(width), Number(height)) : DEFAULT_SIZE;
}

/** In CSS pixels, or `null` for a chart that fills its space. */
export function dimensionsOf(size: StageSize): { width: number; height: number } | null {
  const named = SIZES.find(({ id }) => id === size);
  if (named) return named.width ? { width: named.width, height: named.height! } : null;
  const [width, height] = size.split('x').map(Number);
  return { width, height };
}
