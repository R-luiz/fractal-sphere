// Reference implementation, in doubles, of the pixel functions of the fractol programs: the value each
// calc function (mandelbrot_calc, julia_calc, burningship_calc, custom_calc) returned, which the C used
// as the index into its palette. Every other render path (float shader, deep shader, CPU) is checked
// against this. The arithmetic is the C's, in the C's order (see ./complex.ts for the literal helpers and
// the tests for the golden values produced by the original functions compiled with glibc).

import { kochDistance } from './koch';
import type { Bailout, Formula } from './types';

/** Palette index m for the point (re, im); `pixel` is the size of one pixel in the same units (Koch only). */
export type Calc = (re: number, im: number, pixel: number) => number;

/** log(1.125) as gcc folded it in fractol c5c5c85 / 14a76fd mandelbrot_calc (0x1.e27076e2af2e6p-4). */
export const LOG_1125 = 0.11778303565638346;
/** log(1.3) of fractol 14a76fd julia_calc (`log(1.30)`), d9c71d4 and 94930a7 (0x1.0ca937be1b9dcp-2). */
export const LOG_13 = 0.26236426446749106;
/** log(1.75) of fractol 57feb0f mandelbrot_calc (0x1.1e85f5e7040dp-1). */
export const LOG_175 = 0.5596157879354227;

/**
 * log(log(j)) for j = 0..6 as glibc returns it: the only values calc_log takes the log of, since its
 * argument is the integer division i / 1000 with i in 0..6000. j = 0 gives NaN, j = 1 gives -Infinity.
 * (V8's Math.log differs from glibc in the last bit for j = 3, 5, 6.)
 */
const LOG_LOG = [NaN, -Infinity, -0.36651292058166435, 0.0940478276166991, 0.32663425997828094, 0.47588499532711054, 0.5831980807826592] as const;

/**
 * img.cos of fractol-V2 and fractolhome: log(1.4 - (0.75 + cos(colorint * 0.1) / 3)), always negative.
 * Math.log / Math.cos may differ from glibc in the last bit; that moves a palette index only when the
 * index value lies within about 1e-15 of an integer.
 */
export function cosDivisor(colorint: number): number {
  return Math.log(1.4 - (0.75 + Math.cos(colorint * 0.1) / 3));
}

/** The divisor of fractol's index 'logCosInt': log(1.4 - (0.75 + cos(colorint / 10) / 3)), colorint / 10 an int division. */
export function cosDivisorInt(colorint: number): number {
  return Math.log(1.4 - (0.75 + Math.cos(Math.trunc(colorint / 10)) / 3));
}

/**
 * The 6001 entries of calc_log's table logt[k] = 1 - log(log(k / 1000)) / cosTable take 7 values,
 * entry j = k / 1000 (integer division) of the array returned: logt[k] = logtTable(c)[Math.trunc(k / 1000)]
 * for 0 <= k <= 6000.
 */
export function logtTable(cosTable: number): Float64Array {
  const t = new Float64Array(LOG_LOG.length);
  for (let j = 0; j < LOG_LOG.length; j++) t[j] = 1 - (LOG_LOG[j] ?? NaN) / cosTable;
  return t;
}

/** The table of the indexes other than 'logt', never read. */
const NO_TABLE = new Float64Array(0);

const INT_RANGE = 2147483648;

/**
 * The C `return (double)` from an int function, then the palette read, as one rule:
 * the double is truncated like cvttsd2si, which gives INT_MIN for NaN, +-Infinity and anything outside
 * the int range; the C then read colorpalette[m] out of bounds. Here m < 0 (INT_MIN included) gives 0 and
 * m > maxIter gives maxIter, the last entry, which every palette treats as inside the set.
 */
export function toPaletteIndex(v: number, maxIter: number): number {
  return v >= 1 && v < INT_RANGE ? Math.min(Math.trunc(v), maxIter) : 0;
}

