/**
 * Network layout — where the nodes of a node-link diagram go.
 *
 * Forces alone need hundreds of steps to untangle a graph, and settle into
 * whatever knot they started from. So each connected part first gets the overview
 * of pivot MDS, which places nodes by how many links apart they are, and a short
 * run of forces then only has to even out the spacing. Finished parts are packed
 * together, largest in the middle.
 *
 * There is no randomness, and the arithmetic stops at square roots, which every
 * engine rounds alike: the same graph is the same picture in any browser and on a
 * server. The work is bounded, so large graphs get fewer refinement steps rather
 * than a frozen page.
 */

/** A graph by index: link `i` joins node `ends[2i]` to node `ends[2i + 1]`. */
export interface LayoutGraph {
  nodeCount: number;
  ends: Uint32Array;
  /** How strongly each link pulls, around 1. */
  pull: Float64Array;
}

/** Interleaved x, y per node. */
export type NodePositions = Float64Array;

const PIVOTS = 40;
/** Node updates the forces may spend; small graphs stop at {@link MAX_STEPS} instead. */
const FORCE_BUDGET = 120_000;
const MAX_STEPS = 300;
const MIN_STEPS = 12;
/** Clusters of nodes this wide relative to their distance repel as one. */
const THETA2 = 1;
/** Room around each packed part, in link lengths. */
const PART_GAP = 1;
/** Cells the parts themselves may cover while they are packed; bigger drawings use coarser cells. */
const PACK_CELLS = 400;
/** Cosine and sine of the golden angle, for spreading points evenly around one. */
const GOLDEN_COS = -0.7373688780783197;
const GOLDEN_SIN = 0.6754902942615238;

interface Adjacency {
  /** Node `i`'s neighbours are `neighbours[starts[i] … starts[i + 1]]`. */
  starts: Uint32Array;
  neighbours: Uint32Array;
}

function adjacencyOf({ nodeCount, ends }: LayoutGraph): Adjacency {
  const starts = new Uint32Array(nodeCount + 1);
  for (let i = 0; i < ends.length; i += 1) starts[ends[i] + 1] += 1;
  for (let i = 0; i < nodeCount; i += 1) starts[i + 1] += starts[i];
  const next = starts.slice();
  const neighbours = new Uint32Array(ends.length);
  for (let i = 0; i < ends.length; i += 2) {
    neighbours[next[ends[i]]++] = ends[i + 1];
    neighbours[next[ends[i + 1]]++] = ends[i];
  }
  return { starts, neighbours };
}

/** Connected parts, largest first; ties keep the order their first nodes were seen in. */
function connectedParts(nodeCount: number, { starts, neighbours }: Adjacency): number[][] {
  const seen = new Uint8Array(nodeCount);
  const parts: number[][] = [];
  for (let root = 0; root < nodeCount; root += 1) {
    if (seen[root]) continue;
    seen[root] = 1;
    const part = [root];
    for (let head = 0; head < part.length; head += 1) {
      for (let k = starts[part[head]]; k < starts[part[head] + 1]; k += 1) {
        const other = neighbours[k];
        if (seen[other]) continue;
        seen[other] = 1;
        part.push(other);
      }
    }
    parts.push(part);
  }
  return parts.sort((a, b) => b.length - a.length);
}

/** The vector `matrix` (k×k, symmetric) stretches most, made orthogonal to `avoid`. */
function dominantVector(matrix: Float64Array, k: number, avoid?: Float64Array): Float64Array {
  let v = Float64Array.from({ length: k }, (_, i) => 1 + ((i * 7919) % 101) / 101);
  for (let step = 0; step < 60; step += 1) {
    if (avoid) {
      let along = 0;
      for (let i = 0; i < k; i += 1) along += v[i] * avoid[i];
      for (let i = 0; i < k; i += 1) v[i] -= along * avoid[i];
    }
    const next = new Float64Array(k);
    let length = 0;
    for (let i = 0; i < k; i += 1) {
      for (let j = 0; j < k; j += 1) next[i] += matrix[i * k + j] * v[j];
      length += next[i] * next[i];
    }
    length = Math.sqrt(length);
    if (!(length > 0)) return next;
    for (let i = 0; i < k; i += 1) next[i] /= length;
    v = next;
  }
  return v;
}

