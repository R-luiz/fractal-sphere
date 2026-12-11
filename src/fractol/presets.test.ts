import { describe, expect, it } from 'vitest';
import { makeCalc } from './calc';
import { COLOR_PROGRAMS } from './colors';
import { autoMaxIter } from './navigation';
import { PRESETS } from './presets';

function preset(id: string) {
  const p = PRESETS.find(entry => entry.id === id);
  if (!p) throw new Error(`Missing historical preset: ${id}`);
  return p;
}

describe('historical startup views', () => {
  it('preserves the transition from zoom-driven iterations to uninitialized and then fixed counts', () => {
    const first = preset('fractol-c5c5c85-mandelbrot');
    expect(first).toMatchObject({ source: 'fractol@c5c5c85', width: 600, height: 400, maxIter: 50, formula: { index: 'log1125' } });
    const julia = preset('fractol-94930a7-julia');
    expect(julia).toMatchObject({ width: 600, height: 600, maxIter: 95,
      formula: { julia: true, testAfter: true, c1: -0.7, c2: 0.27015, index: 'log13' } });
    expect(autoMaxIter(julia.nav.auto, -1)).toBe(93);
    const old = preset('fractol-57feb0f-mandelbrot');
    expect(makeCalc(old.formula, old.maxIter, 1)(0, 0, 0)).toBe(0);
    const f428fce = preset('fractol-f428fce-mandelbrot');
    expect(makeCalc(f428fce.formula, f428fce.maxIter, 1)(0, 0, 0)).toBe(20);
  });

  it('retains the smaller viewports introduced before the first Burning Ship', () => {
    expect(preset('fractol-6afe367-mandelbrot')).toMatchObject({ width: 900, height: 600 });
    expect(preset('fractol-ab2bb17-mandelbrot')).toMatchObject({ width: 600, height: 400, maxIter: 47 });
    expect(preset('fractol-8b40def-julia')).toMatchObject({ width: 500, height: 500, maxIter: 95 });
  });

  it('keeps historically different ship starts and does not accidentally fix the original simple port', () => {
    const old = preset('fractol-f428fce-burningship');
    expect(old).toMatchObject({ maxIter: 0, formula: { burn: true, startAtC: true } });
    const head = preset('fractol-4c565de-burningship');
    expect(head).toMatchObject({ maxIter: 10, formula: { burn: false, startAtC: true } });
    const broken = preset('simple_fractol-3705ef2-burningship');
    const fixed = preset('simple_fractol-86d4a73-burningship');
    expect(makeCalc(broken.formula, broken.maxIter, 7)(-1, -0.5, 0)).toBeLessThan(80);
    expect(makeCalc(fixed.formula, fixed.maxIter, 7)(-1, -0.5, 0)).toBe(80);
  });

  it('retains the startup V2 and home differences rather than treating every Mandelbrot menu entry alike', () => {
    const linear = preset('fractol-v2-1b67bfc-newton');
    expect(linear).toMatchObject({ width: 2850, height: 2850, formula: {
      kind: 'newton', newton: 'linear', c1: -2.88, c2: -2.88, precision: 1e-26, power: 5, burn: true,
    } });
    expect(preset('fractol-v2-1b67bfc-julia')).toMatchObject({ width: 2850, height: 2850, formula: {
      kind: 'escape', julia: true, c1: 0, c2: 0, precision: 1e-26, power: 2, burn: true,
    } });
    const sq3 = preset('fractol-v2-c36cd2b-mandelbrot');
    expect(sq3).toMatchObject({ width: 600, height: 450, view: { xmin: -2.2, xmax: 1.2, ymin: -1.2, ymax: 1.2 },
      formula: { kind: 'escape', op: 'product2', bailout: 'sq3', index: 'iter' } });
    expect(preset('fractol-v2-c36cd2b-newton')).toMatchObject({ width: 600, height: 450, formula: {
      kind: 'newton', newton: 'linear', power: 2, burn: false, precision: 1e-25,
    } });
    const later = preset('fractol-v2-baa4736-newton');
    expect(later).toMatchObject({ width: 800, height: 600, formula: { kind: 'newton', newton: 'const' } });
    const home = preset('fractolhome-6fdcab5-mandelbrot');
    expect(home).toMatchObject({ width: 500, height: 375,
      formula: { kind: 'escape', op: 'square', power: 5, burn: true, cosColorint: 7, index: 'logt' } });
    const homeJulia = preset('fractolhome-6fdcab5-julia');
    expect(homeJulia).toMatchObject({ width: 2850, height: 2850, formula: { op: 'product', julia: true } });
  });

  it('pairs each selectable startup with valid palettes and a renderable rectangle', () => {
    // Duplicate IDs cause the menu to load the wrong preset; missing palette IDs break selection.
    const seen = new Set<string>();
    for (const p of PRESETS) {
      expect(seen.has(p.id), p.id).toBe(false);
      seen.add(p.id);
      const colors = COLOR_PROGRAMS[p.colors];
      const calc = makeCalc(p.formula, p.maxIter, colors.colorint);
      const { xmin, xmax, ymin, ymax } = p.view;
      expect(xmax - xmin, p.id).toBeGreaterThan(0);
      expect(ymax - ymin, p.id).toBeGreaterThan(0);
      expect(Math.min(p.width, p.height), p.id).toBeGreaterThan(0);
      const m = calc((xmin + xmax) / 2, (ymin + ymax) / 2, (xmax - xmin) / p.width);
      expect(Number.isInteger(m) && m >= 0 && m <= p.maxIter, p.id).toBe(true);
    }
  });
});
