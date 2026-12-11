import { describe, expect, it } from 'vitest';
import { makeCalc } from '../fractol/calc';
import { ORIGINAL_FORMULA, type Formula, type IndexFormula } from '../fractol/types';
import { writeFamilyIndex } from '../render/deepFamilyShader';
import { doubleToFixed } from './bigfixed';
import { compareView, juliaFixedPoint, misiurewiczPoint, mirrorPixel } from './deepFamily.testkit';
import { deepConfig } from './deepFormula';
import { computeFamilyOrbit } from './orbit';

// Newton seeds only: Mandelbrot z_(k+1) = z_k and Julia z_1 = z_0. Refining them in BigInt
// keeps the test view on structure at 1e-300 instead of zooming into a rounded double.
const families = [
  { power: 2, burn: false, k: 3, m: [-0.228155494, 1.115142508], c: [-0.8, 0.156], j: [1.527503119, -0.075912178] },
  { power: 2, burn: true, k: 2, m: [-1, -1], c: [-0.5, -0.5], j: [-0.769375998, 0.928070808] },
  { power: 3, burn: false, k: 2, m: [-0.340625019, 1.271229878], c: [0.285, 0.01], j: [0.803526905, -0.010674039] },
  { power: 3, burn: true, k: 2, m: [-0.866025404, -0.5], c: [0.285, 0.01], j: [-0.131491684, -1.030328023] },
  { power: 4, burn: false, k: 2, m: [0.793700526, -0.793700526], c: [-0.7, 0.27015], j: [-0.343675292, -1.019015171] },
  { power: 4, burn: true, k: 2, m: [1.019297541, -0.740563012], c: [-0.7, 0.27015], j: [0.269983687, -1.106751347] },
  { power: 5, burn: false, k: 2, m: [-0.762699561, 0.893006450], c: [0.285, 0.01], j: [-0.068793811, 1.009416824] },
  { power: 5, burn: true, k: 2, m: [-0.662926829, 0.912440502], c: [0.285, 0.01], j: [-0.769560921, -0.715197274] },
  { power: 8, burn: false, k: 2, m: [0.924902542, 0.266459832], c: [-0.8, 0.156], j: [-0.792676579, -0.531178278] },
  { power: 8, burn: true, k: 2, m: [1.041146140, -0.328272117], c: [-0.8, 0.156], j: [-0.562731975, 0.762717367] },
] as const;

const views = [[3, 192], [30, 320], [100, 640], [300, 1440]] as const;
const bailouts = ['abs2', 'sq4', 'sq3', 'modf'] as const;
const pointBits = 1216;

for (const { power, burn, k, m, c, j } of families) {
  describe(`deep P=${power}${burn ? ' folded' : ''}`, () => {
    it.each([false, true])('agrees with BigInt (Julia: %s)', (julia) => {
      const point = julia ? juliaFixedPoint(j, c, power, burn, pointBits) : misiurewiczPoint(m, k, power, burn, pointBits);
      const rows = [];
      for (const [depth, iterations] of views) {
        let agree = 0;
        let sensitive = 0;
        let unstable = 0;
        let wrong = 0;
        for (const bailout of bailouts) {
          const config = deepConfig({ ...ORIGINAL_FORMULA, power, burn, julia, c1: c[0], c2: c[1], bailout, modf: 7 })!;
          for (const sphere of [false, true]) {
            const report = compareView({ config, point, pointBits, depth, iterations, sphere, pixels: sphere ? 16 : 4, seed: 1 + power * 1009 + depth });
            agree += report.agree;
            sensitive += report.sensitive;
            unstable += report.unstable;
            wrong += report.wrong.length;
            expect(report.wrong, `10^-${depth} ${bailout} ${sphere ? 'sphere' : 'flat'}`).toEqual([]);
          }
        }
        rows.push({ depth, agree, sensitive, unstable, wrong });
      }
      if (import.meta.env.VITE_DEEP_VALIDATION_REPORT === '1') {
        console.info(JSON.stringify({ power, burn, julia, rows }));
      }
    });
  });
}

describe('deep formula selection', () => {
  it('maps the C power operations, fold, constants and squared bailout into one iteration', () => {
    const formula = { ...ORIGINAL_FORMULA, power: 4, burn: true, c1: -0.8, c2: 0.156, julia: true, bailout: 'sq3' } as const;
    const expected = { power: 4, burn: true, julia: true, c1: -0.8, c2: 0.156, bailout: 3 };
    expect(deepConfig(formula)).toEqual(expected);
    expect(deepConfig({ ...formula, op: 'squarings' })).toEqual({ ...expected, power: 8 });
    expect(deepConfig({ ...formula, op: 'product2' })).toEqual({ ...expected, power: 2 });
    expect(deepConfig({ ...formula, op: 'square' })).toEqual({ ...expected, power: 2, burn: false });
    expect(deepConfig({ ...formula, julia: false, startAtC: true, testAfter: true, index: 'logt', bailout: 'modf', modf: 7 }))
      .toEqual({ ...expected, julia: false, c1: 0, c2: 0, bailout: 2.95 });
  });

  it('does not claim non-family operations or bailouts outside the reference range', () => {
    expect(deepConfig({ ...ORIGINAL_FORMULA, kind: 'newton' })).toBeNull();
    expect(deepConfig({ ...ORIGINAL_FORMULA, kind: 'koch' })).toBeNull();
    expect(deepConfig({ ...ORIGINAL_FORMULA, op: 'inti' })).toBeNull();
    expect(deepConfig({ ...ORIGINAL_FORMULA, op: 'plus' })).toBeNull();
    expect(deepConfig({ ...ORIGINAL_FORMULA, power: 33 })).toBeNull();
    expect(deepConfig({ ...ORIGINAL_FORMULA, julia: true, c1: NaN })).toBeNull();
    expect(deepConfig({ ...ORIGINAL_FORMULA, bailout: 'modf', modf: 269 })).toBeNull();
  });

  it('takes the mandatory Julia step even if z0 is outside a tiny bailout', () => {
    const config = { power: 3, burn: true, julia: true, c1: 0, c2: 0, bailout: 2 ** -44 };
    const orbit = computeFamilyOrbit(0n, 0n, 128, 16, config);
    const frame = { config, orbit, spanExp: -22, iterations: 7 };
    expect(mirrorPixel(frame, 2, 0)).toEqual({ iterations: 7, escaped: false, value: 7 });
  });

  it('treats reaching the iteration cap as inside even if the last step reached the radius', () => {
    const config = { power: 2, burn: false, julia: true, c1: 1, c2: 0, bailout: null };
    const orbit = computeFamilyOrbit(0n, 0n, 64, 4, config);
    const frame = { config, orbit, spanExp: 0 };
    expect(mirrorPixel({ ...frame, iterations: 1 }, 1, 0)).toEqual({ iterations: 1, escaped: false, value: 1 });
    expect(mirrorPixel({ ...frame, iterations: 2 }, 1, 0)).toEqual({ iterations: 1, escaped: true, value: 1 });
    expect(mirrorPixel({ ...frame, iterations: 1, testAfter: true }, 2, 0)).toEqual({ iterations: 0, escaped: true, value: 0 });
  });
});