/**
 * Pivot MDS (Brandes & Pich): place nodes so their distances approximate the
 * number of links between them, judged from a few pivots spread over the graph.
 */
function pivotMds(part: readonly number[], { starts, neighbours }: Adjacency, local: Int32Array, xy: NodePositions): void {
  const n = part.length;
  const k = Math.min(n, PIVOTS);
  const distances = new Float64Array(n * k);
  const nearestPivot = new Float64Array(n).fill(Infinity);
  const queue = new Uint32Array(n);
  let pivot = 0;
  for (let p = 0; p < k; p += 1) {
    const hops = new Int32Array(n).fill(-1);
    hops[pivot] = 0;
    queue[0] = pivot;
    for (let head = 0, tail = 1; head < tail; head += 1) {
      const node = part[queue[head]];
      for (let e = starts[node]; e < starts[node + 1]; e += 1) {
        const other = local[neighbours[e]];
        if (hops[other] >= 0) continue;
        hops[other] = hops[queue[head]] + 1;
        queue[tail++] = other;
      }
    }
    let farthest = 0;
    for (let i = 0; i < n; i += 1) {
      distances[i * k + p] = hops[i] * hops[i];
      nearestPivot[i] = Math.min(nearestPivot[i], hops[i]);
      if (nearestPivot[i] > nearestPivot[farthest]) farthest = i;
    }
    pivot = farthest;
  }

  // Double-center the squared distances, then project onto their two main axes.
  const rowMeans = new Float64Array(n);
  const columnMeans = new Float64Array(k);
  let mean = 0;
  for (let i = 0; i < n; i += 1) {
    for (let p = 0; p < k; p += 1) {
      const value = distances[i * k + p];
      rowMeans[i] += value / k;
      columnMeans[p] += value / n;
      mean += value / (n * k);
    }
  }
  for (let i = 0; i < n; i += 1) {
    for (let p = 0; p < k; p += 1) distances[i * k + p] = (rowMeans[i] + columnMeans[p] - mean - distances[i * k + p]) / 2;
  }
  const products = new Float64Array(k * k);
  for (let i = 0; i < n; i += 1) {
    for (let p = 0; p < k; p += 1) {
      for (let q = p; q < k; q += 1) products[p * k + q] += distances[i * k + p] * distances[i * k + q];
    }
  }
  for (let p = 0; p < k; p += 1) for (let q = 0; q < p; q += 1) products[p * k + q] = products[q * k + p];
  const first = dominantVector(products, k);
  const second = dominantVector(products, k, first);
  for (let i = 0; i < n; i += 1) {
    let x = 0;
    let y = 0;
    for (let p = 0; p < k; p += 1) {
      x += distances[i * k + p] * first[p];
      y += distances[i * k + p] * second[p];
    }
    xy[part[i] * 2] = x;
    xy[part[i] * 2 + 1] = y;
  }
}

/** Scale a part to an average link length of 1, and nudge apart nodes that share a spot. */
function normalizeLinks(part: readonly number[], links: readonly number[], ends: Uint32Array, xy: NodePositions): void {
  let total = 0;
  for (const link of links) {
    const a = ends[link * 2] * 2;
    const b = ends[link * 2 + 1] * 2;
    total += Math.sqrt((xy[a] - xy[b]) ** 2 + (xy[a + 1] - xy[b + 1]) ** 2);
  }
  const scale = total > 0 ? links.length / total : 0;
  let dx = 1;
  let dy = 0;
  part.forEach((node, i) => {
    // Alike nodes, such as the leaves of a star, look the same from every pivot.
    const spread = 0.05 * Math.sqrt(i + 1) / Math.sqrt(part.length);
    xy[node * 2] = xy[node * 2] * scale + dx * spread;
    xy[node * 2 + 1] = xy[node * 2 + 1] * scale + dy * spread;
    [dx, dy] = [dx * GOLDEN_COS - dy * GOLDEN_SIN, dx * GOLDEN_SIN + dy * GOLDEN_COS];
  });
}

/**
 * Repulsion between all nodes by the Barnes–Hut scheme: a quadtree lets distant
 * groups push as one body at their center.
 */
