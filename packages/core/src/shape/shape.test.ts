import { describe, expect, it } from 'vitest';
import type { PathSink } from './sink';
import {
  arc,
  area,
  curveLinear,
  curveMonotoneX,
  curveStepAfter,
  curveStepBefore,
  line,
  roundedRect,
} from './index';

type Command =
  | ['moveTo', number, number]
  | ['lineTo', number, number]
  | ['bezierCurveTo', number, number, number, number, number, number]
  | ['quadraticCurveTo', number, number, number, number]
  | ['arc', number, number, number, number, number, boolean | undefined]
  | ['closePath'];

class MockPathSink implements PathSink {
  readonly commands: Command[] = [];

  moveTo(x: number, y: number): void {
    this.commands.push(['moveTo', x, y]);
  }

  lineTo(x: number, y: number): void {
    this.commands.push(['lineTo', x, y]);
  }

  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
    this.commands.push(['bezierCurveTo', cp1x, cp1y, cp2x, cp2y, x, y]);
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.commands.push(['quadraticCurveTo', cpx, cpy, x, y]);
  }

  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void {
    this.commands.push(['arc', x, y, radius, startAngle, endAngle, counterclockwise]);
  }

  closePath(): void {
    this.commands.push(['closePath']);
  }
}

const sink = (): MockPathSink => new MockPathSink();

describe('PathSink', () => {
  it('is structurally compatible with CanvasRenderingContext2D path methods', () => {
    const canvasSink: PathSink = {} as CanvasRenderingContext2D;
    expect(canvasSink).toBeDefined();
  });
});

describe('curves', () => {
  it('curveLinear draws through three points', () => {
    const mock = sink();

    curveLinear(
      [
        { x: 0, y: 1 },
        { x: 2, y: 3 },
        { x: 4, y: 5 },
      ],
      mock,
    );

    expect(mock.commands).toEqual([
      ['moveTo', 0, 1],
      ['lineTo', 2, 3],
      ['lineTo', 4, 5],
    ]);
  });

  it('curveStepAfter creates a staircase after each x', () => {
    const mock = sink();

    curveStepAfter(
      [
        { x: 0, y: 0 },
        { x: 10, y: 5 },
        { x: 20, y: 10 },
      ],
      mock,
    );

    expect(mock.commands).toEqual([
      ['moveTo', 0, 0],
      ['lineTo', 10, 0],
      ['lineTo', 10, 5],
      ['lineTo', 20, 5],
      ['lineTo', 20, 10],
    ]);
  });

  it('curveStepBefore creates a staircase before each x', () => {
    const mock = sink();

    curveStepBefore(
      [
        { x: 0, y: 0 },
        { x: 10, y: 5 },
        { x: 20, y: 10 },
      ],
      mock,
    );

    expect(mock.commands).toEqual([
      ['moveTo', 0, 0],
      ['lineTo', 0, 5],
      ['lineTo', 10, 5],
      ['lineTo', 10, 10],
      ['lineTo', 20, 10],
    ]);
  });

  it('curveMonotoneX emits bounded cubic control points and exact anchors', () => {
    const mock = sink();
    const points = [
      { x: 0, y: 0 },
      { x: 1, y: 2 },
      { x: 2, y: 3 },
      { x: 3, y: 5 },
    ];

    curveMonotoneX(points, mock);

    expect(mock.commands[0]).toEqual(['moveTo', 0, 0]);
    const beziers = mock.commands.filter((command): command is Extract<Command, ['bezierCurveTo', number, number, number, number, number, number]> => command[0] === 'bezierCurveTo');
    expect(beziers).toHaveLength(3);
    expect(beziers[2].slice(5)).toEqual([3, 5]);

    for (let i = 0; i < beziers.length; i += 1) {
      const [, , cp1y, , cp2y, x, y] = beziers[i];
      const minY = Math.min(points[i].y, points[i + 1].y);
      const maxY = Math.max(points[i].y, points[i + 1].y);
      expect(cp1y).toBeGreaterThanOrEqual(minY);
      expect(cp1y).toBeLessThanOrEqual(maxY);
      expect(cp2y).toBeGreaterThanOrEqual(minY);
      expect(cp2y).toBeLessThanOrEqual(maxY);
      expect([x, y]).toEqual([points[i + 1].x, points[i + 1].y]);
    }
  });
});

