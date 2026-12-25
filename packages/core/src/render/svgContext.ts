/**
 * A 2D canvas context that writes SVG.
 *
 * Renderers only ever talk to a `CanvasRenderingContext2D`, so giving them this
 * one turns any chart into vector output. It covers the drawing calls they use:
 * paths, rectangles, text, gradients, clips and affine transforms. Simple shapes
 * stay simple (`<rect>`, `<circle>`, `<text>`), so the result can be edited,
 * styled and searched like a hand-written file.
 */

import { parseColor } from '../color';
import { baselineShift, measureText } from './text';

type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];


const ANCHOR: Record<string, string> = { left: 'start', start: 'start', center: 'middle', right: 'end', end: 'end' };

interface GradientStop {
  offset: number;
  color: string;
}

/** A canvas gradient, written to `<defs>` the first time something is painted with it. */
class SvgGradient {
  readonly stops: GradientStop[] = [];

  constructor(readonly tag: 'linearGradient' | 'radialGradient', readonly geometry: string) {}

  addColorStop(offset: number, color: string): void {
    this.stops.push({ offset, color });
  }
}

type Paint = string | SvgGradient;

interface State {
  fillStyle: Paint;
  strokeStyle: Paint;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  lineDashOffset: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  dash: number[];
  matrix: Matrix;
  /** Id of the active clip path, if any. */
  clip: string | null;
}

/** Shapes with their own element; anything else is a `<path>`. */
type Shape =
  | { kind: 'rect'; x: number; y: number; width: number; height: number }
  | { kind: 'circle'; cx: number; cy: number; r: number };

const initialState = (): State => ({
  fillStyle: '#000000',
  strokeStyle: '#000000',
  globalAlpha: 1,
  lineWidth: 1,
  lineCap: 'butt',
  lineJoin: 'miter',
  miterLimit: 10,
  lineDashOffset: 0,
  font: '10px sans-serif',
  textAlign: 'start',
  textBaseline: 'alphabetic',
  dash: [],
  matrix: IDENTITY,
  clip: null,
});

