// Reference orbits of the deep render path, computed in BigInt fixed point at the precision of the
// zoom, then stored in float32 for the GPU:
// - referenceOrbitSteps: Z_0 = 0, Z_(n+1) = Z_n^2 + C, the original iteration;
// - familyOrbitSteps: Z_(n+1) = fold(Z_n)^P + c, the formulas of ./deepFormula.ts.
import { bitLength, doubleToFixed, fixedToDouble, splitDouble } from './bigfixed';
import { FAMILY_ORBIT_ESCAPE, FAMILY_TINY_LIMIT } from './deepFormula';

/** Entries per row of the orbit storage (and of the GPU texture that holds it). */
export const ORBIT_ROW = 2048;
/** Most entries an orbit holds: 2048 rows of ORBIT_ROW, the texture height WebGL2 guarantees. */
export const ORBIT_MAX_ENTRIES = ORBIT_ROW * 2048;
/**
 * Fourth component of an entry stored as mantissa and exponent: |Z| < 2^-60 (Z_0 = 0 included),
 * where float32 has too little range. Normal entries have |4th component| <= 2^-22.
 */
export const ORBIT_TINY_MARK = 2 ** 100;
/** Below this magnitude (largest component) an entry is stored as mantissa and exponent. */
export const ORBIT_TINY_LIMIT = 2 ** -60;
/** Entries computed between two yields of referenceOrbitSteps. */
const STEPS_PER_YIELD = 512;

/**
 * Four float32 per entry n:
 * - normal: (hi.re, hi.im, lo.re, lo.im) with Z_n = hi + lo, hi = fround(Z_n): about 48 significant bits;
 * - tiny (|Z_n| < 2^-60): (m.re, m.im, e, ORBIT_TINY_MARK) with Z_n = m * 2^e and max(|m.re|, |m.im|) in [1, 2).
 */
export interface ReferenceOrbit {
  /** Entries Z_0 .. Z_(length - 1); its size is a whole number of ORBIT_ROW entries (the rest is padding). */
  data: Float32Array;
  length: number;
  /** True when the last entry is the first with |Z| >= 2: the reference escaped. False: it ran to maxIterations. */
  escaped: boolean;
}

/**
 * Computes the orbit of C = (re + i im) / 2^bits with `bits` fractional bits of fixed point, up to
 * Z_maxIterations or the first entry with |Z| >= 2 (included), at most ORBIT_MAX_ENTRIES entries.
 * Yields every few hundred entries so a worker can give way to newer requests.
 */
export function* referenceOrbitSteps(re: bigint, im: bigint, bits: number, maxIterations: number): Generator<void, ReferenceOrbit> {
  const last = Math.max(0, Math.min(Math.floor(maxIterations), ORBIT_MAX_ENTRIES - 1));
  let data = new Float32Array(4 * ORBIT_ROW * Math.min(16, Math.ceil((last + 1) / ORBIT_ROW)));
  const P = BigInt(bits);
  const P1 = BigInt(bits - 1);
  const four = 4n << (2n * P);
  // Doubles from the fixed point: shifted to 120 fractional bits first, so Number() never overflows.
  const toDoubleShift = bits > 120 ? BigInt(bits - 120) : 0n;
  const toDoubleScale = bits > 120 ? 2 ** -120 : 2 ** -bits;

  const store = (n: number, x: bigint, y: bigint): void => {
    const i = 4 * n;
    const vx = Number(toDoubleShift ? x >> toDoubleShift : x) * toDoubleScale;
    const vy = Number(toDoubleShift ? y >> toDoubleShift : y) * toDoubleScale;
    if (Math.max(Math.abs(vx), Math.abs(vy)) >= ORBIT_TINY_LIMIT) {
      const hx = Math.fround(vx);
      const hy = Math.fround(vy);
      data[i] = hx;
      data[i + 1] = hy;
      data[i + 2] = vx - hx;
      data[i + 3] = vy - hy;
      return;
    }
    // Exponent of the largest component, from the exact fixed point (vx, vy lack the bits).
    const e = Math.max(bitLength(x), bitLength(y)) - 1 - bits;
    data[i] = x === 0n ? 0 : fixedToDouble(x, -bits - e);
    data[i + 1] = y === 0n ? 0 : fixedToDouble(y, -bits - e);
    data[i + 2] = x === 0n && y === 0n ? 0 : e;
    data[i + 3] = ORBIT_TINY_MARK;
  };

  let x = 0n;
  let y = 0n;
  store(0, x, y);
  let n = 0;
  let escaped = false;
  while (n < last) {
    const x2 = x * x;
    const y2 = y * y;
    if (x2 + y2 >= four) {
      escaped = true;
      break;
    }
    const xy = x * y;
    x = ((x2 - y2) >> P) + re;
    y = (xy >> P1) + im;
    n++;
    if (4 * (n + 1) > data.length) {
      const grown = new Float32Array(Math.min(2 * data.length, 4 * ORBIT_ROW * Math.ceil((last + 1) / ORBIT_ROW)));
      grown.set(data);
      data = grown;
    }
    store(n, x, y);
    if (n % STEPS_PER_YIELD === 0) yield;
  }
  // The loop stops at n = last without testing Z_last: it may be the first escaping entry.
  if (!escaped) escaped = x * x + y * y >= four;
  return { data, length: n + 1, escaped };
}

