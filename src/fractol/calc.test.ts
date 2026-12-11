import { describe, expect, it } from 'vitest';
import { calculateFractalColor } from '../math/fractal';
import { bailoutSq, loopRelation, makeCalc, toPaletteIndex } from './calc';
import { powInti, type Complex } from './complex';
import { ORIGINAL_FORMULA, type Formula } from './types';

const JULIA = { julia: true, c1: -0.7, c2: 0.27015 } as const;
const OLD_JULIA = { ...JULIA, testAfter: true } as const;
const V2_LOG = { bailout: 'sq4', index: 'logt', logtColorint: 1 } as const;
const NEWTON = { kind: 'newton', newton: 'const', c1: -2.88, c2: -2.88 } as const;
const MAX_ITER = 37;
const CI = 17;

// Raw ints from the original C function bodies with glibc (GCC -O0 for fractol, -O2 for the others,
// no FMA). Each fixture has seven rows of eleven pixels, then the awkward points below. The logt
// tests give its arena zeroed padding after 6000; nonfinite table addresses cannot be read in C.
const GOLDEN: readonly { name: string; recipe: Partial<Formula>; raw: string }[] = [
  { name: 'fractol@c5c5c85 mandelbrot_log1125', recipe: { index: 'log1125' }, raw: `
    3 4 3 5 0 2 4 5 4 2 0
    4 5 0 3 1 6 10 5 1 5 2
    4 2 5 3 3 37 37 37 11 4 4
    5 6 9 37 37 37 37 37 37 1 0
    5 6 9 37 37 37 37 37 37 1 0
    4 2 5 3 3 37 37 37 11 4 4
    4 5 0 3 1 6 10 5 1 5 2
    2 37 5 5 -2 37 -2147483648 -2147483648 -2147483648
  ` },
  { name: 'fractol@d9c71d4 mandelbrot_log13', recipe: { index: 'log13' }, raw: `
    2 3 3 4 2 3 4 4 3 2 2
    2 3 2 3 3 5 10 6 3 4 2
    3 3 4 4 5 37 37 37 12 4 3
    3 5 8 37 37 37 37 37 37 3 2
    3 5 8 37 37 37 37 37 37 3 2
    3 3 4 4 5 37 37 37 12 4 3
    2 3 2 3 3 5 10 6 3 4 2
    3 37 3 3 0 37 -2147483648 -2147483648 -2147483648
  ` },
  { name: 'fractol@14a76fd julia_log13', recipe: { julia: true, testAfter: true, index: 'log13', c1: 0.285, c2: 0.01 }, raw: `
    -1 0 0 0 2 2 3 1 2 1 1
    0 0 0 2 1 37 17 37 23 4 1
    0 0 1 1 4 37 37 20 18 21 2
    0 0 1 2 4 37 35 17 15 29 2
    0 0 1 2 4 37 16 37 37 22 2
    0 0 1 1 6 21 18 20 33 23 2
    0 0 0 2 1 20 37 34 22 4 1
    2 20 0 0 -3 20 37 37 37
  ` },
  { name: 'fractol@6afe367 mandelbrot_logCosInt', recipe: { index: 'logCosInt' }, raw: `
    1 1 2 2 4 4 3 2 2 3 3
    1 2 4 4 5 4 9 7 5 2 3
    1 4 3 6 7 37 37 37 13 3 2
    1 4 7 37 37 37 37 37 37 5 4
    1 4 7 37 37 37 37 37 37 5 4
    1 4 3 6 7 37 37 37 13 3 2
    1 2 4 4 5 4 9 7 5 2 3
    4 37 1 1 2 37 -2147483648 -2147483648 -2147483648
  ` },
  { name: 'fractol@6afe367 julia_logCosInt', recipe: { ...OLD_JULIA, index: 'logCosInt' }, raw: `
    1 1 1 1 1 0 0 0 0 0 0
    1 1 1 0 2 2 3 4 3 1 2
    1 1 0 2 3 2 8 37 37 4 5
    1 0 1 4 37 37 15 37 37 37 37
    1 0 17 37 37 37 37 37 18 37 37
    1 0 1 4 4 8 15 37 3 2 1
    1 1 0 2 1 3 2 2 1 2 0
    0 37 1 1 2 37 37 37 37
  ` },
  { name: 'fractol@57feb0f mandelbrot_logLogI', recipe: { index: 'logLogI' }, raw: `
    -2147483648 -2147483648 1 1 3 3 3 1 1 1 1
    -2147483648 1 3 3 4 4 10 7 4 1 1
    -2147483648 3 3 5 7 37 37 37 13 3 1
    -2147483648 4 8 37 37 37 37 37 37 4 3
    -2147483648 4 8 37 37 37 37 37 37 4 3
    -2147483648 3 3 5 7 37 37 37 13 3 1
    -2147483648 1 3 3 4 4 10 7 4 1 1
    3 37 -2147483648 -2147483648 -2147483648 37 -2147483648 -2147483648 -2147483648
  ` },
  { name: 'fractol@57feb0f burningship_iter', recipe: { startAtC: true, burn: true }, raw: `
    1 1 1 1 2 2 2 2 3 20 8
    1 1 2 3 20 37 37 37 37 8 3
    1 2 2 37 37 37 37 37 37 3 2
    1 3 23 37 37 37 37 37 7 3 2
    1 2 3 4 6 7 23 37 37 3 2
    1 1 1 2 2 2 3 5 5 2 1
    1 1 1 1 1 1 2 2 2 1 1
    37 37 1 1 1 37 1 1 1
  ` },
  { name: 'fractol@f428fce burningship_logCosInt', recipe: { startAtC: true, burn: true, index: 'logCosInt' }, raw: `
    2 2 1 1 2 3 2 2 3 20 8
    2 1 3 3 20 37 37 37 37 9 4
    1 3 2 37 37 37 37 37 37 3 3
    1 3 23 37 37 37 37 37 7 4 3
    1 2 4 4 7 8 24 37 37 4 3
    2 1 1 3 3 2 3 6 6 2 1
    2 2 2 2 1 1 3 2 2 1 2
    37 37 2 2 3 37 -2147483648 -2147483648 -2147483648
  ` },
  { name: 'fractol@4c565de mandelbrot_pow_c', recipe: { power: 3, index: 'logCosInt' }, raw: `
    1 1 3 3 3 4 8 4 5 2 3
    1 3 3 3 2 3 25 37 7 4 2
    1 3 3 3 4 37 37 37 37 7 2
    1 3 3 2 4 37 37 37 37 4 4
    1 3 3 2 4 37 37 37 37 4 4
    1 3 3 3 4 37 37 37 37 7 2
    1 3 3 3 2 3 25 37 7 4 2
    3 37 1 1 2 37 -2147483648 -2147483648 -2147483648
  ` },
  { name: 'fractol@4c565de julia_pow_c', recipe: { ...OLD_JULIA, power: 3, index: 'logCosInt' }, raw: `
    2 2 1 1 0 0 0 0 1 1 1
    2 1 1 0 3 6 6 3 2 3 0
    2 1 1 2 6 5 8 4 3 3 4
    2 1 1 0 1 2 4 4 4 3 5
    2 1 1 0 2 4 3 4 5 15 3
    2 1 1 0 2 10 5 2 3 1 2
    2 1 1 1 2 4 6 6 2 0 1
    0 4 1 1 3 4 37 37 37
  ` },
  { name: 'fractol@4c565de burningship_pow_c_no_burn', recipe: { startAtC: true, power: 3, index: 'logCosInt' }, raw: `
    3 3 2 2 2 3 7 3 4 1 2
    3 2 2 2 1 2 24 37 6 3 1
    3 2 2 2 3 37 37 37 37 6 1
    3 2 2 1 3 37 37 37 37 3 3
    3 2 2 1 3 37 37 37 37 3 3
    3 2 2 2 3 37 37 37 37 6 1
    3 2 2 2 1 2 24 37 6 3 1
    2 37 3 3 4 37 -2147483648 -2147483648 -2147483648
  ` },
  { name: 'fractol-V2@ef3c1c5 mandelbrot_logCos', recipe: { power: 3, op: 'squarings', bailout: 'sq4', index: 'logCos' }, raw: `
    3 3 7 7 6 6 5 4 4 4 6
    3 7 6 6 5 4 7 6 37 10 4
    3 7 6 4 6 6 25 37 37 8 8
    2 6 4 10 10 37 37 37 37 37 8
    2 6 4 10 10 37 37 37 37 37 8
    3 7 6 4 6 6 25 37 37 8 8
    3 7 6 6 5 4 7 6 37 10 4
    6 37 2 2 5 37 -2147483648 -2147483648 -2147483648
  ` },
  { name: 'fractol-V2@547400d mandelbrot_logt_squarings', recipe: { ...V2_LOG, power: 3, op: 'squarings' }, raw: `
    -2 -2 2 2 2 2 2 2 -1 2 2
    -2 2 2 2 2 -1 3 0 37 6 -1
    -2 2 2 -1 3 0 22 37 37 5 3
    -2 2 2 5 7 37 37 37 37 37 3
    -2 2 2 5 7 37 37 37 37 37 3
    -2 2 2 -1 3 0 22 37 37 5 3
    -2 2 2 2 2 -1 3 0 37 6 -1
    2 37 -2 -2 1 37
  ` },
  { name: 'fractol-V2@29e33a5 mandelbrot_logt_live', recipe: { ...V2_LOG, power: 3 }, raw: `
    -2 -2 2 2 2 3 7 4 4 -1 2
    -2 2 2 2 -1 0 24 37 5 3 2
    -2 2 2 2 3 37 37 37 37 3 -1
    -2 2 2 2 3 37 37 37 37 0 3
    -2 2 2 2 3 37 37 37 37 0 3
    -2 2 2 2 3 37 37 37 37 3 -1
    -2 2 2 2 -1 0 24 37 5 3 2
    2 37 -2 -2 1 37
  ` },
  { name: 'fractol-V2@de579c8 julia_square', recipe: { ...V2_LOG, ...JULIA, power: 3, op: 'square', cosColorint: 1 }, raw: `
    1 1 1 1 1 1 0 0 0 0 1
    1 1 1 0 2 2 3 3 3 0 2
    1 1 0 2 3 1 9 37 37 5 4
    1 0 0 4 37 37 15 37 37 37 37
    1 0 17 37 37 37 37 37 18 37 37
    1 1 2 4 5 8 15 37 2 3 0
    1 1 0 2 2 3 1 1 0 2 0
    0 37 1 1 1 37
  ` },
  { name: 'fractol-V2@cbe574f mandelbrot_burn_modf', recipe: { ...V2_LOG, power: 3, burn: true, bailout: 'modf', modf: 40, cosColorint: 1 }, raw: `
    0 2 2 2 2 2 2 2 2 2 2
    0 2 2 2 0 3 3 3 3 8 5
    2 2 2 3 4 37 37 6 7 12 4
    2 2 3 3 37 37 37 37 37 4 3
    2 2 3 4 6 8 37 37 37 2 3
    2 2 2 2 3 1 6 37 37 4 3
    0 2 2 2 2 3 5 37 37 3 2
    2 37 2 2 1 37
  ` },
  { name: 'fractol-V2@d016cb1 mandelbrot_sq4_frozen', recipe: { ...V2_LOG, power: 3, burn: true, modf: 40, cosColorint: 1 }, raw: `
    0 0 2 2 2 2 2 2 2 2 2
    0 2 2 2 0 3 3 3 3 8 5
    0 2 2 3 4 37 37 3 7 12 4
    0 2 3 3 37 37 37 37 37 4 3
    0 2 3 4 6 8 37 37 37 2 3
    0 2 2 2 3 1 6 37 37 4 0
    0 2 2 2 2 3 5 37 37 3 2
    2 37 0 0 1 37
  ` },
  { name: 'fractol-V2@e69ee8c julia_product', recipe: { ...V2_LOG, ...JULIA, power: 3, burn: true, cosColorint: 7, logtColorint: 7 }, raw: `
    1 1 1 1 1 1 0 2 1 1 1
    1 1 1 1 1 2 3 3 2 0 1
    1 1 1 0 2 3 10 4 4 2 2
    1 1 0 0 10 4 4 2 4 4 11
    1 1 0 0 10 4 4 2 4 4 11
    1 1 1 0 2 3 10 4 4 2 2
    1 1 1 1 1 2 3 3 2 0 1
    1 2 1 1 1 2
  ` },
  { name: 'fractol-V2@1b67bfc mandelbrot_plus', recipe: { ...V2_LOG, op: 'plus', cosColorint: 7, logtColorint: 7 }, raw: `
    0 0 2 0 1 4 3 0 2 2 2
    0 2 0 3 37 8 4 3 0 2 2
    0 3 37 37 37 37 12 2 3 3 2
    0 37 37 37 37 37 37 37 5 1 3
    0 37 37 37 37 37 37 37 5 1 3
    0 3 37 37 37 37 12 2 3 3 2
    0 2 0 3 37 8 4 3 0 2 2
    37 37 0 0 1 37
  ` },
  { name: 'fractol-V2@c36cd2b mandelbrot_fixed_power', recipe: { power: 3, burn: true, op: 'product2', bailout: 'sq3' }, raw: `
    1 1 1 2 2 2 2 2 4 20 7
    1 1 3 3 21 37 37 37 37 9 4
    1 1 3 37 37 37 37 37 37 4 3
    1 4 24 37 37 37 37 37 8 3 2
    1 3 3 5 6 7 23 37 37 3 2
    1 1 2 2 3 3 4 6 5 3 2
    1 1 2 2 2 2 3 3 3 2 2
    37 37 1 1 1 37 1 1 1
  ` },
  { name: 'fractol-V2@baa4736 mandelbrot_sq3', recipe: { power: 3, burn: true, bailout: 'sq3' }, raw: `
    1 1 1 2 2 2 2 2 2 2 2
    1 1 2 2 2 2 3 3 3 7 4
    1 1 2 3 6 37 37 5 9 12 4
    1 2 3 5 37 37 37 37 37 4 2
    1 2 2 4 6 8 37 37 37 4 2
    1 1 2 2 2 3 6 37 37 6 2
    1 1 2 2 2 2 4 37 37 3 2
    2 37 1 1 1 37 1 1 1
  ` },
  { name: 'fractol-V2@1b67bfc custom_linear', recipe: { ...NEWTON, newton: 'linear', power: 5, burn: true, precision: 1e-26 }, raw: `
    0 4 3 3 3 3 4 6 7 8 8
    0 4 3 2 2 3 5 8 15 0 0
    6 4 3 3 3 3 4 0 9 12 14
    7 5 4 0 5 4 4 5 7 13 11
    0 6 6 7 9 7 5 5 6 7 0
    0 9 7 8 16 11 9 7 6 7 7
    0 0 9 9 25 14 11 9 7 7 8
    0 5 15 15 0 5 0 0 0
  ` },
  { name: 'fractol-V2@baa4736 custom_const', recipe: { ...NEWTON, power: 3 }, raw: `
    9 6 10 12 11 10 14 7 6 6 6
    13 14 16 14 14 9 7 6 5 5 5
    6 7 8 15 9 13 7 5 4 4 5
    5 6 7 8 6 12 7 6 5 5 5
    4 5 6 9 12 15 8 7 6 6 6
    5 5 6 8 12 9 10 7 7 6 6
    6 6 7 8 15 8 8 9 7 7 7
    0 6 6 6 9 6 0 0 0
  ` },
  { name: 'fractol-V2@1b67bfc custom_rht', recipe: { ...NEWTON, newton: 'rht', power: 5, precision: 1e-26 }, raw: `
    37 37 37 37 37 37 37 37 37 37 37
    37 37 37 37 37 37 37 37 37 37 37
    37 37 37 37 37 37 37 37 37 37 37
    37 37 37 37 37 37 37 37 37 37 37
    37 37 37 37 33 34 37 37 37 37 37
    37 37 37 37 33 35 36 37 37 37 37
    37 37 37 35 34 35 36 37 37 37 37
    0 37 37 37 37 37 37 37 37
  ` },
  { name: 'fractolhome@6fdcab5 mandelbrot_square', recipe: { ...V2_LOG, power: 5, burn: true, op: 'square', cosColorint: 7, logtColorint: 7 }, raw: `
    0 0 2 0 3 3 3 0 0 2 2
    0 0 3 3 4 2 9 6 4 0 2
    0 3 1 5 6 37 37 37 12 3 0
    0 2 5 37 37 37 37 37 37 4 3
    0 2 5 37 37 37 37 37 37 4 3
    0 3 1 5 6 37 37 37 12 3 0
    0 0 3 3 4 2 9 6 4 0 2
    3 37 0 0 1 37
  ` },
  { name: 'simple_fractol@d3695e5 mandelbrot_product2', recipe: { power: 3, burn: true, op: 'product2', bailout: 'sq3' }, raw: `
    1 1 1 2 2 2 2 2 4 20 7
    1 1 3 3 21 37 37 37 37 9 4
    1 1 3 37 37 37 37 37 37 4 3
    1 4 24 37 37 37 37 37 8 3 2
    1 3 3 5 6 7 23 37 37 3 2
    1 1 2 2 3 3 4 6 5 3 2
    1 1 2 2 2 2 3 3 3 2 2
    37 37 1 1 1 37 1 1 1
  ` },
  { name: 'simple_fractol@d3695e5 julia_product', recipe: { ...JULIA, power: 3, burn: true, bailout: 'sq3' }, raw: `
    1 1 1 1 1 1 1 1 1 1 1
    1 1 1 1 1 1 2 3 2 1 1
    1 1 1 1 2 2 9 6 4 2 2
    1 1 1 2 10 4 4 4 4 4 13
    1 1 1 2 10 4 4 4 4 4 13
    1 1 1 1 2 2 9 6 4 2 2
    1 1 1 1 1 1 2 3 2 1 1
    1 4 1 1 1 4 1 1 1
  ` },
];