class Repulsion {
  /** Four children per cell: 0 is empty, a positive entry a cell, a negative one node `-entry - 1`. */
  private readonly children: Int32Array;
  private readonly mass: Float64Array;
  private readonly massX: Float64Array;
  private readonly massY: Float64Array;
  private readonly width: Float64Array;
  /** Nodes too close to tell apart hang off one another. */
  private readonly sameSpot: Int32Array;
  private readonly stack = new Int32Array(512);
  private cells = 0;

  constructor(private readonly n: number, private readonly xs: Float64Array, private readonly ys: Float64Array, private readonly weight: Float64Array) {
    const capacity = n * 4 + 64;
    this.children = new Int32Array(capacity * 4);
    this.mass = new Float64Array(capacity);
    this.massX = new Float64Array(capacity);
    this.massY = new Float64Array(capacity);
    this.width = new Float64Array(capacity);
    this.sameSpot = new Int32Array(n);
  }

  private addCell(width: number): number {
    const cell = this.cells++;
    this.children.fill(0, cell * 4, cell * 4 + 4);
    this.width[cell] = width;
    return cell;
  }

  rebuild(): void {
    const { n, xs, ys, children, sameSpot } = this;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i += 1) {
      minX = Math.min(minX, xs[i]);
      maxX = Math.max(maxX, xs[i]);
      minY = Math.min(minY, ys[i]);
      maxY = Math.max(maxY, ys[i]);
    }
    const size = Math.max(maxX - minX, maxY - minY, 1e-9);
    const finest = size / 65_536;
    this.cells = 0;
    this.addCell(size);
    sameSpot.fill(-1);
    for (let i = 0; i < n; i += 1) {
      let cell = 0;
      let half = size / 2;
      let cx = minX + half;
      let cy = minY + half;
      for (;;) {
        const slot = cell * 4 + (xs[i] > cx ? 1 : 0) + (ys[i] > cy ? 2 : 0);
        const child = children[slot];
        if (child === 0) {
          children[slot] = -i - 1;
          break;
        }
        const quarter = half / 2;
        if (child < 0) {
          const other = -child - 1;
          if (half < finest || this.cells * 4 + 4 >= children.length) {
            sameSpot[i] = sameSpot[other];
            sameSpot[other] = i;
            break;
          }
          // Two nodes in one quadrant: split it, and look again from there.
          const split = this.addCell(half);
          const sx = cx + (xs[i] > cx ? quarter : -quarter);
          const sy = cy + (ys[i] > cy ? quarter : -quarter);
          children[split * 4 + (xs[other] > sx ? 1 : 0) + (ys[other] > sy ? 2 : 0)] = child;
          children[slot] = split;
        }
        cx += xs[i] > cx ? quarter : -quarter;
        cy += ys[i] > cy ? quarter : -quarter;
        cell = children[slot];
        half = quarter;
      }
    }
    this.sumMasses();
  }

  /** Children are always added after their parents, so one backward pass gathers every mass. */
  private sumMasses(): void {
    const { children, mass, massX, massY, xs, ys, weight, sameSpot } = this;
    for (let cell = this.cells - 1; cell >= 0; cell -= 1) {
      let m = 0;
      let mx = 0;
      let my = 0;
      for (let slot = cell * 4; slot < cell * 4 + 4; slot += 1) {
        const child = children[slot];
        if (child > 0) {
          m += mass[child];
          mx += mass[child] * massX[child];
          my += mass[child] * massY[child];
        } else if (child < 0) {
          for (let i = -child - 1; i >= 0; i = sameSpot[i]) {
            m += weight[i];
            mx += weight[i] * xs[i];
            my += weight[i] * ys[i];
          }
        }
      }
      mass[cell] = m;
      massX[cell] = mx / m;
      massY[cell] = my / m;
    }
  }

  /** Add the push on every node, `strength × weights ÷ distance`, to `fx` and `fy`. */
  apply(strength: number, fx: Float64Array, fy: Float64Array): void {
    const { n, xs, ys, weight, children, mass, massX, massY, width, sameSpot, stack } = this;
    for (let i = 0; i < n; i += 1) {
      const x = xs[i];
      const y = ys[i];
      let pushX = 0;
      let pushY = 0;
      let depth = 1;
      stack[0] = 0;
      while (depth > 0) {
        const cell = stack[--depth];
        for (let slot = cell * 4; slot < cell * 4 + 4; slot += 1) {
          const child = children[slot];
          if (child === 0) continue;
          if (child > 0) {
            const dx = x - massX[child];
            const dy = y - massY[child];
            const d2 = dx * dx + dy * dy;
            if (width[child] * width[child] < THETA2 * d2) {
              pushX += (dx * mass[child]) / d2;
              pushY += (dy * mass[child]) / d2;
            } else stack[depth++] = child;
            continue;
          }
          for (let j = -child - 1; j >= 0; j = sameSpot[j]) {
            if (j === i) continue;
            const dx = x - xs[j];
            const dy = y - ys[j];
            const d2 = Math.max(dx * dx + dy * dy, 1e-6);
            pushX += (dx * weight[j]) / d2;
            pushY += (dy * weight[j]) / d2;
          }
        }
      }
      fx[i] += strength * weight[i] * pushX;
      fy[i] += strength * weight[i] * pushY;
    }
  }
}

