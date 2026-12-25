import type { Size } from '../../types';
import { contrastRatio } from '../../color';
import { labelsOverlap, type LabelRecord, type SuppressedLabel } from '../../render/labelLedger';
import { finiteRect, type RenderEvidence } from '../../render/evidence';
import { MARK_CONTRAST_MIN, SEVERE_TRUNCATION, TEXT_CONTRAST_MIN } from './constants';
import type { RenderDiagnostic } from './types';
import { rgba, round } from './utils';

export function checkSuppressedLabels(labels: SuppressedLabel[], add: (d: RenderDiagnostic) => void): void {
  for (const l of labels) {
    const counted = l.reason === 'static-viewport' && !l.required;
    add({
      code: 'labels-suppressed',
      severity: l.required ? 'warning' : 'info',
      message: counted ? `The picture has room for only part of the content and says so in its last line; ${l.count} more labels would follow.` : `${l.count} ${l.required ? 'identifying' : 'optional'} ${l.role} label${l.count === 1 ? '' : 's'} not drawn (${l.reason})${l.example != null ? `, e.g. "${String(l.example).slice(0, 120)}"` : ''}.`,
      path: l.path,
      axis: l.axis,
      details: { count: l.count, role: l.role, reason: l.reason, required: l.required },
      hint: counted ? 'Make the picture taller to show more, or sort and limit the rows to the ones that matter.'
        : 'Provide more room or choose an explicit presentation alternative; hidden identifying text is not evidence of readability.',
    });
  }
}

function compositedContrast(color: string | undefined, background: string | undefined, opacity = 1): number | null {
  const fg = rgba(color);
  const bg = rgba(background);
  if (!fg || !bg || !Number.isFinite(opacity) || bg.a < 1) return null;
  const a = Math.max(0, Math.min(1, fg.a * opacity));
  return contrastRatio({ r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a), a: 1 }, bg);
}

export function checkRecordedContrast(evidence: RenderEvidence, labels: LabelRecord[], add: (d: RenderDiagnostic) => void): number {
  const boundedPale: Array<{ color: string; ratio: number; boundaryRatio: number; count: number }> = [];
  const lowMarks = evidence.colors.samples.flatMap((paint) => {
    if (paint.intentionalDim) return [];
    const ratio = compositedContrast(paint.color, paint.background, paint.opacity);
    const boundary = paint.boundary;
    const boundaryRatio = boundary && Number.isFinite(boundary.width) && boundary.width > 0
      ? compositedContrast(boundary.color, paint.background, boundary.opacity * Math.min(1, boundary.width))
      : null;
    if (ratio != null && ratio < MARK_CONTRAST_MIN && boundaryRatio != null && boundaryRatio >= MARK_CONTRAST_MIN) {
      boundedPale.push({ color: paint.color, ratio: round(ratio), boundaryRatio: round(boundaryRatio), count: paint.count });
      return [];
    }
    return ratio != null && ratio < MARK_CONTRAST_MIN ? [{ ...paint, ratio: round(ratio) }] : [];
  });
  if (boundedPale.length) add({
    code: 'low-contrast-fill', severity: 'info',
    message: 'Some pale fills rely on a recorded contrasting perimeter for mark identification; interior contrast is intentionally not claimed.',
    details: { count: boundedPale.reduce((n, p) => n + p.count, 0), paintStyles: boundedPale.length,
      min: MARK_CONTRAST_MIN, samples: boundedPale.slice(0, 5) },
  });
  if (lowMarks.length) add({
    code: 'low-contrast-mark', severity: 'warning',
    message: `${lowMarks.length} recorded mark paint${lowMarks.length === 1 ? ' has' : 's have'} less than ${MARK_CONTRAST_MIN}:1 contrast against their known backgrounds.`,
    details: { count: lowMarks.reduce((count, paint) => count + paint.count, 0), paintStyles: lowMarks.length,
      min: MARK_CONTRAST_MIN, samples: lowMarks.slice(0, 5), coverage: evidence.coverage.colors },
    hint: 'Inspect actual fill opacity and background; choose any palette change explicitly.',
    action: { kind: 'presentation', safety: 'requires-review', paths: ['/palette', '/background'] },
  });
  let checked = 0;
  let low = 0;
  let worst: { color?: string; background?: string; ratio: number; role: string } | undefined;
  for (const label of labels) {
    const ratio = compositedContrast(label.color, label.background, label.opacity);
    if (ratio == null) continue;
    checked++;
    if (ratio < TEXT_CONTRAST_MIN) {
      low++;
      if (!worst || ratio < worst.ratio) worst = { color: label.color, background: label.background, ratio: round(ratio), role: label.role };
    }
  }
  if (low) add({
    code: 'low-contrast-text', severity: 'warning',
    message: `${low} recorded label${low === 1 ? ' has' : 's have'} less than ${TEXT_CONTRAST_MIN}:1 contrast against their known backgrounds.`,
    details: { count: low, checked, total: labels.length, min: TEXT_CONTRAST_MIN, example: worst },
    action: { kind: 'presentation', safety: 'requires-review', paths: ['/theme', '/background'] },
  });
  return checked;
}