/**
 * The squared bailout T of an escape-time formula: the loop goes on while |z|^2 < T. For 'abs2' the C
 * tests sqrt(|z|^2) < 2, which is |z|^2 < 4 for every double (sqrt(4 - 2^-51) rounds below 2); julia_calc
 * stops on sqrt(|z|^2) > 2, which differs from |z|^2 > 4 at the single double 4 + 2^-50 (its sqrt rounds to 2).
 * 'modf' is the C's 2.6 + modf * 0.05, evaluated in doubles in that order.
 */
export function bailoutSq(f: Pick<Formula, 'bailout' | 'modf'>): number {
  return bailoutValue(f.bailout, f.modf, false);
}

/** The bound the C compares with: 2 against sqrt for 'abs2' when `sqrt`, else the squared bound. */
function bailoutValue(bailout: Bailout, modf: number, sqrt: boolean): number {
  switch (bailout) {
    case 'abs2':
      return sqrt ? 2 : 4;
    case 'sq4':
      return 4;
    case 'sq3':
      return 3;
    case 'modf':
      return 2.6 + modf * 0.05;
  }
}

/**
 * How the C escape loop of `f` relates to the standard loop that tests before each step:
 *   std(z, n) = { i = 0; while (i < n && |z|^2 < T) { z = F(z) + c; i++ } return i }   (T = bailoutSq(f))
 * Every C loop takes its first step without testing z0. With z1 = F(z0) + c and maxIter = N >= 1:
 *   - not testAfter: count = 1 + std(z1, N - 1);
 *   - testAfter:     count = std'(z1, N), std' going on while !(v > B): NaN and v == B do not stop it.
 * N <= 0 gives 0. Because F(0) = 0 for every PowerOp, z0 = 0 makes the first form std(0, N): the
 * Mandelbrot loops are the standard loop. With z0 = c (startAtC) it is std(0, N + 1) - 1 only when
 * |c|^2 < T; for |c|^2 >= T the C still counts its first step (count >= 1) where that formula gives 0.
 * Julia (z0 = pixel, not testAfter) is std(z0, N) only when |z0|^2 < T, for the same reason.
 */
export interface LoopRelation {
  /** z0 of the C loop: 0, the pixel (Julia, `c` then being c1 + i c2), or c (startAtC). */
  start: 'zero' | 'pixel' | 'c';
  /** 1: count = 1 + std(z1, N - 1); 0: count = std'(z1, N) (testAfter). */
  offset: 0 | 1;
  /** Squared bailout T (bailoutSq). */
  boundSq: number;
}

export function loopRelation(f: Formula): LoopRelation {
  return {
    start: f.julia ? 'pixel' : f.startAtC ? 'c' : 'zero',
    offset: f.testAfter ? 0 : 1,
    boundSq: bailoutSq(f),
  };
}

const OP_PRODUCT = 0;
const OP_SQUARINGS = 1;
const OP_INTI = 2;
const OP_PLUS = 3;
const OP_SQUARE = 4;

const IX_ITER = 0;
const IX_ABS = 1; // i + 1 - log(log(|z|)) / div
const IX_ABS_SQ = 2; // i + 1 - log(log(|z|^2)) / div
const IX_LOGLOGI = 3;
const IX_LOGT = 4;

/**
 * The C pixel function of `formula` for this max_iter and colorint (the current img.colorint, used by the
 * 'live' divisors), as one closure chosen once: no allocation per call.
 *
 * The result is an integer in [0, maxIter]. Rules where the C is undefined or crashes:
 * - maxIter <= 0 gives 0 (the C returned 0 for max_iter 0; a negative max_iter, reachable through fractol
 *   57feb0f's keypad or the auto formulas far zoomed out, read uninitialised or out-of-table values);
 * - an index double that is NaN, infinite, negative or outside the int range gives 0, above maxIter gives
 *   maxIter (toPaletteIndex);
 * - logt[k] with k = (int)(|z|^2 * 1000) outside 0..6000 reads 0, so m = i: past the table the arena held
 *   zeros or colour ints at startup (tiny doubles); k = INT_MIN (|z|^2 NaN) crashed the C.
 * - Newton division by zero propagates IEEE NaN, as the original binaries did. The loop can still
 *   stop on an already-small residual; otherwise it returns the polynomial's non-convergence value.
 * Newton never reaches custom_calc's last line (the logt return): the loop only breaks once |f|^2 < precision.
 */
