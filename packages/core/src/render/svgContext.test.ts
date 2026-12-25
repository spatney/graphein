import { describe, expect, it } from 'vitest';
import { SvgContext } from './svgContext';

const body = (draw: (ctx: SvgContext) => void): string => {
  const ctx = new SvgContext(100, 50);
  draw(ctx);
  return ctx.toSVG().replace(/^<svg[^>]*>|<\/svg>$/g, '');
};

describe('SvgContext', () => {
  it('writes simple shapes as their own elements', () => {
    expect(body((c) => { c.fillStyle = 'rgba(255, 0, 0, 0.5)'; c.fillRect(10, 5, -4, 20); })).toBe(
      '<rect x="6" y="5" width="4" height="20" fill="#ff0000" fill-opacity="0.5"/>',
    );
    expect(body((c) => { c.beginPath(); c.arc(20, 10, 4, 0, Math.PI * 2); c.fill(); c.stroke(); })).toBe(
      '<circle cx="20" cy="10" r="4" fill="#000000"/><circle cx="20" cy="10" r="4" fill="none" stroke="#000000"/>',
    );
  });

  it('falls back to a path once a shape has company', () => {
    const out = body((c) => { c.beginPath(); c.rect(0, 0, 10, 10); c.lineTo(20, 20); c.fill(); });
    expect(out).toBe('<path d="M0 0L10 0L10 10L0 10ZL20 20" fill="#000000"/>');
  });

  it('draws arcs in either direction and joins them to the path', () => {
    const half = body((c) => { c.beginPath(); c.moveTo(0, 0); c.arc(10, 10, 5, 0, Math.PI); c.closePath(); c.fill(); });
    expect(half).toContain('d="M0 0L15 10A5 5 0 0 1 5 10Z"');
    const back = body((c) => { c.beginPath(); c.arc(10, 10, 5, 0, -Math.PI * 1.5, true); c.stroke(); });
    expect(back).toContain('d="M15 10A5 5 0 1 0 10 15"');
  });

  it('applies transforms to coordinates, sizes and strokes', () => {
    const out = body((c) => {
      c.save();
      c.translate(10, 10);
      c.scale(2, 2);
      c.lineWidth = 1.5;
      c.setLineDash([3]);
      c.strokeRect(1, 1, 4, 3);
      c.restore();
      c.strokeRect(0, 0, 1, 1);
    });
    expect(out).toBe(
      '<rect x="12" y="12" width="8" height="6" fill="none" stroke="#000000" stroke-width="3" stroke-dasharray="6 6"/>' +
      '<rect x="0" y="0" width="1" height="1" fill="none" stroke="#000000"/>',
    );
    // A stretched circle is no longer one.
    expect(body((c) => { c.scale(2, 1); c.beginPath(); c.arc(5, 5, 3, 0, Math.PI * 2); c.fill(); })).toMatch(/^<path d="M16 5C/);
  });

  it('groups what shares a clip and nests narrower clips', () => {
    const out = body((c) => {
      c.save();
      c.beginPath(); c.rect(0, 0, 50, 50); c.clip();
      c.fillRect(1, 1, 1, 1);
      c.fillRect(2, 2, 1, 1);
      c.beginPath(); c.rect(10, 10, 5, 5); c.clip();
      c.fillRect(3, 3, 1, 1);
      c.restore();
      c.fillRect(4, 4, 1, 1);
    });
    expect(out).toContain('<clipPath id="gx-2" clip-path="url(#gx-1)">');
    expect(out.match(/<g /g)).toHaveLength(2);
    expect(out).toMatch(/<g clip-path="url\(#gx-1\)"><rect x="1"[^>]*><rect x="2"[^>]*><\/g><g clip-path="url\(#gx-2\)"><rect x="3"[^>]*><\/g><rect x="4"/);
  });

  it('defines each gradient once', () => {
    const out = body((c) => {
      for (let i = 0; i < 3; i++) {
        const gradient = c.createLinearGradient(0, 0, 0, 10);
        gradient.addColorStop(0, '#ff0000');
        gradient.addColorStop(1, 'rgba(0, 0, 255, 0)');
        c.fillStyle = gradient;
        c.fillRect(i, 0, 1, 1);
      }
    });
    expect(out.match(/<linearGradient/g)).toHaveLength(1);
    expect(out.match(/fill="url\(#gx-1\)"/g)).toHaveLength(3);
    expect(out).toContain('<stop offset="1" stop-color="#0000ff" stop-opacity="0"/>');
  });

  it('keeps text as text, escaped and aligned', () => {
    const out = body((c) => {
      c.font = '600 12px "Inter", sans-serif';
      c.textAlign = 'right';
      c.fillText('A & B <c>\u0007', 30, 20);
    });
    expect(out).toBe(
      '<text x="30" y="20" font-family="&quot;Inter&quot;, sans-serif" font-size="12" font-weight="600" text-anchor="end" fill="#000000">A &amp; B &lt;c&gt;</text>',
    );
    const turned = body((c) => { c.translate(5, 6); c.rotate(-Math.PI / 2); c.fillText('y', 0, 0); });
    expect(turned).toContain('transform="matrix(0 -1 1 0 5 6)"');
  });

  it('starts over when the whole drawing is cleared, and skips invisible paint', () => {
    expect(body((c) => { c.fillRect(0, 0, 5, 5); c.clearRect(0, 0, 100, 50); })).toBe('');
    expect(body((c) => { c.globalAlpha = 0; c.fillRect(0, 0, 5, 5); c.fillText('x', 1, 1); })).toBe('');
    expect(body((c) => { c.beginPath(); c.moveTo(NaN, 0); c.lineTo(Infinity, 1); c.stroke(); })).toBe('');
  });
});
