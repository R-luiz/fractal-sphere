// The Koch curve of fractol-V2 e69ee8c floc2.c, as a distance field so that it can be drawn at any zoom.
//
// floc2.c draws, in an 1100 x 1100 image (y down), fractale() on the three sides of the triangle
// (275, 312) -> (825, 312) -> (550, 788) -> (275, 312), with heightOffset = (1100 - (int)(550 * 1.732 / 2)) / 2.
// fractale(x1, y1, x2, y2, level) draws the segment once level >= precision, else recurses on four
// children through x3 = x1 + dx / 3, the apex x4 = x1 + dx / 2 - dy / (2 * SQRT_3),
// y4 = y1 + dy / 2 + dx / (2 * SQRT_3), and x5 = x1 + 2 * dx / 3, with SQRT_3 = 1.732. On these sides the
// apex falls inside the triangle (the anti-snowflake). The C does it in ints (integer divisions, the
// apex truncated); here the vertices are real numbers, so the curve stays sharp under any zoom.

const SQRT_3 = 1.732;

/** The triangle of draw_fractal, in image pixels (y down): (275, 312), (825, 312), (550, 788). */
const AX = 275;
const AY = 312;
const BX = 825;
const BY = 312;
const CX = 550;
const CY = 788;

// The curve under a segment of length L stays within H * L of it: the apex lies A * L off the segment
// and the longest child has length S * L, so H = A + S * H. The margin covers rounding.
const A = 1 / (2 * SQRT_3);
const S = Math.sqrt(1 / 36 + A * A);
const H = A / (1 - S) + 1e-9;

// Point and best distance of the current query; kochDistance is not reentrant and allocates nothing.
let px = 0;
let py = 0;
let best = Infinity;

function segmentDistance(x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const ex = x1 + t * dx - px;
  const ey = y1 + t * dy - py;
  return Math.sqrt(ex * ex + ey * ey);
}

/** Lower bound of the distance from the query point to the curve drawn under the segment at `levels` more levels. */
function lowerBound(x1: number, y1: number, x2: number, y2: number, levels: number): number {
  const d = segmentDistance(x1, y1, x2, y2);
  if (levels === 0) return d;
  const dx = x2 - x1;
  const dy = y2 - y1;
  return d - H * Math.sqrt(dx * dx + dy * dy);
}

function visit(x1: number, y1: number, x2: number, y2: number, levels: number): void {
  if (levels === 0) {
    const d = segmentDistance(x1, y1, x2, y2);
    if (d < best) best = d;
    return;
  }
  const dx = x2 - x1;
  const dy = y2 - y1;
  const x3 = x1 + dx / 3;
  const y3 = y1 + dy / 3;
  const x4 = x1 + dx / 2 - dy / (2 * SQRT_3);
  const y4 = y1 + dy / 2 + dx / (2 * SQRT_3);
  const x5 = x1 + (2 * dx) / 3;
  const y5 = y1 + (2 * dy) / 3;
  const n = levels - 1;
  const b0 = lowerBound(x1, y1, x3, y3, n);
  const b1 = lowerBound(x3, y3, x4, y4, n);
  const b2 = lowerBound(x4, y4, x5, y5, n);
  const b3 = lowerBound(x5, y5, x2, y2, n);
  // Children by increasing bound, each only while it can still beat the best distance found.
  let done = 0;
  for (let round = 0; round < 4; round++) {
    let k = -1;
    let kb = Infinity;
    if ((done & 1) === 0 && b0 < kb) {
      k = 0;
      kb = b0;
    }
    if ((done & 2) === 0 && b1 < kb) {
      k = 1;
      kb = b1;
    }
    if ((done & 4) === 0 && b2 < kb) {
      k = 2;
      kb = b2;
    }
    if ((done & 8) === 0 && b3 < kb) {
      k = 3;
      kb = b3;
    }
    if (k < 0 || kb >= best) return;
    done |= 1 << k;
    if (k === 0) visit(x1, y1, x3, y3, n);
    else if (k === 1) visit(x3, y3, x4, y4, n);
    else if (k === 2) visit(x4, y4, x5, y5, n);
    else visit(x5, y5, x2, y2, n);
  }
}

/**
 * Euclidean distance, in image pixels, from (x, y) to the polyline floc2.c draws at precision `depth`
 * (an integer >= 0: 0 is the bare triangle, each level replaces every segment by four). Exact: the
 * pruning only skips segments that cannot be the closest.
 */
export function kochDistance(x: number, y: number, depth: number): number {
  px = x;
  py = y;
  best = Infinity;
  const levels = Math.max(0, Math.trunc(depth));
  // Each side's search is pruned by the best distance of the sides before it.
  visit(AX, AY, BX, BY, levels);
  if (lowerBound(BX, BY, CX, CY, levels) < best) visit(BX, BY, CX, CY, levels);
  if (lowerBound(CX, CY, AX, AY, levels) < best) visit(CX, CY, AX, AY, levels);
  return best;
}
