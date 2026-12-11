// Which formulas of src/fractol/types.ts the deep render path draws at any zoom, and the constants its
// reference orbits (./orbit.ts familyOrbitSteps), its fragment shader (src/render/deepFamilyShader.ts)
// and the tests that mirror that shader share. The family: z -> fold(z)^P + c, the escape-time loop of
// mandelbrot_calc / julia_calc (fractol, fractol-V2, simple_fractol, fractolhome) with pow_c / pow_i.
import type { Formula } from '../fractol/types';

/**
 * Largest P drawn: the shader's per-step quotient sum_j B^j A^(P-1-j) is computed in float32 with
 * |A| < 4 and |B| < 4 (the step only runs below the bailout), so it stays below 32 * 4^31 = 2^67.
 */
export const DEEP_MAX_POWER = 32;

/** The family reference orbits run until |Z|^2 >= this: above every bailout deepConfig accepts. */
export const FAMILY_ORBIT_ESCAPE = 16;

/**
 * A component of a family orbit entry below this magnitude is stored as a mantissa in [1, 2) and an
 * exponent, so its sign and size survive far below the float32 range (burning ship fold decisions).
 */
export const FAMILY_TINY_LIMIT = 2 ** -60;

/** z -> fold(z)^power + c, escape test, count: what the deep path iterates for a Formula. */
export interface DeepConfig {
  /** P, an integer in [2, DEEP_MAX_POWER]. */
  power: number;
  /** fold(z) = (|re|, |im|) before the power (img.burning_ship); identity otherwise. */
  burn: boolean;
  /** false: z0 = 0 and c = the pixel. true: z0 = the pixel and c = c1 + i c2. */
  julia: boolean;
  /** The Julia constant; 0 for the Mandelbrot type, where it plays no part. */
  c1: number;
  c2: number;
  /** The loop runs while |z|^2 < bailout; null: while length(z) < 2 (bailout 'abs2', module(z) < 2). */
  bailout: number | null;
}

/**
 * The deep path's iteration for `formula`, or null when the deep path does not draw it: kinds 'newton'
 * and 'koch', ops 'inti' and 'plus', P outside [2, DEEP_MAX_POWER], a squared bailout outside
 * (0, FAMILY_ORBIT_ESCAPE], or a Julia constant that is not finite. `startAtC`, `testAfter` and `index` (start,
 * loop shape and palette index) are not part of it: the count is the standard loop's
 * `while (|z|^2 < T && i < N) { z = F(z) + c; i++; }`.
 */
export function deepConfig(formula: Formula): DeepConfig | null {
  if (formula.kind !== 'escape') return null;
  const power = formulaPower(formula);
  if (power === null) return null;
  const bailout = bailoutSquared(formula);
  if (bailout !== null && !(bailout > 0 && bailout <= FAMILY_ORBIT_ESCAPE)) return null;
  const { julia } = formula;
  if (julia && !(Number.isFinite(formula.c1) && Number.isFinite(formula.c2))) return null;
  // 'square' is the inline z^2 of julia_calc / fractolhome, which never folds.
  const burn = formula.burn && formula.op !== 'square';
  return { power, burn, julia, c1: julia ? formula.c1 : 0, c2: julia ? formula.c2 : 0, bailout };
}

/**
 * P of z^P: pow_c / pow_i multiply z by itself (power - 1) times ('product': P = power; 'product2':
 * pow_i(z, 2, burn), P = 2), pow_i of fractol-V2 ef3c1c5 squares it (power - 1) times ('squarings':
 * P = 2^(power - 1)), the inline square ('square': P = 2). Null for 'inti' and 'plus' and for P
 * outside [2, DEEP_MAX_POWER] (power <= 1 leaves z unchanged: P = 1).
 */
function formulaPower(formula: Formula): number | null {
  let power: number;
  switch (formula.op) {
    case 'product':
      power = formula.power;
      break;
    case 'squarings':
      power = 2 ** (formula.power - 1);
      break;
    case 'product2':
    case 'square':
      return 2;
    case 'inti':
    case 'plus':
      return null;
  }
  return Number.isInteger(power) && power >= 2 && power <= DEEP_MAX_POWER ? power : null;
}

/** T of the test |z|^2 < T, as the C computes it in double; null for 'abs2' (module(z) < 2). */
function bailoutSquared(formula: Formula): number | null {
  switch (formula.bailout) {
    case 'abs2':
      return null;
    case 'sq4':
      return 4;
    case 'sq3':
      return 3;
    case 'modf':
      // fractol-V2 cbe574f mandelbrot_calc: mod_sq < 2.6 + img.modf * 0.05.
      return 2.6 + formula.modf * 0.05;
  }
}

/**
 * The shader's fast step computes the quotient sum_j B^j A^(P-1-j) and its product with delta in
 * plain float32 while |Z| >= this (A^(P-1) >= 2^-96 keeps 24 bits above the float32 range, and
 * 2^-60 keeps |Z|^2 normal), a power of two so the GLSL literal and the tests' mirror agree.
 */
export function fastStepThreshold(power: number): number {
  return 2 ** -Math.min(60, Math.floor(96 / (power - 1)));
}