export function makeCalc(formula: Formula, maxIter: number, colorint: number): Calc {
  if (maxIter <= 0) return () => 0;
  if (formula.kind === 'koch') {
    const depth = formula.kochDepth;
    return (re, im, pixel) => (kochDistance(re, im, depth) <= pixel / 2 ? 1 : 0);
  }
  return formula.kind === 'newton' ? makeNewton(formula, maxIter) : makeEscape(formula, maxIter, colorint);
}

function makeEscape(f: Formula, maxIter: number, colorint: number): Calc {
  const op =
    f.op === 'product' || f.op === 'product2'
      ? OP_PRODUCT
      : f.op === 'squarings'
        ? OP_SQUARINGS
        : f.op === 'inti'
          ? OP_INTI
          : f.op === 'plus'
            ? OP_PLUS
            : OP_SQUARE;
  const power = f.op === 'product2' ? 2 : f.power;
  const burn = f.burn && (op === OP_PRODUCT || op === OP_SQUARINGS);
  const julia = f.julia;
  const startAtC = f.startAtC;
  const c1 = f.c1;
  const c2 = f.c2;
  const testAfter = f.testAfter;
  const sqrtTest = f.bailout === 'abs2';
  const bound = bailoutValue(f.bailout, f.modf, sqrtTest);
  const cosColorint = f.cosColorint === 'live' ? colorint : f.cosColorint;

  let ix = IX_ITER;
  let div = 1;
  let table: Float64Array = NO_TABLE;
  switch (f.index) {
    case 'iter':
      break;
    case 'log1125':
      ix = IX_ABS;
      div = LOG_1125;
      break;
    case 'log13':
      ix = IX_ABS;
      div = LOG_13;
      break;
    case 'logCosInt':
      ix = IX_ABS;
      div = cosDivisorInt(cosColorint);
      break;
    case 'logLogI':
      ix = IX_LOGLOGI;
      div = LOG_175;
      break;
    case 'logCos':
      ix = IX_ABS_SQ;
      div = cosDivisor(cosColorint);
      break;
    case 'logt':
      ix = IX_LOGT;
      div = cosDivisor(cosColorint);
      table = logtTable(cosDivisor(f.logtColorint));
      break;
  }
  const logt = table;

  return (re, im) => {
    let zr: number;
    let zi: number;
    let cr: number;
    let ci: number;
    if (julia) {
      zr = re;
      zi = im;
      cr = c1;
      ci = c2;
    } else {
      cr = re;
      ci = im;
      zr = startAtC ? re : 0;
      zi = startAtC ? im : 0;
    }
    let i = 0;
    let mod = 0;
    while (i < maxIter) {
      // The loops other than julia_calc test the previous step here (mod = 0 before the first one).
      if (!testAfter && !(mod < bound)) break;
      let xr = zr;
      let xi = zi;
      switch (op) {
        case OP_PRODUCT: {
          if (burn) {
            xr = Math.abs(xr);
            xi = Math.abs(xi);
          }
          const r0 = xr;
          const i0 = xi;
          for (let p = power; p-- > 1; ) {
            const t = xr * r0 - xi * i0;
            xi = r0 * xi + i0 * xr;
            xr = t;
          }
          break;
        }
        case OP_SQUARINGS: {
          if (burn) {
            xr = Math.abs(xr);
            xi = Math.abs(xi);
          }
          for (let p = power; p-- > 1; ) {
            const t = xr * xr - xi * xi;
            xi = 2 * xr * xi;
            xr = t;
          }
          break;
        }
        case OP_INTI: {
          if (xr < 0) xr = -xr;
          if (xi < 0) xi = -xi;
          xr = xr * xr - xi * xi;
          xi = 2 * xr * xi;
          break;
        }
        case OP_PLUS: {
          const t = xr * xr + xi * xi;
          xi = 2 * xr * xi;
          xr = t;
          break;
        }
        default: {
          const t = xr * xr - xi * xi;
          xi = 2 * xr * xi;
          xr = t;
        }
      }
      zr = xr + cr;
      zi = xi + ci;
      mod = sqrtTest ? Math.sqrt(zr * zr + zi * zi) : zr * zr + zi * zi;
      if (testAfter && mod > bound) break;
      i++;
    }
    if (i === maxIter) return maxIter;
    switch (ix) {
      case IX_ITER:
        return i;
      case IX_ABS:
        return toPaletteIndex(i + 1 - Math.log(Math.log(Math.sqrt(zr * zr + zi * zi))) / div, maxIter);
      case IX_ABS_SQ:
        return toPaletteIndex(i + 1 - Math.log(Math.log(zr * zr + zi * zi)) / div, maxIter);
      case IX_LOGLOGI:
        return toPaletteIndex(i + Math.log(Math.log(i)) / div, maxIter);
      default: {
        const k = (zr * zr + zi * zi) * 1000;
        // (int)k in 0..6000 reads logt[(int)k], which is table entry (int)k / 1000.
        const entry = k >= 0 && k < 6001 ? (logt[Math.trunc(Math.trunc(k) / 1000)] ?? 0) : 0;
        return toPaletteIndex(i + entry / div, maxIter);
      }
    }
  };
}