/** referenceOrbitSteps run to completion. */
export function computeReferenceOrbit(re: bigint, im: bigint, bits: number, maxIterations: number): ReferenceOrbit {
  const steps = referenceOrbitSteps(re, im, bits, maxIterations);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** What a family orbit iterates: z -> fold(z)^power + c (see DeepConfig in ./deepFormula.ts). */
export interface OrbitFormula {
  power: number;
  burn: boolean;
  julia: boolean;
  /** The Julia constant (julia only). */
  c1: number;
  c2: number;
}

/**
 * Four float32 per entry n: (x.re, x.im, e.re, e.im) with Z_n = x * 2^e per component; e = 0 and
 * x = fround(Z_n) for a component of magnitude >= FAMILY_TINY_LIMIT or 0, else x in [1, 2).
 * Two orbits share the storage: the orbit of the reference point (entries 0 .. last; for Julia
 * Z_0 = the reference point, for the Mandelbrot type Z_0 = 0 and c = the reference point) and the
 * orbit from Z_0 = 0 the pixels rebase onto (critBase .. critLast): the same one for the Mandelbrot
 * type, the critical orbit of c after the first for Julia.
 */
export interface FamilyOrbit {
  /** Its size is a whole number of ORBIT_ROW entries (the rest is padding). */
  data: Float32Array;
  /** Entries in use. */
  length: number;
  last: number;
  critBase: number;
  critLast: number;
  /** Iterations both orbits serve: Infinity for one that reached |Z|^2 >= FAMILY_ORBIT_ESCAPE. */
  covered: number;
}

/** Sufficient fractional bits to hold the double d exactly in fixed point. */
export function exactFractionBits(d: number): number {
  if (d === 0) return 0;
  return Math.max(0, -splitDouble(d).exponent);
}

/**
 * Computes the family orbits of the reference point (re + i im) / 2^bits with `bits` fractional bits
 * of fixed point, each up to Z_maxIterations or its first entry with |Z|^2 >= FAMILY_ORBIT_ESCAPE
 * (included); the Julia constant is rounded to `bits` (exact with exactFractionBits bits or more).
 * Each orbit holds at most ORBIT_MAX_ENTRIES entries, half that for Julia (two orbits).
 * Yields every few hundred entries so a worker can give way to newer requests.
 */
export function* familyOrbitSteps(
  re: bigint,
  im: bigint,
  bits: number,
  maxIterations: number,
  formula: OrbitFormula,
): Generator<void, FamilyOrbit> {
  const cap = formula.julia ? ORBIT_MAX_ENTRIES / 2 : ORBIT_MAX_ENTRIES;
  const steps = Math.max(0, Math.min(Math.floor(maxIterations), cap - 1));
  const total = formula.julia ? 2 * (steps + 1) : steps + 1;
  let data = new Float32Array(4 * ORBIT_ROW * Math.min(16, Math.ceil(total / ORBIT_ROW)));
  const B = BigInt(bits);
  const B1 = BigInt(bits - 1);
  const escape = BigInt(FAMILY_ORBIT_ESCAPE) << (2n * B);
  const power = formula.power;
  const burn = formula.burn;
  // Doubles from the fixed point: shifted to 120 fractional bits first, so Number() never overflows.
  const toDoubleShift = bits > 120 ? BigInt(bits - 120) : 0n;
  const toDoubleScale = bits > 120 ? 2 ** -120 : 2 ** -bits;

  /** Stores Z_i = (x + i y) / 2^bits as entry i, growing the storage when needed. */
  const store = (i: number, x: bigint, y: bigint): void => {
    if (4 * (i + 1) > data.length) {
      const grown = new Float32Array(Math.min(2 * data.length, 4 * ORBIT_ROW * Math.ceil(total / ORBIT_ROW)));
      grown.set(data);
      data = grown;
    }
    storeComponent(4 * i, x);
    storeComponent(4 * i + 1, y);
  };
  const storeComponent = (i: number, v: bigint): void => {
    const d = Number(toDoubleShift ? v >> toDoubleShift : v) * toDoubleScale;
    if (v === 0n || Math.abs(d) >= FAMILY_TINY_LIMIT) {
      data[i] = d;
      data[i + 2] = 0;
      return;
    }
    // Exponent from the exact fixed point (d lacks the bits).
    const e = bitLength(v) - 1 - bits;
    data[i] = fixedToDouble(v, -bits - e);
    data[i + 2] = e;
  };

  /** The orbit of Z_0 = (x + i y) / 2^bits from entry `base`; returns its last entry and whether that one escaped. */
  function* orbit(x: bigint, y: bigint, cx: bigint, cy: bigint, base: number): Generator<void, [number, boolean]> {
    store(base, x, y);
    for (let n = 0; ; n++) {
      const x2 = x * x;
      const y2 = y * y;
      if (x2 + y2 >= escape) return [base + n, true];
      if (n === steps) return [base + n, false];
      // fold(Z)^P by binary powering (the C multiplies P - 1 times: the same value), then + c. The
      // first squaring of fold(Z) reuses x2 and y2.
      let bx = burn && x < 0n ? -x : x;
      let by = burn && y < 0n ? -y : y;
      let px = 0n;
      let py = 0n;
      let started = false;
      let squares = 0;
      for (let p = power; ; ) {
        if (p & 1) {
          if (started) {
            const t = (px * bx - py * by) >> B;
            py = (px * by + py * bx) >> B;
            px = t;
          } else {
            px = bx;
            py = by;
            started = true;
          }
        }
        p >>= 1;
        if (p === 0) break;
        const t = squares++ === 0 ? (x2 - y2) >> B : (bx * bx - by * by) >> B;
        by = (bx * by) >> B1;
        bx = t;
      }
      x = px + cx;
      y = py + cy;
      const i = base + n + 1;
      store(i, x, y);
      if (i % STEPS_PER_YIELD === 0) yield;
    }
  }

  if (!formula.julia) {
    const [last, escaped] = yield* orbit(0n, 0n, re, im, 0);
    return { data, length: last + 1, last, critBase: 0, critLast: last, covered: escaped ? Infinity : last };
  }
  const cx = doubleToFixed(formula.c1, bits);
  const cy = doubleToFixed(formula.c2, bits);
  const [last, escaped] = yield* orbit(re, im, cx, cy, 0);
  const critBase = last + 1;
  const [critLast, critEscaped] = yield* orbit(0n, 0n, cx, cy, critBase);
  const covered = Math.min(escaped ? Infinity : last, critEscaped ? Infinity : critLast - critBase);
  return { data, length: critLast + 1, last, critBase, critLast, covered };
}

/** familyOrbitSteps run to completion. */
export function computeFamilyOrbit(re: bigint, im: bigint, bits: number, maxIterations: number, formula: OrbitFormula): FamilyOrbit {
  const steps = familyOrbitSteps(re, im, bits, maxIterations, formula);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