/**
 * Even out a part: nodes push each other away, well-connected ones hardest so
 * hubs get room for their neighbours, while links pull their ends together. Each
 * step moves nodes less far than the last, so the part settles.
 */
function settle(part: readonly number[], links: readonly number[], graph: LayoutGraph, local: Int32Array, xy: NodePositions): void {
  const n = part.length;
  const xs = Float64Array.from(part, (node) => xy[node * 2]);
  const ys = Float64Array.from(part, (node) => xy[node * 2 + 1]);
  const degree = new Float64Array(n);
  const from = new Uint32Array(links.length);
  const to = new Uint32Array(links.length);
  links.forEach((link, i) => {
    from[i] = local[graph.ends[link * 2]];
    to[i] = local[graph.ends[link * 2 + 1]];
    degree[from[i]] += 1;
    degree[to[i]] += 1;
  });
  const weight = degree.map((d) => Math.sqrt(1 + d));
  const repulsion = new Repulsion(n, xs, ys, weight);
  const fx = new Float64Array(n);
  const fy = new Float64Array(n);
  const steps = Math.max(MIN_STEPS, Math.min(MAX_STEPS, Math.round(FORCE_BUDGET / n)));
  const reach = Math.min(2, Math.sqrt(n) / 4);
  for (let step = 0; step < steps; step += 1) {
    const cooling = 1 - step / steps;
    fx.fill(0);
    fy.fill(0);
    repulsion.rebuild();
    repulsion.apply(0.6, fx, fy);
    for (let i = 0; i < links.length; i += 1) {
      const a = from[i];
      const b = to[i];
      const dx = xs[b] - xs[a];
      const dy = ys[b] - ys[a];
      const pull = Math.sqrt(dx * dx + dy * dy) * graph.pull[links[i]];
      fx[a] += dx * pull;
      fy[a] += dy * pull;
      fx[b] -= dx * pull;
      fy[b] -= dy * pull;
    }
    const limit = Math.max(0.01, reach * cooling * cooling);
    for (let i = 0; i < n; i += 1) {
      const force = Math.sqrt(fx[i] * fx[i] + fy[i] * fy[i]);
      if (!(force > 0)) continue;
      // Well-connected nodes feel larger forces; judge every move by its own pull.
      const move = Math.min(limit, force / (2 + 2 * degree[i])) / force;
      xs[i] += fx[i] * move;
      ys[i] += fy[i] * move;
    }
  }
  part.forEach((node, i) => {
    xy[node * 2] = xs[i];
    xy[node * 2 + 1] = ys[i];
  });
}

/**
 * Turn a part so its long side runs along the plot's, mirrored so that nodes
 * listed first in the data tend to sit at the top left. Returns its half extents.
 */
