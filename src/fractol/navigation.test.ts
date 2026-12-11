import { describe, expect, it } from 'vitest';
import { applyKey, autoMaxIter, keysymOf, panStep, stepKochDepth, wheel, type KeyState } from './navigation';
import { ORIGINAL_FORMULA, type Formula, type KeyProfile } from './types';

const VIEW = { xmin: 0, xmax: 8, ymin: -4, ymax: 4 };
const BASE: KeyState = {
  formula: { ...ORIGINAL_FORMULA }, maxIter: 20, colorint: 7, zoom: 0, view: VIEW, width: 901, height: 600,
};

function press(profile: KeyProfile, key: string, state = BASE, code?: string) {
  return applyKey(profile, state, keysymOf(key, code)!);
}

function kp(profile: KeyProfile, code: 'NumpadAdd' | 'NumpadSubtract', maxIter: number) {
  return applyKey(profile, { ...BASE, maxIter }, keysymOf('', code)!).state;
}

describe('fractol wheel, pan and iteration rules', () => {
  it('updates v1 upper bounds using the newly written lower bounds in both directions', () => {
    expect(wheel('v1', VIEW, 0, 1, 0.25, 0.75, false)).toEqual({
      view: { xmin: 1, xmax: 5.375, ymin: -1, ymax: 3.375 }, zoom: 1,
    });
    expect(wheel('v1', VIEW, 0, -1, 0.25, 0.75, false)).toEqual({
      view: { xmin: -1, xmax: 11.375, ymin: -7, ymax: 5.375 }, zoom: -1,
    });
  });

  it('makes x2 zoom reversibly anchored and applies only the prescribed outwards floors', () => {
    const inner = wheel('x2floor', VIEW, 0, 1, 0.25, 0.75, false);
    expect(inner).toEqual({ view: { xmin: 1, xmax: 5, ymin: -1, ymax: 3 }, zoom: 1 });
    expect(wheel('x2floor', inner.view, inner.zoom, -1, 0.25, 0.75, false)).toEqual({ view: VIEW, zoom: 0 });
    expect(wheel('x2floor', VIEW, 0, -1, 0.25, 0.75, true)).toEqual({ view: VIEW, zoom: 0 });
    expect(wheel('x2', VIEW, 0, -1, 0.25, 0.75, false)).toEqual({
      view: { xmin: -2, xmax: 14, ymin: -10, ymax: 6 }, zoom: -1,
    });
    expect(wheel('v1floor', VIEW, 0, -1, 0.25, 0.75, false)).toEqual({ view: VIEW, zoom: 0 });
    expect(wheel('v1floor', VIEW, 0, -1, 0.25, 0.75, true).view).toEqual({
      xmin: -1, xmax: 11.375, ymin: -7, ymax: 5.375,
    });
  });

  it('pans y down in image coordinates, and keeps negative cosh zoom usable', () => {
    expect(panStep('cosh', 1)).toBeCloseTo(0.06480542736638855, 16);
    expect(press('fractol', 'ArrowUp', { ...BASE, zoom: -2 }).state.view).toEqual({ ...VIEW, ymin: -4.1, ymax: 3.9 });
    expect(press('v2', 'ArrowLeft', { ...BASE, zoom: 100 }).state.view).toEqual({ ...VIEW, xmin: -0.1, xmax: 7.9 });
    expect(press('app', 'ArrowDown').state.view).toEqual({ ...VIEW, ymin: -3.6, ymax: 4.4 });
  });

  it('truncates the historical auto formulas before or after adding the offset', () => {
    expect(autoMaxIter('m50', -1)).toBe(49);
    expect(autoMaxIter('m50b', -1)).toBe(48);
    expect(autoMaxIter('m47', -1)).toBe(44);
    expect(autoMaxIter('j95a', -1)).toBe(94);
    expect(autoMaxIter('j95b', -1)).toBe(93);
    expect(autoMaxIter('m50b', -100)).toBe(-80);
    expect(autoMaxIter('depth', 24)).toBeUndefined();
  });

  it('makes the Koch wheel a depth control with a floor at zero', () => {
    const formula = { ...ORIGINAL_FORMULA, kind: 'koch', kochDepth: 0 } as const;
    expect(stepKochDepth(formula, -1).kochDepth).toBe(0);
    expect(stepKochDepth(formula, 1).kochDepth).toBe(1);
  });
});

