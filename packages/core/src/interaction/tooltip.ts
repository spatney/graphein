/**
 * The hover tooltip — a flat, themed HTML card the controller positions next to
 * the cursor. It lives as a direct child of the Surface root (a sibling of the
 * overlay layer) so the per-frame `surface.clear()` never wipes it; the
 * controller owns its full lifecycle.
 */

import type { ThemeTokens } from '../theme';
import { createDiv, setStyle } from '../render/dom';
import { interactionMotionDisabled } from '../animation/env';
import type { TooltipContent } from './types';

const OFFSET = 14;
const EDGE_PAD = 8;
/** Decelerating glide: quick to respond, soft to settle. */
const GLIDE = 'cubic-bezier(0.22, 1, 0.36, 1)';
/** How long a hidden card lingers (fading) before it is parked off-surface. */
const PARK_DELAY = 220;
const PARKED = 'translate(-9999px, -9999px)';

export class Tooltip {
  private readonly el: HTMLDivElement;
  private tokens: ThemeTokens;
  private visible = false;
  private parkTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly root: HTMLElement,
    tokens: ThemeTokens,
  ) {
    this.tokens = tokens;
    this.el = createDiv('graphein-tooltip');
    this.applyShell();
    this.root.appendChild(this.el);
  }

  setTokens(tokens: ThemeTokens): void {
    this.tokens = tokens;
    this.applyShell();
  }

  private applyShell(): void {
    const t = this.tokens;
    setStyle(this.el, {
      position: 'absolute',
      top: '0',
      left: '0',
      pointerEvents: 'none',
      boxSizing: 'border-box',
      maxWidth: '280px',
      padding: `${t.spacing.sm}px ${t.spacing.md}px`,
      background: t.color.surface,
      color: t.color.text,
      border: `1px solid ${t.color.border}`,
      borderRadius: `${t.radius.lg}px`,
      boxShadow: t.dark
        ? '0 1px 2px rgba(0,0,0,0.35), 0 12px 32px rgba(0,0,0,0.5)'
        : '0 1px 2px rgba(15,23,42,0.06), 0 10px 28px rgba(15,23,42,0.14)',
      font: `${t.font.size.small}px/1.45 ${t.font.family}`,
      fontWeight: String(t.font.weight.normal),
      opacity: this.visible ? '1' : '0',
      transform: this.visible ? this.el.style.transform : PARKED,
      transformOrigin: 'top left',
      transition: this.motion(),
      zIndex: '20',
      whiteSpace: 'nowrap',
    });
  }

  /**
   * The card glides between anchors (decelerating) and fades/scales in and out.
   * Reduced motion keeps only a short fade.
   */
  private motion(): string {
    return interactionMotionDisabled()
      ? 'opacity 120ms ease'
      : `opacity 140ms ease, transform 200ms ${GLIDE}, scale 200ms ${GLIDE}`;
  }

  /** Replace the card contents from structured data. */
  setContent(content: TooltipContent): void {
    const t = this.tokens;
    this.el.replaceChildren();

    if (content.title) {
      const head = createDiv('graphein-tooltip-title', {
        fontWeight: String(t.font.weight.bold),
        fontSize: `${t.font.size.base}px`,
        color: t.color.text,
        marginBottom: content.rows.length ? `${t.spacing.xs}px` : '0',
      });
      head.textContent = content.title;
      this.el.appendChild(head);
    }

    for (const row of content.rows) {
      const line = createDiv('graphein-tooltip-row', {
        display: 'flex',
        alignItems: 'center',
        gap: `${t.spacing.sm}px`,
        padding: '1px 0',
        color: row.muted ? t.color.textMuted : t.color.text,
        fontWeight: String(row.strong ? t.font.weight.bold : t.font.weight.normal),
      });

      if (row.swatch) {
        const chip = createDiv('graphein-tooltip-swatch', {
          flex: '0 0 auto',
          width: '8px',
          height: '8px',
          borderRadius: '2.5px',
          background: row.swatch,
          boxShadow: `0 0 0 1px ${t.dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.08)'}`,
        });
        line.appendChild(chip);
      }

      const label = createDiv('graphein-tooltip-label', {
        flex: '1 1 auto',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        paddingRight: `${t.spacing.md}px`,
      });
      label.textContent = row.label;
      line.appendChild(label);

      const value = createDiv('graphein-tooltip-value', {
        flex: '0 0 auto',
        marginLeft: 'auto',
        fontVariantNumeric: 'tabular-nums',
        fontWeight: String(row.strong ? t.font.weight.bold : t.font.weight.medium),
      });
      value.textContent = row.value;
      line.appendChild(value);

      this.el.appendChild(line);
    }
  }

  /**
   * Position the card near (anchorX, anchorY) in CSS px, flipping away from the
   * surface edges so it never clips. `surfaceW/H` bound the placement.
   */
  place(anchorX: number, anchorY: number, surfaceW: number, surfaceH: number): void {
    const rect = this.el.getBoundingClientRect();
    const w = rect.width || this.el.offsetWidth;
    const h = rect.height || this.el.offsetHeight;

    let left = anchorX + OFFSET;
    if (left + w > surfaceW - EDGE_PAD) left = anchorX - OFFSET - w;
    left = Math.max(EDGE_PAD, Math.min(left, surfaceW - w - EDGE_PAD));

    let top = anchorY + OFFSET;
    if (top + h > surfaceH - EDGE_PAD) top = anchorY - OFFSET - h;
    top = Math.max(EDGE_PAD, Math.min(top, surfaceH - h - EDGE_PAD));

    const transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    if (this.parkTimer !== undefined) {
      clearTimeout(this.parkTimer);
      this.parkTimer = undefined;
    }
    if (this.visible) {
      setStyle(this.el, { transform });
      return;
    }
    this.visible = true;
    // Appear in place (no glide from wherever the card was parked), then
    // re-enable motion so later moves glide and the card eases in.
    setStyle(this.el, { transition: 'none', transform, scale: '0.97' });
    void this.el.offsetWidth;
    setStyle(this.el, { transition: this.motion(), opacity: '1', scale: '1' });
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    setStyle(this.el, { opacity: '0', scale: '0.97' });
    // Fade out in place, then park the card off-surface once it's invisible.
    this.parkTimer = setTimeout(() => {
      this.parkTimer = undefined;
      if (!this.visible) this.el.style.transform = PARKED;
    }, PARK_DELAY);
  }

  destroy(): void {
    if (this.parkTimer !== undefined) clearTimeout(this.parkTimer);
    this.el.remove();
  }
}