function orient(part: readonly number[], wide: boolean, xy: NodePositions): [number, number] {
  const n = part.length;
  let meanX = 0;
  let meanY = 0;
  let meanOrder = 0;
  for (const node of part) {
    meanX += xy[node * 2] / n;
    meanY += xy[node * 2 + 1] / n;
    meanOrder += node / n;
  }
  let xx = 0;
  let xyCross = 0;
  let yy = 0;
  for (const node of part) {
    const x = (xy[node * 2] -= meanX);
    const y = (xy[node * 2 + 1] -= meanY);
    xx += x * x;
    xyCross += x * y;
    yy += y * y;
  }
  // Long axis of the spread: the eigenvector of its 2×2 covariance.
  const gap = xx - yy;
  const root = Math.sqrt(gap * gap + 4 * xyCross * xyCross);
  let ax = gap >= 0 ? gap + root : 2 * xyCross;
  let ay = gap >= 0 ? 2 * xyCross : root - gap;
  const length = Math.sqrt(ax * ax + ay * ay);
  if (root > 1e-6 * (xx + yy) && length > 0) {
    ax /= length;
    ay /= length;
  } else {
    ax = 1;
    ay = 0;
  }
  let leansX = 0;
  let leansY = 0;
  for (const node of part) {
    const x = xy[node * 2];
    const y = xy[node * 2 + 1];
    const along = x * ax + y * ay;
    const across = y * ax - x * ay;
    xy[node * 2] = wide ? along : across;
    xy[node * 2 + 1] = wide ? across : along;
    leansX += xy[node * 2] * (node - meanOrder);
    leansY += xy[node * 2 + 1] * (node - meanOrder);
  }
  const flipX = leansX < 0 ? -1 : 1;
  const flipY = leansY < 0 ? -1 : 1;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of part) {
    const x = (xy[node * 2] *= flipX);
    const y = (xy[node * 2 + 1] *= flipY);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  for (const node of part) {
    xy[node * 2] -= (minX + maxX) / 2;
    xy[node * 2 + 1] -= (minY + maxY) / 2;
  }
  return [(maxX - minX) / 2, (maxY - minY) / 2];
}

/** Set unconnected nodes out in a compact block of rows. Returns its half extents. */
function arrangeSingles(singles: readonly number[], aspect: number, xy: NodePositions): [number, number] {
  const columns = Math.max(1, Math.min(singles.length, Math.round(Math.sqrt(singles.length * aspect))));
  const rows = Math.ceil(singles.length / columns);
  singles.forEach((node, i) => {
    xy[node * 2] = (i % columns) - (columns - 1) / 2;
    xy[node * 2 + 1] = Math.floor(i / columns) - (rows - 1) / 2;
  });
  return [(columns - 1) / 2, (rows - 1) / 2];
}

/** Move finished parts next to each other: the first in the middle, the rest in the nearest free spot. */
function pack(parts: ReadonlyArray<{ nodes: readonly number[]; half: [number, number] }>, aspect: number, xy: NodePositions): void {
  if (parts.length < 2) return;
  const boxes = parts.map(({ half }) => [half[0] * 2 + PART_GAP, half[1] * 2 + PART_GAP]);
  const area = boxes.reduce((sum, [w, h]) => sum + w * h, 0);
  const cell = Math.max(0.5, Math.sqrt(area / PACK_CELLS));
  const sizes = boxes.map(([w, h]) => [Math.ceil(w / cell), Math.ceil(h / cell)]);
  // Generous enough that even badly shaped parts find room before the edge.
  const longest = sizes.reduce((max, size) => Math.max(max, size[0], size[1]), 0);
  const halfRows = Math.ceil(Math.sqrt((area * 2) / (cell * cell * aspect))) + longest;
  const halfColumns = Math.ceil(halfRows * aspect) + longest;
  const columns = halfColumns * 2 + 1;
  const taken = new Uint8Array(columns * (halfRows * 2 + 1));
  const spots: number[] = [];
  for (let row = 0; row <= halfRows * 2; row += 1) for (let column = 0; column < columns; column += 1) spots.push(row * columns + column);
  const reach = (spot: number): number => {
    const dx = (spot % columns) - halfColumns;
    const dy = Math.floor(spot / columns) - halfRows;
    return (dx * dx) / (aspect * aspect) + dy * dy;
  };
  const distance = Float64Array.from(spots, reach);
  spots.sort((a, b) => distance[a] - distance[b] || a - b);

  const free = (left: number, top: number, [w, h]: readonly number[]): boolean => {
    if (left < 0 || top < 0 || left + w > columns || top + h > halfRows * 2 + 1) return false;
    for (let row = top; row < top + h; row += 1) {
      for (let column = left; column < left + w; column += 1) if (taken[row * columns + column]) return false;
    }
    return true;
  };
  // Parts come largest first, so a spot that was too tight for one is searched again only after them.
  let from = 0;
  let previous = sizes[0];
  parts.forEach(({ nodes }, p) => {
    const size = sizes[p];
    if (size[0] !== previous[0] || size[1] !== previous[1]) from = 0;
    previous = size;
    for (let s = from; s < spots.length; s += 1) {
      const left = (spots[s] % columns) - (size[0] >> 1);
      const top = Math.floor(spots[s] / columns) - (size[1] >> 1);
      if (!free(left, top, size)) continue;
      from = s + 1;
      for (let row = top; row < top + size[1]; row += 1) taken.fill(1, row * columns + left, row * columns + left + size[0]);
      const x = (left + size[0] / 2 - halfColumns) * cell;
      const y = (top + size[1] / 2 - halfRows) * cell;
      for (const node of nodes) {
        xy[node * 2] += x;
        xy[node * 2 + 1] += y;
      }
      return;
    }
  });
}

