import { describe, expect, it } from 'vitest';
import { kochDistance } from './koch';

type Point = readonly [number, number];
type Segment = readonly [Point, Point];

// Exhaustive floc2.c fractale() in doubles. Independently generate all vertices before measuring.
function segments(depth: number): Segment[] {
  const out: Segment[] = [];
  const sides: readonly Point[] = [[275, 312], [825, 312], [550, 788]];
  for (let i = 0; i < sides.length; i++) subdivide(sides[i]!, sides[(i + 1) % sides.length]!, depth);
  return out;

  function subdivide(a: Point, b: Point, n: number): void {
    if (n === 0) {
      out.push([a, b]);
      return;
    }
    const [ax, ay] = a;
    const [bx, by] = b;
    const u: Point = [(2 * ax + bx) / 3, (2 * ay + by) / 3];
    const v: Point = [(ax + 2 * bx) / 3, (ay + 2 * by) / 3];
    const p: Point = [(ax + bx - (by - ay) / 1.732) / 2, (ay + by + (bx - ax) / 1.732) / 2];
    subdivide(a, u, n - 1);
    subdivide(u, p, n - 1);
    subdivide(p, v, n - 1);
    subdivide(v, b, n - 1);
  }
}

function bruteDistance(x: number, y: number, edges: readonly Segment[]): number {
  let nearest = Infinity;
  for (const [[ax, ay], [bx, by]] of edges) {
    const len = Math.hypot(bx - ax, by - ay);
    const vx = (bx - ax) / len;
    const vy = (by - ay) / len;
    const s = (x - ax) * vx + (y - ay) * vy;
    const d = s <= 0 ? Math.hypot(x - ax, y - ay)
      : s >= len ? Math.hypot(x - bx, y - by)
      : Math.abs((x - ax) * vy - (y - ay) * vx);
    if (d < nearest) nearest = d;
  }
  return nearest;
}

describe('the floc2.c curve in image coordinates', () => {
  it('uses the bare triangle at depth zero and puts the first bump inward', () => {
    expect(kochDistance(550, 300, 0)).toBe(12);
    expect(kochDistance(550, 312, 0)).toBe(0);
    expect(kochDistance(550, 312, 1)).toBeGreaterThan(30);
    expect(kochDistance(550, 312 + 550 / (2 * 1.732), 1)).toBeCloseTo(0, 10);
    expect(kochDistance(550, 312 - 550 / (2 * 1.732), 1)).toBeGreaterThan(100);
  });

  it('agrees with exhaustive segment searches inside, on and outside the triangle', () => {
    for (let depth = 0; depth <= 5; depth++) {
      const edges = segments(depth);
      let seed = 0x7ee1123b;
      for (let i = 0; i < 80; i++) {
        const x = 1300 * sample() - 100;
        const y = 1300 * sample() - 100;
        expect(kochDistance(x, y, depth)).toBeCloseTo(bruteDistance(x, y, edges), 10);
      }
      for (const index of [0, Math.floor(edges.length / 2), edges.length - 1]) {
        const [[x, y]] = edges[index]!;
        expect(kochDistance(x, y, depth)).toBeCloseTo(0, 10);
      }

      function sample(): number {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 2 ** 32;
      }
    }
  });
});