const AWKWARD = [
  [-1, -1], [0, 0], [2, 0], [2, 2 ** -25], [4.25, -3.125], [-0, 0], [NaN, 0], [0, NaN], [Infinity, 0],
] as const;

function formula(recipe: Partial<Formula>): Formula {
  return { ...ORIGINAL_FORMULA, ...recipe };
}

// The C printed raw ints even if an index would have been outside its palette, e.g. INT_MIN on
// cvttsd2si after log(log(1)). Clamp those samples before comparing to the safe public Calc contract.
function paletteIndex(c: number): number {
  return c < 0 ? 0 : c > MAX_ITER ? MAX_ITER : c;
}

describe('original C calc grids', () => {
  it.each(GOLDEN)('$name', ({ recipe, raw }) => {
    const calc = makeCalc(formula(recipe), MAX_ITER, CI);
    const grid = raw.trim().split(/\s+/).map(Number);
    const actual: number[] = [];
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 11; x++) actual.push(calc(-2 + (x / 11) * 3.25, -1.25 + (y / 7) * 2.5, 0));
    }
    for (const [x, y] of AWKWARD.slice(0, recipe.index === 'logt' ? 6 : 9)) actual.push(calc(x, y, 0));
    expect(actual).toEqual(grid.map(paletteIndex));
  });
});