describe('line', () => {
  it('restarts sub-paths after NaN gaps', () => {
    const mock = sink();

    line()(
      [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: Number.NaN, y: 2 },
        { x: 3, y: 3 },
      ],
      mock,
    );

    expect(mock.commands.filter((command) => command[0] === 'moveTo')).toEqual([
      ['moveTo', 0, 0],
      ['moveTo', 3, 3],
    ]);
  });

  it('treats infinite coordinates as gaps', () => {
    const mock = sink();

    line()(
      [
        { x: 0, y: 0 },
        { x: Infinity, y: 1 },
        { x: 2, y: 2 },
      ],
      mock,
    );

    expect(mock.commands.filter((command) => command[0] === 'moveTo')).toEqual([
      ['moveTo', 0, 0],
      ['moveTo', 2, 2],
    ]);
  });
});

describe('area', () => {
  it('draws top forward, bottom backward, then closes', () => {
    const mock = sink();

    area()(
      [
        { x: 0, y0: 10, y1: 20 },
        { x: 1, y0: 11, y1: 22 },
        { x: 2, y0: 12, y1: 24 },
      ],
      mock,
    );

    expect(mock.commands).toEqual([
      ['moveTo', 0, 20],
      ['lineTo', 1, 22],
      ['lineTo', 2, 24],
      ['lineTo', 2, 12],
      ['lineTo', 1, 11],
      ['lineTo', 0, 10],
      ['closePath'],
    ]);
  });

  it('breaks area segments at infinite coordinates', () => {
    const mock = sink();

    area()(
      [
        { x: 0, y0: 10, y1: 20 },
        { x: 1, y0: Infinity, y1: 22 },
        { x: 2, y0: 12, y1: 24 },
      ],
      mock,
    );

    expect(mock.commands.filter((command) => command[0] === 'closePath')).toHaveLength(2);
    expect(mock.commands).not.toContainEqual(['lineTo', 1, Infinity]);
  });
});

describe('arc', () => {
  it('draws a quarter wedge with the expected center and radius', () => {
    const mock = sink();

    arc({ innerRadius: 0, outerRadius: 10, startAngle: 0, endAngle: Math.PI / 2 })(mock, 100, 50);

    const arcCommand = mock.commands.find((command) => command[0] === 'arc');
    expect(arcCommand).toEqual(['arc', 100, 50, 10, -Math.PI / 2, 0, false]);
    expect(mock.commands.at(-1)).toEqual(['closePath']);
  });

  it('handles full-circle wedges', () => {
    const mock = sink();

    arc({ innerRadius: 0, outerRadius: 8, startAngle: 0, endAngle: Math.PI * 2 })(mock, 0, 0);

    // A full turn is drawn as two half-turns: Skia drops a single 2π arc from 12 o'clock.
    const arcs = mock.commands.filter((command) => command[0] === 'arc');
    expect(arcs).toHaveLength(2);
    expect(arcs.every((command) => command[3] === 8)).toBe(true);
    expect(arcs.map((command) => Math.abs((command[5] as number) - (command[4] as number)))).toEqual([Math.PI, Math.PI]);
    expect(arcs[0][4]).toBeCloseTo(-Math.PI / 2, 12);
    expect(arcs[1][5]).toBeCloseTo(Math.PI * 1.5, 12);
    expect(mock.commands).not.toContainEqual(['lineTo', 0, 0]);
  });

  it('emits outer and inner arcs for donuts', () => {
    const mock = sink();

    arc({ innerRadius: 4, outerRadius: 8, startAngle: 0, endAngle: Math.PI })(mock, 5, 6);

    const arcs = mock.commands.filter((command) => command[0] === 'arc');
    expect(arcs).toHaveLength(2);
    expect(arcs.map((command) => command[3])).toEqual([8, 4]);
    expect(arcs.every((command) => command[1] === 5 && command[2] === 6)).toBe(true);
  });
});