const NEWTON_CONST = 0;
const NEWTON_LINEAR = 1;
const NEWTON_RHT = 2;

function makeNewton(f: Formula, maxIter: number): Calc {
  const poly = f.newton === 'const' ? NEWTON_CONST : f.newton === 'linear' ? NEWTON_LINEAR : NEWTON_RHT;
  const power = f.power;
  // `rht` takes |re|, |im| for z^p and z^(p-1) whatever img.burning_ship, and never for z^2.
  const burn = poly === NEWTON_RHT || f.burn;
  const c1 = f.c1;
  const c2 = f.c2;
  const precision = f.precision;
  const notConverged = poly === NEWTON_RHT ? maxIter : 0;

  return (re, im) => {
    // next_c = c + (1 + i)
    let zr = re + 1;
    let zi = im + 1;
    let i = 0;
    while (i < maxIter) {
      const br = burn ? Math.abs(zr) : zr;
      const bi = burn ? Math.abs(zi) : zi;
      // pow_i(z, p, burn) -> (ar, ai); pow_i(z, p - 1, burn) -> (dr0, di0), each from z0 = burned z.
      let ar = br;
      let ai = bi;
      for (let p = power; p-- > 1; ) {
        const t = ar * br - ai * bi;
        ai = br * ai + bi * ar;
        ar = t;
      }
      let dr0 = br;
      let di0 = bi;
      for (let p = power - 1; p-- > 1; ) {
        const t = dr0 * br - di0 * bi;
        di0 = br * di0 + bi * dr0;
        dr0 = t;
      }
      let fr: number;
      let fi: number;
      let dr: number;
      let di: number;
      if (poly === NEWTON_CONST) {
        fr = ar + c1;
        fi = ai + c2;
        dr = power * dr0;
        di = power * di0;
      } else if (poly === NEWTON_LINEAR) {
        fr = ar + c1 * zr;
        fi = ai + c2 * zi;
        dr = power * dr0 + c2;
        di = power * di0 + 0;
      } else {
        // pow_i(z, 2, 0) = (re re - im im, re im + im re), added before the (c1 re, c2 im) term.
        fr = ar + (zr * zr - zi * zi + c1 * zr);
        fi = ai + (zr * zi + zi * zr + c2 * zi);
        dr = power * dr0 + c1;
        di = power * di0 + c2;
      }
      const denom = dr * dr + di * di;
      const qr = (fr * dr + fi * di) / denom;
      const qi = (fi * dr - fr * di) / denom;
      zr = zr - qr;
      zi = zi - qi;
      if (fr * fr + fi * fi < precision) break;
      i++;
    }
    return i === maxIter ? notConverged : i;
  };
}