describe('key_hook and reboot profiles', () => {
  it('preserves the unbounded, clamped and asymmetric iteration steps', () => {
    expect(kp('fractol-c5c5c85', 'NumpadSubtract', 8).maxIter).toBe(8);
    expect(kp('fractol-57feb0f', 'NumpadSubtract', 8).maxIter).toBe(-2);
    expect(kp('fractol-f428fce', 'NumpadSubtract', 8).maxIter).toBe(1);
    expect(kp('fractol-22e6199', 'NumpadSubtract', 8).maxIter).toBe(3);
    expect(kp('simple', 'NumpadAdd', 189).maxIter).toBe(209);
    expect(kp('simple', 'NumpadAdd', 190).maxIter).toBe(190);
    expect(kp('simple', 'NumpadSubtract', 2).maxIter).toBe(1);
    expect(kp('v2-29e33a5', 'NumpadAdd', 8).maxIter).toBe(11);
    expect(kp('v2-29e33a5', 'NumpadSubtract', 8)).toMatchObject({ maxIter: 6, colorint: 7 });
    expect(kp('v2-cbe574f', 'NumpadSubtract', 2)).toMatchObject({ maxIter: 1, colorint: 6 });
    expect(press('app', '-').state.maxIter).toBe(-80);
  });

  it('lets early Space exceed max_iter and requests the rebuild even at later limits', () => {
    const state = { ...BASE, maxIter: 7 };
    expect(press('fractol-c5c5c85', ' ', state)).toMatchObject({ state: { colorint: 7 }, colors: null });
    expect(press('fractol-94930a7', ' ', state)).toMatchObject({ state: { colorint: 8 }, colors: 'space' });
    expect(press('fractol-8eb83e2', ' ', state)).toMatchObject({ state: { colorint: 7 }, colors: 'space' });
  });

  it('routes AZERTY aliases and preserves the differing meanings of e, w, x and Tab', () => {
    expect(press('fractol-6afe367', '"').state.formula.c1).toBe(0);
    expect(press('fractol', '"').state.formula.c1).toBe(0.04);
    expect(press('fractol', 'é').state.formula.c2).toBe(-0.04);
    expect(press('v2-29e33a5', "'").state.formula.c1).toBe(-0.04);
    expect(press('v2-cbe574f', 'e').state.formula).toMatchObject({ c1: -0.005, c2: 0 });
    expect(press('v2-d016cb1', 'e').state.formula).toMatchObject({ c1: 0, c2: -0.005 });
    expect(press('v2-d016cb1', 'w').state.formula).toMatchObject({ c1: 0, c2: 0.005, modf: -1 });
    expect(press('v2-cbe574f', 'Tab').state.formula).toMatchObject({ c1: 0, c2: 0.005 });
    expect(press('v2-d016cb1', 'Tab').state.formula).toMatchObject({ c1: 0.005, c2: 0.005 });
    expect(press('v2-cbe574f', 'x').state.formula.modf).toBe(1);
    expect(press('v2-d016cb1', 'x').state.formula.modf).toBe(0);
    expect(press('v2-d016cb1', 'x', { ...BASE, formula: { ...BASE.formula, modf: 200 } }).state.formula.modf).toBe(199);
    expect(press('v2-cbe574f', 'w', { ...BASE, formula: { ...BASE.formula, modf: -12 } }).state.formula.modf).toBe(-12);
  });

  it('routes keypad 4 and 5 by their X11 navigation keysyms rather than ordinary arrows/digits', () => {
    const state = { ...BASE, formula: { ...BASE.formula, precision: 0.25 } };
    expect(press('v2', 'ArrowLeft', state).state.formula.precision).toBe(0.25);
    expect(press('v2', 'ArrowLeft', state, 'Numpad4').state).toMatchObject({ formula: { precision: 250 }, view: VIEW });
    expect(press('v2', '4', state, 'Numpad4').state.formula.c2).toBe(0);
    expect(press('v2', 'Clear', state, 'Numpad5').state.formula.precision).toBe(0.000025);
    expect(press('v2-d016cb1', 'Clear', state, 'Numpad5').state.formula.precision).toBe(0.25);
  });

  it('limits only the relevant power keys and resets modf only where burning changes it', () => {
    const state = { ...BASE, formula: { ...BASE.formula, power: 9, modf: 3 } };
    expect(press('v2-cbe574f', 'p', state).state.formula.power).toBe(9);
    expect(press('v2', 'p', state).state.formula.power).toBe(10);
    expect(press('simple', 'b', state).state.formula).toMatchObject({ burn: true, modf: 3 });
    expect(press('v2', 'b', state).state.formula).toMatchObject({ burn: true, modf: 40 });
    expect(press('app', 'b', state).state.formula.burn).toBe(false);
  });

  it('reboots into the selected function, keeping burn and precision and resetting c only when entering Julia', () => {
    const formula: Formula = { ...ORIGINAL_FORMULA, kind: 'newton', c1: -2.88, c2: 0.5, burn: true, modf: 40, precision: 1e-26 };
    const state = { ...BASE, zoom: 4, maxIter: 56, formula };
    const into = press('v2', 'j', state);
    expect(into).toMatchObject({
      colors: 'reboot', state: {
        maxIter: 20, colorint: 0, zoom: 0, width: 800, height: 800,
        view: { xmin: -1, xmax: 1.2, ymin: -1.2, ymax: 1.2 },
        formula: { kind: 'escape', julia: true, op: 'product', bailout: 'sq4', index: 'logt',
          c1: 0, c2: 0, burn: true, power: 2, precision: 1e-26, modf: 0 },
      },
    });
    const changed = press('v2', 'z', into.state).state;
    expect(press('v2', 'j', changed).state).toMatchObject({
      formula: { kind: 'newton', newton: 'const', c1: 0.005, c2: 0 },
      view: { xmin: -1.8, xmax: 1.2, ymin: -1.8, ymax: 1.2 },
    });
    expect(press('v2-cbe574f', 'r', state).state).toMatchObject({ width: 1500, height: 1125, formula: { modf: 0 } });
    expect(press('v2-d016cb1', 'r', state).state).toMatchObject({ width: 1350, height: 1012 });
    expect(press('v2-1b67bfc', 'r', state).state).toMatchObject({ width: 2850, height: 2850 });
    expect(press('v2-c36cd2b', 'r', state).state).toMatchObject({ width: 600, height: 600 });
  });

  it('freezes Julia cos on the early reboot and leaves the later divisor untouched', () => {
    const state = { ...BASE, colorint: 10, formula: { ...BASE.formula, cosColorint: 1 } };
    expect(press('v2-29e33a5', 'j', state).state.formula).toMatchObject({ op: 'square', cosColorint: 3 });
    expect(press('v2-cbe574f', 'j', state).state.formula).toMatchObject({ op: 'product', cosColorint: 1 });
  });

  it('distinguishes BMP, the two FDF exports, diagnostics and the home resize step', () => {
    expect(press('v2-cbe574f', 's').effect).toBe('bmp');
    expect(press('v2-c36cd2b', 's').effect).toBe('fdf-color');
    expect(press('v2', 's').effect).toBe('fdf-calc');
    expect(press('v2', 'h').effect).toBe('print');
    expect(press('v2', 'v').effect).toBe('print-palette');
    expect(press('home', 's')).toMatchObject({ effect: 'resize', state: { width: 1081, height: 720, view: VIEW } });
    expect(press('simple', 'Escape').effect).toBe('escape');
  });
});