/**
 * Lay a graph out by its links, in units of about one link length, for a plot
 * `aspect` times as wide as it is tall.
 */
export function forceLayout(graph: LayoutGraph, aspect: number): NodePositions {
  const { nodeCount, ends } = graph;
  const xy = new Float64Array(nodeCount * 2);
  const adjacency = adjacencyOf(graph);
  const parts = connectedParts(nodeCount, adjacency);
  const partOf = new Uint32Array(nodeCount);
  parts.forEach((part, p) => part.forEach((node) => (partOf[node] = p)));
  const linksOf: number[][] = parts.map(() => []);
  for (let link = 0; link * 2 < ends.length; link += 1) if (ends[link * 2] !== ends[link * 2 + 1]) linksOf[partOf[ends[link * 2]]].push(link);

  const local = new Int32Array(nodeCount);
  const placed: Array<{ nodes: readonly number[]; half: [number, number] }> = [];
  const singles: number[] = [];
  parts.forEach((part, p) => {
    if (part.length === 1) {
      singles.push(part[0]);
      return;
    }
    part.sort((a, b) => a - b);
    part.forEach((node, i) => (local[node] = i));
    pivotMds(part, adjacency, local, xy);
    normalizeLinks(part, linksOf[p], ends, xy);
    settle(part, linksOf[p], graph, local, xy);
    placed.push({ nodes: part, half: orient(part, aspect >= 1, xy) });
  });
  if (singles.length) placed.push({ nodes: singles, half: arrangeSingles(singles, aspect, xy) });
  pack(placed, aspect, xy);
  return xy;
}

/**
 * Lay a graph out around the unit circle. Nodes of a group stay together, and
 * within it they follow the angle they have in the force layout, which keeps
 * linked nodes near each other and so most links short.
 */
export function circularLayout(graph: LayoutGraph, groupOf: (node: number) => number): NodePositions {
  const { nodeCount } = graph;
  const free = forceLayout(graph, 1);
  let cx = 0;
  let cy = 0;
  for (let node = 0; node < nodeCount; node += 1) {
    cx += free[node * 2] / nodeCount;
    cy += free[node * 2 + 1] / nodeCount;
  }
  const order = Array.from({ length: nodeCount }, (_, node) => node);
  const angle = order.map((node) => Math.atan2(free[node * 2 + 1] - cy, free[node * 2] - cx));
  order.sort((a, b) => groupOf(a) - groupOf(b) || angle[a] - angle[b] || a - b);
  const xy = new Float64Array(nodeCount * 2);
  order.forEach((node, i) => {
    // From the top, clockwise.
    const turn = (2 * Math.PI * i) / nodeCount;
    xy[node * 2] = Math.sin(turn);
    xy[node * 2 + 1] = -Math.cos(turn);
  });
  return xy;
}