function indexedFrame(formula: Formula, iterations: number, colorint: number, re = 0, im = 0) {
  const config = deepConfig(formula)!;
  const orbit = computeFamilyOrbit(doubleToFixed(re, 96), doubleToFixed(im, 96), 96, iterations + 1, config);
  const index = { mode: 0, divisor: 1, logtOffsets: new Int32Array(5) };
  writeFamilyIndex(index, formula, colorint);
  return { config, orbit, iterations, index, spanExp: 0, startAtC: formula.startAtC, testAfter: formula.testAfter };
}

describe('fractol family palette indices', () => {
  const indices: IndexFormula[] = ['iter', 'log1125', 'log13', 'logCosInt', 'logLogI', 'logCos', 'logt'];
  const variants = [
    { bailout: 'sq4', cosColorint: 7 },
    { julia: true, c1: 0.285, c2: 0.01, testAfter: true },
    { startAtC: true, burn: true, bailout: 'modf', modf: 40 },
    { julia: true, c1: -0.8, c2: 0.156, power: 5, bailout: 'sq3', logtColorint: 1 },
  ] satisfies Partial<Formula>[];

  it.each(indices)('matches makeCalc for %s on Mandelbrot, Julia, folded and power-5 grids', (index) => {
    const maxIter = 29;
    const colorint = 12;
    const re = -0.3125;
    const im = 0.125;
    for (const variant of variants) {
      const formula: Formula = { ...ORIGINAL_FORMULA, ...variant, index };
      const frame = indexedFrame(formula, maxIter, colorint, re, im);
      const calc = makeCalc(formula, maxIter, colorint);
      let differences = 0;
      const w = 43;
      const h = 37;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const dx = Math.fround((x + 0.5) * 4.625 / w - 2.0625);
          const dy = Math.fround((y + 0.5) * 4.125 / h - 2.125);
          const actual = mirrorPixel(frame, dx, dy).value;
          const expected = calc(re + dx, im + dy, 0);
          if (actual === expected) continue;
          differences++;
          if (Math.abs(actual - expected) <= 1) continue;
          // A rounding-sensitive escape can jump across a logt bucket or an entire step.
          // Require such a result to be attained by makeCalc within one float32 step at this scale.
          const px = re + dx;
          const py = im + dy;
          const ulp = 2 ** (Math.floor(Math.log2(Math.max(Math.abs(px), Math.abs(py)))) - 23);
          let attainable = false;
          for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
            attainable ||= calc(px + i * ulp, py + j * ulp, 0) === actual;
          }
          expect(attainable, `(${px}, ${py}): ${actual} vs ${expected}; ${JSON.stringify(variant)}`).toBe(true);
        }
      }
      expect(differences / (w * h), JSON.stringify(variant)).toBeLessThan(0.01);
    }
  });

  it('lets a Julia orbit at the exact bailout continue only in test-after mode', () => {
    const f = { ...ORIGINAL_FORMULA, julia: true, c1: -2 };
    const pre = indexedFrame(f, 7, 7, 2);
    const post = indexedFrame({ ...f, testAfter: true }, 7, 7, 2);
    expect(mirrorPixel(pre, 0, 0).value).toBe(1);
    expect(mirrorPixel(post, 0, 0).value).toBe(7);
  });

  it('keeps the final logt bucket up to, but not including, k = 6001', () => {
    const f = { ...ORIGINAL_FORMULA, julia: true, index: 'logt', c1: Math.sqrt(6.0005) } as const;
    const g = { ...f, c1: Math.sqrt(6.0015) };
    expect(mirrorPixel(indexedFrame(f, 20, 7), 0, 0).value).toBe(0);
    expect(mirrorPixel(indexedFrame(g, 20, 7), 0, 0).value).toBe(1);
  });

  it.each([100, 100000])('matches the C log modulus after the first step of 32nd power from %d', (re) => {
    const f = { ...ORIGINAL_FORMULA, startAtC: true, power: 32, index: 'logCos' } as const;
    const expected = makeCalc(f, 20, 7)(re, 0, 0);
    expect(mirrorPixel(indexedFrame(f, 20, 7), re, 0).value).toBe(expected);
  });
});