describe('loop shapes and undefined palette reads', () => {
  function standard(z: number, c: number, n: number, canStep = (r: number) => r * r < 4): number {
    let i = 0;
    while (i < n && canStep(z)) {
      z = z * z + c;
      i++;
    }
    return i;
  }

  it('forces the first step before testing even when z0 is c outside the set', () => {
    const f = formula({ startAtC: true });
    const c = 2;
    const n = 12;
    expect(loopRelation(f)).toEqual({ start: 'c', offset: 1, boundSq: 4 });
    const count = makeCalc(f, n, CI)(c, 0, 0);
    expect(count).toBe(1 + standard(c * c + c, c, n - 1));
    expect(count).not.toBe(standard(0, c, n + 1) - 1);
    expect(makeCalc(f, n, CI)(0.625, 0, 0)).toBe(standard(0, 0.625, n + 1) - 1);
  });

  it('uses the post-step predicate for Julia including equality and NaN', () => {
    const f = formula({ julia: true, testAfter: true, c1: 2 });
    const calc = makeCalc(f, 12, CI);
    expect(loopRelation(f)).toEqual({ start: 'pixel', offset: 0, boundSq: 4 });
    expect(calc(0, 0, 0)).toBe(standard(2, 2, 12, r => !(r * r > 4)));
    expect(calc(0, 0, 0)).toBe(1); // The first step reaches the bailout exactly, then the next escapes.
    expect(calc(NaN, 0, 0)).toBe(12);
    expect(makeCalc({ ...f, testAfter: false }, 12, CI)(NaN, 0, 0)).toBe(1);
  });

  it('rounds sqrt(4 + 2^-50) down to 2 for the C abs2 test but not for sq4', () => {
    const f = formula({ julia: true, testAfter: true, c1: 2, c2: 2 ** -25 });
    expect(makeCalc(f, 12, CI)(0, 0, 0)).toBe(1);
    expect(makeCalc({ ...f, bailout: 'sq4' }, 12, CI)(0, 0, 0)).toBe(0);
  });

  it('uses the squared bailout of each C variant', () => {
    expect(bailoutSq(formula({ bailout: 'abs2' }))).toBe(4);
    expect(bailoutSq(formula({ bailout: 'sq4' }))).toBe(4);
    expect(bailoutSq(formula({ bailout: 'sq3' }))).toBe(3);
    expect(bailoutSq(formula({ bailout: 'modf', modf: -12 }))).toBe(2);
    expect(bailoutSq(formula({ bailout: 'modf', modf: 40 }))).toBe(4.6);
    expect(makeCalc(formula({ bailout: 'modf', modf: -12 }), 7, CI)(1.5, 0, 0)).toBe(1);
    expect(makeCalc(formula({ bailout: 'modf', modf: 40 }), 7, CI)(1.5, 0, 0)).toBe(2);
  });

  it('only reads allocated logt entries, including a fractional offset that truncates to 6000', () => {
    const calc = makeCalc(formula({ ...V2_LOG, cosColorint: 7, logtColorint: 7 }), 20, CI);
    expect(calc(Math.sqrt(6.0005), 0, 0)).toBe(0);
    expect(calc(Math.sqrt(6.0015), 0, 0)).toBe(1);
    expect(calc(NaN, 0, 0)).toBe(1);
    expect(calc(Infinity, 0, 0)).toBe(1);
  });

  it('makes a negative, overflowing or unconvertible C palette index safe', () => {
    for (const v of [NaN, -Infinity, Infinity, -2147483648, -0.9, 0.999, 2147483648]) {
      expect(toPaletteIndex(v, 20)).toBe(0);
    }
    expect(toPaletteIndex(2.99, 20)).toBe(2);
    expect(toPaletteIndex(21.3, 20)).toBe(20);
    expect(toPaletteIndex(2147483647.9, 20)).toBe(20);
    expect(makeCalc(formula({ index: 'logLogI' }), -10, CI)(-2, 0, 0)).toBe(0);
  });

  it('lets a singular Newton step fail to converge (or stop on an already-small residual)', () => {
    const f = formula({ kind: 'newton', newton: 'rht' });
    expect(makeCalc(f, 9, CI)(-1, -1, 0)).toBe(0); // f and f' are both zero before the step.
    const singular = formula({ kind: 'newton', newton: 'rht', power: 0 });
    expect(makeCalc(singular, 9, CI)(0, 0, 0)).toBe(9); // Nonzero residual divided by zero.
    expect(makeCalc({ ...singular, newton: 'const' }, 9, CI)(0, 0, 0)).toBe(0);
  });

  it('runs the unused pow_inti as written, with its updated real part in the imaginary step', () => {
    const f = formula({ op: 'inti', julia: true, c1: 0.25, c2: -0.125 });
    const calc = makeCalc(f, 11, CI);
    for (const [re, img] of [[-1.6, -0.4], [0.2, 0.6], [0.8, -0.75]] as const) {
      let z: Complex = { re, img };
      let i = 0;
      do {
        const p = powInti(z);
        z = { re: p.re + f.c1, img: p.img + f.c2 };
        i++;
      } while (i < 11 && Math.hypot(z.re, z.img) < 2);
      expect(calc(re, img, 0)).toBe(i);
    }
  });

  it('has a half-pixel inclusive stroke for Koch and returns zero when no iterations are allowed', () => {
    const f = formula({ kind: 'koch', kochDepth: 0 });
    const calc = makeCalc(f, 1, CI);
    expect(calc(550, 313, 2)).toBe(1);
    expect(calc(550, 313.001, 2)).toBe(0);
    expect(makeCalc(f, 0, CI)(550, 312, 2)).toBe(0);
  });

  it('reproduces the original app grayscale after mapping the inside count back to zero', () => {
    const calc = makeCalc(ORIGINAL_FORMULA, MAX_ITER, CI);
    for (let y = 0; y < 13; y++) {
      for (let x = 0; x < 17; x++) {
        const re = -2 + (x / 17) * 3.25;
        const im = -1.25 + (y / 13) * 2.5;
        const m = calc(re, im, 0);
        expect(m === MAX_ITER ? 0 : m / MAX_ITER).toBe(calculateFractalColor(re, im, MAX_ITER));
      }
    }
  });
});