/** A coordinate with no more digits than a screen can show. */
function n(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

export function escapeXml(text: string): string {
  // Control characters are not allowed in XML at all, even escaped.
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/[&<>"]/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;',
  );
}

/** Weight, style, size and family of a CSS `font` shorthand. */
function parseFont(font: string): { size: number; family: string; weight?: string; style?: string } {
  const m = /^(.*?)(\d*\.?\d+)px(?:\/\S+)?\s+(.+)$/.exec(font);
  const words = (m?.[1] ?? '').trim().split(/\s+/);
  return {
    size: m ? Number(m[2]) : 10,
    family: m?.[3] ?? 'sans-serif',
    weight: words.find((word) => /^(bold|[1-9]00)$/.test(word) && word !== '400'),
    style: words.find((word) => /^(italic|oblique)$/.test(word)),
  };
}

export class SvgContext {
  private state = initialState();
  private readonly stack: State[] = [];
  private readonly defs: string[] = [];
  private readonly ids = new Map<string, string>();
  private body: string[] = [];
  /** Clip of the `<g>` the last element went into. */
  private group: string | null = null;
  private path: string[] = [];
  private shapes: Shape[] = [];
  private start: [number, number] | null = null;
  private current: [number, number] | null = null;

  /** `prefix` keeps ids unique when several SVGs share a page. */
  constructor(readonly width: number, readonly height: number, private readonly prefix = 'gx') {}

  /* State ------------------------------------------------------------ */

  get fillStyle(): Paint { return this.state.fillStyle; }
  set fillStyle(value: Paint) { this.state.fillStyle = value; }
  get strokeStyle(): Paint { return this.state.strokeStyle; }
  set strokeStyle(value: Paint) { this.state.strokeStyle = value; }
  get globalAlpha(): number { return this.state.globalAlpha; }
  set globalAlpha(value: number) { if (value >= 0 && value <= 1) this.state.globalAlpha = value; }
  get lineWidth(): number { return this.state.lineWidth; }
  set lineWidth(value: number) { if (value > 0 && Number.isFinite(value)) this.state.lineWidth = value; }
  get lineCap(): string { return this.state.lineCap; }
  set lineCap(value: string) { this.state.lineCap = value; }
  get lineJoin(): string { return this.state.lineJoin; }
  set lineJoin(value: string) { this.state.lineJoin = value; }
  get miterLimit(): number { return this.state.miterLimit; }
  set miterLimit(value: number) { this.state.miterLimit = value; }
  get lineDashOffset(): number { return this.state.lineDashOffset; }
  set lineDashOffset(value: number) { this.state.lineDashOffset = value; }
  get font(): string { return this.state.font; }
  set font(value: string) { this.state.font = value; }
  get textAlign(): string { return this.state.textAlign; }
  set textAlign(value: string) { this.state.textAlign = value; }
  get textBaseline(): string { return this.state.textBaseline; }
  set textBaseline(value: string) { this.state.textBaseline = value; }

  save(): void { this.stack.push({ ...this.state }); }
  restore(): void { this.state = this.stack.pop() ?? this.state; }
  setLineDash(dash: number[]): void { this.state.dash = dash.length % 2 ? [...dash, ...dash] : [...dash]; }
  getLineDash(): number[] { return [...this.state.dash]; }

  /* Transforms ------------------------------------------------------- */

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    const [ma, mb, mc, md, me, mf] = this.state.matrix;
    this.state.matrix = [
      ma * a + mc * b, mb * a + md * b,
      ma * c + mc * d, mb * c + md * d,
      ma * e + mc * f + me, mb * e + md * f + mf,
    ];
  }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void { this.state.matrix = [a, b, c, d, e, f]; }
  resetTransform(): void { this.state.matrix = IDENTITY; }
  getTransform(): { a: number; b: number; c: number; d: number; e: number; f: number } {
    const [a, b, c, d, e, f] = this.state.matrix;
    return { a, b, c, d, e, f };
  }
  translate(x: number, y: number): void { this.transform(1, 0, 0, 1, x, y); }
  scale(x: number, y: number): void { this.transform(x, 0, 0, y, 0, 0); }
  rotate(angle: number): void {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    this.transform(cos, sin, -sin, cos, 0, 0);
  }

  private at(x: number, y: number): [number, number] {
    const [a, b, c, d, e, f] = this.state.matrix;
    return [a * x + c * y + e, b * x + d * y + f];
  }

  /** How much the transform enlarges lengths (its average over directions). */
  private get zoom(): number {
    const [a, b, c, d] = this.state.matrix;
    return Math.sqrt(Math.abs(a * d - b * c));
  }

  /* Paths ------------------------------------------------------------ */

  beginPath(): void {
    this.path = [];
    this.shapes = [];
    this.start = this.current = null;
  }

  private segment(command: string, ...points: Array<[number, number]>): void {
    this.path.push(command + points.map(([x, y]) => `${n(x)} ${n(y)}`).join(' '));
    this.current = points[points.length - 1];
  }

  moveTo(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.start = this.at(x, y);
    this.segment('M', this.start);
  }

  lineTo(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (!this.current) return this.moveTo(x, y);
    this.segment('L', this.at(x, y));
  }

  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
    if (![x1, y1, x2, y2, x, y].every(Number.isFinite)) return;
    if (!this.current) this.moveTo(x1, y1);
    this.segment('C', this.at(x1, y1), this.at(x2, y2), this.at(x, y));
  }

  quadraticCurveTo(x1: number, y1: number, x: number, y: number): void {
    if (![x1, y1, x, y].every(Number.isFinite)) return;
    if (!this.current) this.moveTo(x1, y1);
    this.segment('Q', this.at(x1, y1), this.at(x, y));
  }

  arc(cx: number, cy: number, r: number, from: number, to: number, counterclockwise = false): void {
    if (![cx, cy, r, from, to].every(Number.isFinite) || r < 0) return;
    const turn = Math.PI * 2;
    let sweep = counterclockwise ? from - to : to - from;
    sweep = sweep >= turn ? turn : ((sweep % turn) + turn) % turn;
    const full = sweep > turn - 1e-9;
    const alone = this.path.length === 0;
    const point = (angle: number): [number, number] => [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
    this.lineTo(...point(from));

    const [a, b, c, d] = this.state.matrix;
    // Under a rotation or uniform scale a circle stays one; otherwise trace it with curves.
    const round = Math.abs(a - d) < 1e-9 && Math.abs(b + c) < 1e-9;
    const direction = counterclockwise ? -1 : 1;
    if (round) {
      const radius = n(r * this.zoom);
      const parts = full ? 2 : 1;
      for (let i = 1; i <= parts; i++) {
        const [x, y] = this.at(...point(from + (direction * sweep * i) / parts));
        this.path.push(`A${radius} ${radius} 0 ${!full && sweep > Math.PI ? 1 : 0} ${counterclockwise ? 0 : 1} ${n(x)} ${n(y)}`);
        this.current = [x, y];
      }
    } else {
      const parts = Math.max(1, Math.ceil(sweep / (Math.PI / 2)));
      const step = (direction * sweep) / parts;
      const k = (4 / 3) * Math.tan(step / 4) * r;
      for (let i = 0; i < parts; i++) {
        const a0 = from + step * i;
        const a1 = a0 + step;
        const [x0, y0] = point(a0);
        const [x1, y1] = point(a1);
        this.bezierCurveTo(x0 - k * Math.sin(a0), y0 + k * Math.cos(a0), x1 + k * Math.sin(a1), y1 - k * Math.cos(a1), x1, y1);
      }
    }
    if (full && round && alone) {
      const [x, y] = this.at(cx, cy);
      this.shapes.push({ kind: 'circle', cx: x, cy: y, r: r * this.zoom });
    }
  }

  rect(x: number, y: number, width: number, height: number): void {
    if (![x, y, width, height].every(Number.isFinite)) return;
    const alone = this.path.length === 0;
    this.moveTo(x, y);
    this.lineTo(x + width, y);
    this.lineTo(x + width, y + height);
    this.lineTo(x, y + height);
    this.closePath();
    const [a, b, c, d] = this.state.matrix;
    if (alone && b === 0 && c === 0) {
      const [x0, y0] = this.at(Math.min(x, x + width), Math.min(y, y + height));
      this.shapes.push({ kind: 'rect', x: x0, y: y0, width: Math.abs(width * a), height: Math.abs(height * d) });
    }
  }

  closePath(): void {
    if (!this.current) return;
    this.path.push('Z');
    this.current = this.start;
  }

  /* Painting --------------------------------------------------------- */

  fill(rule?: string): void { this.paintPath(this.fillAttributes(), rule); }
  stroke(): void { this.paintPath(`fill="none"${this.strokeAttributes()}`); }

  clip(rule?: string): void {
    const shape = this.element(rule === 'evenodd' ? 'clip-rule="evenodd"' : '');
    const within = this.state.clip ? ` clip-path="url(#${this.state.clip})"` : '';
    this.state.clip = this.define(`c${within}${shape}`, (id) => `<clipPath id="${id}"${within}>${shape || '<path d=""/>'}</clipPath>`);
  }

  fillRect(x: number, y: number, width: number, height: number): void { this.withPath(() => { this.rect(x, y, width, height); this.fill(); }); }
  strokeRect(x: number, y: number, width: number, height: number): void { this.withPath(() => { this.rect(x, y, width, height); this.stroke(); }); }

  /** Clearing the whole drawing starts it over; partial clears have no SVG equivalent. */
  clearRect(x: number, y: number, width: number, height: number): void {
    const [x0, y0] = this.at(x, y);
    const [x1, y1] = this.at(x + width, y + height);
    if (this.state.clip || x0 > 0 || y0 > 0 || x1 < this.width || y1 < this.height) return;
    this.body = [];
    this.group = null;
  }

  /** Run a one-off shape without disturbing the path being built. */
  private withPath(draw: () => void): void {
    const kept = [this.path, this.shapes, this.start, this.current] as const;
    this.beginPath();
    draw();
    [this.path, this.shapes, this.start, this.current] = kept;
  }

  private element(attributes: string): string {
    if (this.path.length === 0) return '';
    const extra = attributes ? ` ${attributes}` : '';
    const shape = this.shapes.length === 1 ? this.shapes[0] : undefined;
    // The recorded shape only stands for the path if nothing was added after it.
    if (shape?.kind === 'rect' && this.path.length === 5) {
      return `<rect x="${n(shape.x)}" y="${n(shape.y)}" width="${n(shape.width)}" height="${n(shape.height)}"${extra}/>`;
    }
    if (shape?.kind === 'circle' && this.path.length === 3) {
      return `<circle cx="${n(shape.cx)}" cy="${n(shape.cy)}" r="${n(shape.r)}"${extra}/>`;
    }
    return `<path d="${this.path.join('')}"${extra}/>`;
  }

  private paintPath(attributes: string, rule?: string): void {
    if (this.state.globalAlpha === 0) return;
    const element = this.element(attributes + (rule === 'evenodd' ? ' fill-rule="evenodd"' : ''));
    if (element) this.emit(element);
  }

  private emit(element: string): void {
    const { clip } = this.state;
    if (clip !== this.group) {
      if (this.group) this.body.push('</g>');
      if (clip) this.body.push(`<g clip-path="url(#${clip})">`);
      this.group = clip;
    }
    this.body.push(element);
  }

  private fillAttributes(): string { return this.paintAttributes('fill', this.state.fillStyle); }

  private strokeAttributes(): string {
    const { strokeStyle, lineWidth, lineCap, lineJoin, dash, lineDashOffset } = this.state;
    const { zoom } = this;
    return [
      ` ${this.paintAttributes('stroke', strokeStyle)}`,
      lineWidth * zoom === 1 ? '' : ` stroke-width="${n(lineWidth * zoom)}"`,
      lineCap === 'butt' ? '' : ` stroke-linecap="${lineCap}"`,
      lineJoin === 'miter' ? '' : ` stroke-linejoin="${lineJoin}"`,
      dash.length ? ` stroke-dasharray="${dash.map((length) => n(length * zoom)).join(' ')}"` : '',
      dash.length && lineDashOffset ? ` stroke-dashoffset="${n(lineDashOffset * zoom)}"` : '',
    ].join('');
  }

  /** A paint and its opacity. Colors become hex, since `rgba()` attributes only work in browsers. */
  private paintAttributes(kind: 'fill' | 'stroke', paint: Paint): string {
    const { globalAlpha } = this.state;
    if (paint instanceof SvgGradient) {
      return `${kind}="url(#${this.gradientId(paint)})"${globalAlpha < 1 ? ` ${kind}-opacity="${n(globalAlpha)}"` : ''}`;
    }
    const { color, alpha } = solid(String(paint));
    const opacity = alpha * globalAlpha;
    return `${kind}="${color}"${opacity < 1 ? ` ${kind}-opacity="${Math.round(opacity * 1000) / 1000}"` : ''}`;
  }

  private gradientId({ tag, geometry, stops }: SvgGradient): string {
    const { matrix } = this.state;
    const transform = matrix.every((value, i) => value === IDENTITY[i]) ? '' : ` gradientTransform="matrix(${matrix.map(n).join(' ')})"`;
    const inner = stops
      .map(({ offset, color }) => {
        const paint = solid(color);
        return `<stop offset="${n(offset)}" stop-color="${paint.color}"${paint.alpha < 1 ? ` stop-opacity="${Math.round(paint.alpha * 1000) / 1000}"` : ''}/>`;
      })
      .join('');
    return this.define(`g${tag}${geometry}${transform}${inner}`, (id) => `<${tag} id="${id}" gradientUnits="userSpaceOnUse" ${geometry}${transform}>${inner}</${tag}>`);
  }

  /** Add a definition once; identical ones share it. */
  private define(key: string, write: (id: string) => string): string {
    let id = this.ids.get(key);
    if (!id) {
      id = `${this.prefix}-${this.ids.size + 1}`;
      this.ids.set(key, id);
      this.defs.push(write(id));
    }
    return id;
  }

  createLinearGradient(x0: number, y0: number, x1: number, y1: number): SvgGradient {
    return new SvgGradient('linearGradient', `x1="${n(x0)}" y1="${n(y0)}" x2="${n(x1)}" y2="${n(y1)}"`);
  }

  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): SvgGradient {
    const focus = x0 !== x1 || y0 !== y1 || r0 > 0 ? ` fx="${n(x0)}" fy="${n(y0)}" fr="${n(r0)}"` : '';
    return new SvgGradient('radialGradient', `cx="${n(x1)}" cy="${n(y1)}" r="${n(r1)}"${focus}`);
  }

  /* Text ------------------------------------------------------------- */

  measureText(text: string): { width: number } { return measureText(text, this.state.font); }
  fillText(text: string, x: number, y: number): void { this.text(text, x, y, this.fillAttributes()); }
  strokeText(text: string, x: number, y: number): void { this.text(text, x, y, `fill="none"${this.strokeAttributes()}`); }

  private text(text: string, x: number, y: number, paint: string): void {
    if (!text || this.state.globalAlpha === 0 || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const { size, family, weight, style } = parseFont(this.state.font);
    const anchor = ANCHOR[this.state.textAlign] ?? 'start';
    const baseline = y + baselineShift(this.state.font, size, this.state.textBaseline);
    const { matrix } = this.state;
    const [a, b, c, d] = matrix;
    const moved = a === 1 && b === 0 && c === 0 && d === 1;
    const [px, py] = moved ? this.at(x, baseline) : [x, baseline];
    this.emit(
      `<text x="${n(px)}" y="${n(py)}"${moved ? '' : ` transform="matrix(${[a, b, c, d].map((value) => Math.round(value * 1e5) / 1e5).join(' ')} ${n(matrix[4])} ${n(matrix[5])})"`}` +
        ` font-family="${escapeXml(family)}" font-size="${n(size)}"${weight ? ` font-weight="${weight}"` : ''}${style ? ` font-style="${style}"` : ''}` +
        `${anchor === 'start' ? '' : ` text-anchor="${anchor}"`} ${paint}>${escapeXml(text)}</text>`,
    );
  }

  /* Output ----------------------------------------------------------- */

  /**
   * The drawing as a standalone document. `title` and `description` name it for assistive
   * technology; without a title, `label` does, which browsers don't show as a tooltip.
   */
  toSVG(title?: string, description?: string, label?: string): string {
    const { width, height } = this;
    const name = title ? `<title>${escapeXml(title)}</title>` : '';
    const attribute = title || !label ? '' : ` aria-label="${escapeXml(label)}"`;
    const detail = description ? `<desc>${escapeXml(description)}</desc>` : '';
    const defs = this.defs.length ? `<defs>${this.defs.join('')}</defs>` : '';
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}" height="${n(height)}" viewBox="0 0 ${n(width)} ${n(height)}" role="img"${attribute}>` +
      `${name}${detail}${defs}${this.body.join('')}${this.group ? '</g>' : ''}</svg>`
    );
  }
}

const SOLID = new Map<string, { color: string; alpha: number }>();

function solid(css: string): { color: string; alpha: number } {
  let known = SOLID.get(css);
  if (!known) {
    const rgba = parseColor(css);
    const hex = (value: number): string => Math.round(value).toString(16).padStart(2, '0');
    known = rgba ? { color: `#${hex(rgba.r)}${hex(rgba.g)}${hex(rgba.b)}`, alpha: rgba.a } : { color: escapeXml(css), alpha: 1 };
    if (SOLID.size > 512) SOLID.clear();
    SOLID.set(css, known);
  }
  return known;
}
