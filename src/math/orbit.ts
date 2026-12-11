// Reference orbit of the deep render path: Z_0 = 0, Z_(n+1) = Z_n^2 + C, the original iteration,
// computed in BigInt fixed point at the precision of the zoom, then stored in float32 for the GPU.
import { bitLength, fixedToDouble } from './bigfixed';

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