const LABEL_OVERLAP_TOLERANCE = 2;
const COLLISION_CELL = 64;
const MAX_CELLS_PER_LABEL = 256;
const MAX_COLLISION_CHECKS = 250_000;

/** Spatial bins bound ordinary scans; pathological all-overlapping inputs yield a lower bound. */
function labelCollisions(labels: LabelRecord[]): {
  collisions: number; exact: boolean; examples: Array<[string, string]>; checks: number;
} {
  const bins = new Map<string, number[]>();
  const large: number[] = [];
  const previous: number[] = [];
  const visited = new Int32Array(labels.length);
  const examples: Array<[string, string]> = [];
  let collisions = 0;
  let checks = 0;
  for (let i = 0; i < labels.length; i++) {
    const a = labels[i];
    if (!finiteRect(a.box) || !Number.isFinite(a.box.x + a.box.width) ||
      !Number.isFinite(a.box.y + a.box.height) || a.box.width <= 0 || a.box.height <= 0) continue;
    const x0 = Math.floor(a.box.x / COLLISION_CELL);
    const y0 = Math.floor(a.box.y / COLLISION_CELL);
    const x1 = Math.floor((a.box.x + a.box.width) / COLLISION_CELL);
    const y1 = Math.floor((a.box.y + a.box.height) / COLLISION_CELL);
    const isLarge = (x1 - x0 + 1) * (y1 - y0 + 1) > MAX_CELLS_PER_LABEL ||
      !Number.isSafeInteger(x0) || !Number.isSafeInteger(y0) || !Number.isSafeInteger(x1) || !Number.isSafeInteger(y1);
    const compare = (j: number): boolean => {
      if (visited[j] === i + 1) return true;
      visited[j] = i + 1;
      if (checks >= MAX_COLLISION_CHECKS) return false;
      checks++;
      if (labelsOverlap(a, labels[j], LABEL_OVERLAP_TOLERANCE)) {
        collisions++;
        if (examples.length < 3) examples.push([labels[j].text.slice(0, 120), a.text.slice(0, 120)]);
      }
      return true;
    };
    if (isLarge) {
      for (const j of previous) if (!compare(j)) return { collisions, exact: false, examples, checks };
      large.push(i);
    } else {
      for (const j of large) if (!compare(j)) return { collisions, exact: false, examples, checks };
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const key = `${x},${y}`;
          const indices = bins.get(key);
          if (indices) {
            for (const j of indices) if (!compare(j)) return { collisions, exact: false, examples, checks };
            indices.push(i);
          } else bins.set(key, [i]);
        }
      }
    }
    previous.push(i);
  }
  return { collisions, exact: true, examples, checks };
}