/** Flattens a path (including canvas's implicit line into each arc) into sample points. */
function samplePath(commands: readonly Command[]): Array<{ x: number; y: number }> {
  const TAU = Math.PI * 2;
  const points: Array<{ x: number; y: number }> = [];
  let current: { x: number; y: number } | null = null;
  let start: { x: number; y: number } | null = null;
  const lineTo = (x: number, y: number) => {
    if (current) {
      for (let i = 1; i <= 8; i += 1) {
        points.push({ x: current.x + ((x - current.x) * i) / 8, y: current.y + ((y - current.y) * i) / 8 });
      }
    } else points.push({ x, y });
    current = { x, y };
  };
  for (const command of commands) {
    if (command[0] === 'moveTo') {
      current = { x: command[1], y: command[2] };
      start = current;
      points.push(current);
    } else if (command[0] === 'lineTo') {
      lineTo(command[1], command[2]);
    } else if (command[0] === 'arc') {
      const [, cx, cy, r, a0, a1, ccw] = command;
      const travel = ccw ? a0 - a1 : a1 - a0;
      const sweep = travel >= TAU ? TAU : ((travel % TAU) + TAU) % TAU;
      lineTo(cx + r * Math.cos(a0), cy + r * Math.sin(a0));
      // Exact on-curve samples (no chords), so radial bounds can be asserted tightly.
      const steps = Math.max(2, Math.ceil(sweep * 64));
      for (let i = 1; i <= steps; i += 1) {
        const a = a0 + (ccw ? -1 : 1) * (sweep * i) / steps;
        current = { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
        points.push(current);
      }
    } else if (command[0] === 'closePath' && start) {
      lineTo(start.x, start.y);
    }
  }
  return points;
}

/** Clockwise angle from 12 o'clock. */
const clockAngle = (x: number, y: number): number => Math.atan2(x, -y);

function expectInsideSector(
  commands: readonly Command[],
  o: { innerRadius: number; outerRadius: number; startAngle: number; endAngle: number },
  tolerance = 1e-6,
): void {
  const mid = (o.startAngle + o.endAngle) / 2;
  const halfSpan = Math.abs(o.endAngle - o.startAngle) / 2;
  for (const p of samplePath(commands)) {
    const r = Math.hypot(p.x, p.y);
    expect(r).toBeLessThanOrEqual(o.outerRadius + tolerance);
    expect(r).toBeGreaterThanOrEqual(o.innerRadius - tolerance);
    if (r < 1e-6) continue;
    const d = clockAngle(p.x, p.y) - mid;
    expect(Math.abs(d - Math.PI * 2 * Math.round(d / (Math.PI * 2)))).toBeLessThanOrEqual(halfSpan + 1e-6);
  }
}

const allFinite = (commands: readonly Command[]): boolean =>
  commands.every((command) => command.slice(1).every((v) => typeof v !== 'number' || Number.isFinite(v)));

const cornerArcs = (commands: readonly Command[], cx = 0, cy = 0) =>
  commands.filter((c): c is Extract<Command, ['arc', number, number, number, number, number, boolean | undefined]> =>
    c[0] === 'arc' && (Math.abs(c[1] - cx) > 1e-9 || Math.abs(c[2] - cy) > 1e-9));

describe('arc — rounded corners and padding', () => {
  it('rounds all four corners of an annular sector and stays inside the annulus', () => {
    const o = { innerRadius: 60, outerRadius: 100, startAngle: 0.3, endAngle: 1.4, cornerRadius: 8 };
    const mock = sink();
    arc(o)(mock, 0, 0);

    expect(mock.commands[0][0]).toBe('moveTo');
    expect(mock.commands.at(-1)).toEqual(['closePath']);
    const corners = cornerArcs(mock.commands);
    expect(corners).toHaveLength(4);
    expect(corners.every((c) => Math.abs(c[3] - 8) < 1e-9)).toBe(true);
    expect(allFinite(mock.commands)).toBe(true);
    expectInsideSector(mock.commands, o);
  });

  it('rounds only the outer corners of a pie wedge (innerRadius 0) and keeps its apex at the centre', () => {
    const o = { innerRadius: 0, outerRadius: 80, startAngle: 1, endAngle: 2.2, cornerRadius: 6 };
    const mock = sink();
    arc(o)(mock, 0, 0);

    expect(cornerArcs(mock.commands)).toHaveLength(2);
    expect(mock.commands).toContainEqual(['lineTo', 0, 0]);
    expectInsideSector(mock.commands, o);
  });

  it('clamps corners on thin slices to the angular thickness instead of self-intersecting', () => {
    for (const o of [
      { innerRadius: 60, outerRadius: 100, startAngle: 0, endAngle: 0.02, cornerRadius: 12 },
      { innerRadius: 0, outerRadius: 100, startAngle: 2, endAngle: 2.01, cornerRadius: 12 },
      { innerRadius: 95, outerRadius: 100, startAngle: 0, endAngle: 0.5, cornerRadius: 12 },
    ]) {
      const mock = sink();
      arc(o)(mock, 0, 0);
      expect(allFinite(mock.commands)).toBe(true);
      const span = o.endAngle - o.startAngle;
      for (const c of cornerArcs(mock.commands)) {
        expect(c[3]).toBeLessThanOrEqual((o.outerRadius - o.innerRadius) / 2 + 1e-9);
        expect(c[3]).toBeLessThanOrEqual((o.outerRadius * span) / 2 + 1e-9);
      }
      expectInsideSector(mock.commands, o);
    }
  });

  it('draws full circles without corners', () => {
    const mock = sink();
    arc({ innerRadius: 40, outerRadius: 80, startAngle: 0, endAngle: Math.PI * 2, cornerRadius: 10, padAngle: 0.1 })(mock, 3, 4);

    const arcs = mock.commands.filter((c) => c[0] === 'arc');
    expect(arcs).toHaveLength(4);
    expect(arcs.map((c) => c[3])).toEqual([80, 80, 40, 40]);
    expect(cornerArcs(mock.commands, 3, 4)).toHaveLength(0);

    const origin = sink();
    const ring = { innerRadius: 40, outerRadius: 80, startAngle: 0, endAngle: Math.PI * 2 };
    arc(ring)(origin, 0, 0);
    expectInsideSector(origin.commands, ring);
  });

  it('pads both edges by a constant linear width measured at padRadius', () => {
    const padAngle = 4 / 100;
    const o = { innerRadius: 50, outerRadius: 100, startAngle: 0, endAngle: Math.PI / 2, padAngle, padRadius: 100 };
    const mock = sink();
    arc(o)(mock, 0, 0);

    const half = 100 * Math.sin(padAngle / 2);
    const moves = mock.commands.filter((c) => c[0] === 'moveTo');
    const [, x0] = moves[0] as ['moveTo', number, number];
    // Start edge at 12 o'clock: the outer endpoint is offset `half` px to the right of the radial line.
    expect(x0).toBeCloseTo(half, 9);
    const arcs = mock.commands.filter((c) => c[0] === 'arc') as Array<['arc', number, number, number, number, number, boolean]>;
    const inner = arcs.find((c) => c[3] === 50)!;
    // The inner end/start points sit the same `half` px from their radial lines.
    expect(Math.abs(50 * Math.cos(inner[5]))).toBeCloseTo(half, 9);
    expect(Math.abs(50 * Math.sin(inner[4]))).toBeCloseTo(half, 9);
    expectInsideSector(mock.commands, o);
  });

  it('combines padding and corners, in either sweep direction, without NaN', () => {
    for (const o of [
      { innerRadius: 30, outerRadius: 90, startAngle: 0.5, endAngle: 2.5, padAngle: 0.05, cornerRadius: 6 },
      { innerRadius: 30, outerRadius: 90, startAngle: 2.5, endAngle: 0.5, padAngle: 0.05, cornerRadius: 6 },
      { innerRadius: 0, outerRadius: 90, startAngle: 0, endAngle: 4.5, padAngle: 0.04, padRadius: 90, cornerRadius: 3 },
    ]) {
      const mock = sink();
      arc(o)(mock, 0, 0);
      expect(allFinite(mock.commands)).toBe(true);
      expect(cornerArcs(mock.commands).length).toBeGreaterThan(0);
      expectInsideSector(mock.commands, o);
    }
  });

  it('never emits non-finite geometry for hostile inputs', () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const pick = <T,>(values: T[]): T => values[Math.floor(rand() * values.length)];
    for (let i = 0; i < 400; i += 1) {
      const outerRadius = pick([0, 1e-9, 0.5, 3, 40, 200, 1e6]);
      const o = {
        innerRadius: outerRadius * pick([0, 0, 0.1, 0.5, 0.95, 1, 2]),
        outerRadius,
        startAngle: pick([0, 0.3, 3, -2]),
        endAngle: 0,
        cornerRadius: pick([0, 1e-6, 2, 8, 50, 1e9]),
        padAngle: pick([0, 0, 1e-4, 0.02, 0.5, 3]),
        padRadius: pick([undefined, 0, outerRadius, outerRadius * 3]),
      };
      o.endAngle = o.startAngle + pick([1, -1]) * pick([0, 1e-9, 1e-4, 0.01, 0.3, 1.5, Math.PI, 4, 6.28, Math.PI * 2]);
      const mock = sink();
      arc(o)(mock, 10, 20);
      expect(allFinite(mock.commands), JSON.stringify(o)).toBe(true);
      expect(mock.commands.at(-1)).toEqual(['closePath']);
    }
    for (const bad of [NaN, Infinity, -Infinity]) {
      const mock = sink();
      arc({ innerRadius: bad, outerRadius: 50, startAngle: bad, endAngle: 1, cornerRadius: bad, padAngle: bad })(mock, 0, 0);
      expect(allFinite(mock.commands)).toBe(true);
    }
  });
});

describe('roundedRect', () => {
  it('draws a plain rectangle when radius is zero', () => {
    const mock = sink();

    roundedRect(mock, 0, 0, 10, 20, 0);

    expect(mock.commands).toEqual([
      ['moveTo', 0, 0],
      ['lineTo', 10, 0],
      ['lineTo', 10, 20],
      ['lineTo', 0, 20],
      ['lineTo', 0, 0],
      ['closePath'],
    ]);
  });

  it('uses curved corner commands when radius is positive', () => {
    const mock = sink();

    roundedRect(mock, 0, 0, 10, 10, 2);

    expect(mock.commands.some((command) => command[0] === 'quadraticCurveTo' || command[0] === 'arc')).toBe(true);
    expect(mock.commands.at(-1)).toEqual(['closePath']);
  });

  it('normalizes negative height to a valid rectangle', () => {
    const mock = sink();

    roundedRect(mock, 0, 10, 10, -10, 0);

    expect(mock.commands).toEqual([
      ['moveTo', 0, 0],
      ['lineTo', 10, 0],
      ['lineTo', 10, 10],
      ['lineTo', 0, 10],
      ['lineTo', 0, 0],
      ['closePath'],
    ]);
  });
});