/**
 * Text diagnostics derived from the label ledger.
 *
 * Every renderer funnels its text through the same two helpers, so these apply
 * to every chart type: a treemap tile label, a pie callout and a bar chart's
 * tick label are all checked identically, with no `CartesianModel` required.
 */
export function checkLabels(labels: LabelRecord[], size: Size, add: (d: RenderDiagnostic) => void): boolean {
  const invalid = labels.filter((l) => !finiteRect(l.box) || !Number.isFinite(l.box.x + l.box.width) ||
    !Number.isFinite(l.box.y + l.box.height));
  if (invalid.length) add({
    code: 'invalid-label-geometry', severity: 'error',
    message: `${invalid.length} labels have non-finite or negative bounding geometry.`,
    details: { count: invalid.length },
  });
  const truncated = labels.filter((l) => l.truncated);
  if (truncated.length > 0) {
    // Mild ellipsis is a healthy outcome — it is how the layout stays intact.
    // Losing most of a label is not: flag that as an actual defect.
    const severe = truncated.filter(
      (l) => l.text.length / Math.max(1, l.fullText.length) < SEVERE_TRUNCATION,
    );
    const worst = severe[0] ?? truncated[0];
    add({
      code: 'text-clipped',
      severity: severe.length > 0 ? 'warning' : 'info',
      message:
        `${truncated.length} label${truncated.length === 1 ? ' was' : 's were'} shortened to fit ` +
        `(e.g. "${worst.fullText.slice(0, 120)}" → "${worst.text.slice(0, 120)}")` +
        (severe.length > 0
          ? `; ${severe.length} lost more than half their text and no longer read clearly.`
          : '.'),
      details: {
        count: truncated.length,
        severe: severe.length,
        roles: [...new Set(truncated.map((l) => l.role))],
        example: { role: worst.role, full: worst.fullText.slice(0, 120), drawn: worst.text.slice(0, 120) },
      },
      path: worst.path,
      hint: 'Widen the chart, shorten the label values, or move the legend to the top/bottom.',
    });
  }

  const occluded = labels.filter((l) => {
    // The recorded box is a CSS line box, which carries non-ink leading around
    // the glyphs. Allow that much overshoot so a correctly-placed label isn't
    // reported as cut off, while genuinely clipped text still is.
    const slack = Math.max(1, l.size * 0.25);
    const clip = l.clip ?? { x: 0, y: 0, ...size };
    return (
      l.box.x < clip.x - slack ||
      l.box.y < clip.y - slack ||
      l.box.x + l.box.width > clip.x + clip.width + slack ||
      l.box.y + l.box.height > clip.y + clip.height + slack
    );
  });
  if (occluded.length > 0) {
    add({
      code: 'text-occluded',
      severity: 'warning',
      message: `${occluded.length} label${occluded.length === 1 ? ' extends' : 's extend'} past the visible boundary and ${occluded.length === 1 ? 'is' : 'are'} cut off (e.g. the ${occluded[0].role} "${occluded[0].fullText.slice(0, 120)}").`,
      details: { count: occluded.length, roles: [...new Set(occluded.map((l) => l.role))] },
      path: occluded[0].path,
      hint: 'Increase the chart size, or reduce the chrome competing for space.',
    });
  }

  const overlap = labelCollisions(labels);
  if (overlap.collisions > 0) {
    add({
      code: 'label-collision',
      severity: 'warning',
      message: `${overlap.exact ? '' : 'At least '}${overlap.collisions} pair${overlap.collisions === 1 ? '' : 's'} of labels overlap and are hard to read.`,
      details: { ...overlap, example: overlap.examples[0] },
      hint: 'Give the chart more room or use fewer optional data labels; preserve required category identification.',
    });
  } else if (!overlap.exact) {
    add({
      code: 'label-collision-coverage',
      severity: 'warning',
      message: 'The bounded spatial label scan exhausted its comparison budget; absence of a detected collision does not establish readability.',
      details: { checks: overlap.checks, exact: false },
    });
  }
  return overlap.exact;
}
