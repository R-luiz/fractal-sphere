// What the fractol programs (R-luiz/fractol, fractol-V2, simple_fractol, fractolhome) let the user
// change while they ran, as plain data: every render path (float shader, deep shader, CPU doubles)
// reads this and must agree with the reference implementation in ./calc.ts.

/**
 * 'escape': iterate z -> op(z) + c until z leaves the bailout (mandelbrot_calc, julia_calc, burningship_calc).
 * 'newton': Newton's method on a polynomial until |f(z)|^2 < precision (custom_calc of fractol-V2 1b67bfc on, fractolhome).
 * 'koch': the Koch curve on a triangle (fractol-V2 e69ee8c floc2.c).
 */
export type FormulaKind = 'escape' | 'newton' | 'koch';

/**
 * How z is raised to `power` in the escape loops. `burn` takes |re| and |im| first for 'product',
 * 'product2' and 'squarings' (pow_i of fractol-V2 cbe574f on); 'square' and 'plus' ignore it.
 * The Newton polynomials always use 'product' (pow_i), whatever `op` says.
 */
export type PowerOp =
  /**
   * z multiplied by itself (power - 1) times, z0 = z; z = z * z0: pow_c of fractol 4c565de, pow_i of fractol-V2
   * 29e33a5 on, simple_fractol and fractolhome. For power 2 it is fractol's pow_i = mult_c(z, z) bit for bit.
   */
  | 'product'
  /** pow_i(z, 2, burn) of simple_fractol and fractol-V2 c36cd2b mandelbrot_op: 'product' with the power fixed at 2, `power` ignored. */
  | 'product2'
  /** pow_i of fractol-V2 ef3c1c5 and 547400d: z squared (power - 1) times, that is z^(2^(power - 1)). */
  | 'squarings'
  /**
   * fractol mymath.c pow_inti (57feb0f on), declared but called by no calc function: re' = |re|^2 - |im|^2,
   * im' = 2 re' |im| (the new re is reused); `power` is ignored.
   */
  | 'inti'
  /**
   * mandelbrot_op of fractol-V2 1b67bfc, used only by a commented-out mandelbrot_calc: re' = re^2 + im^2,
   * im' = 2 re im; `power` is ignored.
   */
  | 'plus'
  /** The inline z^2 of fractol-V2 de579c8 julia_calc and fractolhome mandelbrot_calc: re' = re^2 - im^2, im' = 2 re im; `power` is ignored. */
  | 'square';

/** Escape test of the escape-time loops: the loop goes on while the test holds. */
export type Bailout =
  /** module(z) < 2 with module = sqrt(pow(re, 2) + pow(im, 2)) (fractol); julia_calc (`testAfter`) stops when module(z) > 2. */
  | 'abs2'
  /** |z|^2 < 4 (fractol-V2 mandelbrot_calc and julia_calc, fractolhome). */
  | 'sq4'
  /** |z|^2 < 3 (simple_fractol, fractol-V2 c36cd2b and baa4736 mandelbrot_calc). */
  | 'sq3'
  /** |z|^2 < 2.6 + modf * 0.05 (fractol-V2 cbe574f mandelbrot_calc), `modf` changed with x / w. */
  | 'modf';

/**
 * What the calc function returns once the loop ended at count i < max_iter: the palette index m, the
 * double below truncated to int (max_iter itself when the loop ran to the end, except for Newton).
 */
export type IndexFormula =
  /** i */
  | 'iter'
  /** i + 1 - log(log(|z|)) / log(1.125) (fractol c5c5c85, 14a76fd Mandelbrot) */
  | 'log1125'
  /** i + 1 - log(log(|z|)) / log(1.3) (fractol 14a76fd to 94930a7 Julia, d9c71d4 and 94930a7 Mandelbrot) */
  | 'log13'
  /**
   * i + 1 - log(log(|z|)) / log(1.4 - (0.75 + cos(colorint / 10) / 3)), colorint / 10 an integer division
   * (fractol 6afe367 on for Julia, 6afe367 to e39aa82 and f428fce on for Mandelbrot, f428fce on for burningship).
   */
  | 'logCosInt'
  /** i + log(log(i)) / log(1.75) (fractol 57feb0f and 5b7685d Mandelbrot) */
  | 'logLogI'
  /** i + 1 - log(log(|z|^2)) / cos, cos = log(1.4 - (0.75 + cos(colorint * 0.1) / 3)) (fractol-V2 ef3c1c5) */
  | 'logCos'
  /**
   * i + logt[(int)(|z|^2 * 1000)] / cos with logt[k] = 1 - log(log(k / 1000)) / cos' (k / 1000 an integer
   * division, k in 0..6000) built once by calc_log (fractol-V2 547400d on, fractolhome): cos' is the cos of
   * colorint `logtColorint`, cos the one of `cosColorint`.
   */
  | 'logt';

/**
 * The polynomial f and the derivative used by custom_calc (custom_op / dcustom_op). z starts at
 * pixel + (1 + i); each step z -= f(z) / f'(z); the loop stops when |f(z)|^2 < precision, f taken
 * before the step, and returns the number of steps before that one.
 */
export type NewtonPoly =
  /** fractol-V2 baa4736 on: f = z^p + (c1 + i c2), f' = p z^(p-1); returns 0 when max_iter is reached. */
  | 'const'
  /** fractol-V2 1b67bfc to c36cd2b, fractolhome: f = z^p + (c1 re(z) + i c2 im(z)), f' = p z^(p-1) + c2; returns 0 when max_iter is reached. */
  | 'linear'
  /**
   * The file `rht` of fractol-V2 1b67bfc and fractolhome: f = |z|^p + (z^2 + (c1 re(z) + i c2 im(z))),
   * f' = p |z|^(p-1) + (c1 + i c2) where |z| is (|re|, |im|) whatever `burn`; returns max_iter when it is reached.
   */
  | 'rht';

export interface Formula {
  kind: FormulaKind;
  /** Escape-time only. false: c is the pixel and z starts at 0 (Mandelbrot family). true: z starts at the pixel and c = c1 + i c2 (Julia). */
  julia: boolean;
  /** img.c1, img.c2: the Julia constant, and the constant of the Newton polynomials. */
  c1: number;
  c2: number;
  /** img.power, an integer. 1 or less: the power loop does not run. */
  power: number;
  /** img.burning_ship: |re| and |im| are taken before the power (see PowerOp). */
  burn: boolean;
  op: PowerOp;
  /** Escape-time, Mandelbrot family only: z starts at c instead of 0 (fractol burningship_calc, 57feb0f on). */
  startAtC: boolean;
  /**
   * Loop shape of fractol's julia_calc (14a76fd on): iterate, stop when the value exceeds the bailout
   * (`>`: NaN and the bailout itself go on), and count only the steps that did not stop. Every other loop
   * computes the step first and tests it at the next turn, so the escaping step counts.
   */
  testAfter: boolean;
  bailout: Bailout;
  /** img.modf, an integer in -12..200 (bailout 'modf'). */
  modf: number;
  index: IndexFormula;
  /** colorint the logt table of calc_log was built with (index 'logt'): it is built once at startup. */
  logtColorint: number;
  /**
   * colorint of the divisor `cos` of the indexes 'logt', 'logCos' and 'logCosInt'. 'live': the current
   * colorint (fractol, fractol-V2 ef3c1c5 to 29e33a5 Mandelbrot, which recompute it every frame). A number:
   * the colorint img.cos was frozen with (fractol-V2 cbe574f on and fractolhome: the startup colorint).
   */
  cosColorint: number | 'live';
  newton: NewtonPoly;
  /** img.precision: Newton stops when |f(z)|^2 < precision. */
  precision: number;
  /** Recursion depth of the Koch curve (`precision` of floc2.c), an integer >= 0. */
  kochDepth: number;
}

/** The iteration of R-luiz/c-_fractal_display (src/math/fractal.ts calculateFractalColor): z^2 + c from 0, |z| < 2, integer count. */
export const ORIGINAL_FORMULA: Readonly<Formula> = {
  kind: 'escape',
  julia: false,
  c1: 0,
  c2: 0,
  power: 2,
  burn: false,
  op: 'product',
  startAtC: false,
  testAfter: false,
  bailout: 'abs2',
  modf: 0,
  index: 'iter',
  logtColorint: 7,
  cosColorint: 'live',
  newton: 'const',
  precision: 1e-25,
  kochDepth: 5,
};

/** True for the original Mandelbrot iteration and the dedicated legacy shaders in src/render/shader.ts. */
export function isOriginalFormula(f: Formula): boolean {
  return (
    f.kind === 'escape' &&
    !f.julia &&
    f.power === 2 &&
    !f.burn &&
    f.op === 'product' &&
    !f.startAtC &&
    !f.testAfter &&
    f.bailout === 'abs2' &&
    f.index === 'iter'
  );
}

/**
 * Mouse wheel. 'smooth': this app's x1.5 per notch. 'v1': the first mouse_hook (fractol c5c5c85 to 4c565de,
 * fractol-V2 ef3c1c5): one notch moves each side half way to the cursor. 'v1floor': the same, zooming out only
 * while zoom > 0 (or in Julia since 29e33a5). 'x2': zoomplus / mouse_hook, x2 per notch at the cursor
 * (fractol-V2 1b67bfc on, fractolhome). 'x2floor': the same, zooming out only while zoom > 0 (simple_fractol,
 * fractol-V2 cbe574f and d016cb1). See ./navigation.ts.
 */
export type WheelZoom = 'smooth' | 'x2' | 'v1' | 'v1floor' | 'x2floor';
/**
 * Arrow keys. 'view': a fraction of the view (this app). 'cosh': 0.1 / cosh(zoom^0.75) (fractol, simple_fractol,
 * fractol-V2 ef3c1c5 to d016cb1). 'fixed': 0.1 (fractol-V2 1b67bfc on, fractolhome).
 */
export type PanStep = 'view' | 'cosh' | 'fixed';
/**
 * What drives max_iter when AppState.autoIterations is on. 'depth': this app's autoIterations.
 * The others are fractol's, recomputed every frame from zoom, the wheel notch counter (+1 in, -1 out):
 * 'm50': 50 + (int)(zoom * 1.3) (Mandelbrot c5c5c85 to d9c71d4), 'm50b': (int)(50 + zoom * 1.3) (Mandelbrot 94930a7),
 * 'm47': (int)(47 + zoom * 2.2) (Mandelbrot 6afe367 to e39aa82), 'j95a': 95 + (int)(zoom * 1.2) (Julia 14a76fd, d9c71d4),
 * 'j95b': (int)(95 + zoom * 1.4) (Julia 94930a7 to e39aa82).
 */
export type AutoIterFormula = 'depth' | 'm50' | 'm50b' | 'm47' | 'j95a' | 'j95b';

export interface FractolNav {
  wheel: WheelZoom;
  pan: PanStep;
  auto: AutoIterFormula;
  keys: KeyProfile;
}

/**
 * Whose keys apply: 'app' is this app's own (+-100 iterations, no formula keys); the others are a program's
 * key_hook and reboot at the commits named (KEY_PROFILES in ./navigation.ts lists the keys of each):
 * 'fractol-c5c5c85' c5c5c85 to d9c71d4 and 7b1c7e4, 'fractol-94930a7' 94930a7, 'fractol-6afe367' 6afe367
 * to 25ed2e8, 'fractol-57feb0f' 57feb0f and 5b7685d, 'fractol-f428fce' f428fce, 'fractol-8a4a43e' 8a4a43e
 * to 97c2a38, 'fractol-22e6199' 22e6199 to 89fe87b, 'fractol-8eb83e2' 8eb83e2 (these three have the same
 * keys and differ in when the palette is rebuilt), 'fractol' 4c565de (HEAD) and fractol-V2 ef3c1c5,
 * 'simple' simple_fractol, 'v2-547400d' 547400d, 'v2-29e33a5' 29e33a5 and de579c8, 'v2-cbe574f' cbe574f,
 * 'v2-d016cb1' d016cb1, 'v2-1b67bfc' 1b67bfc and 7c55ebc, 'v2-c36cd2b' c36cd2b, 'v2' baa4736 and e69ee8c
 * (HEAD), 'home' fractolhome.
 */
export type KeyProfile =
  | 'app'
  | 'fractol-c5c5c85'
  | 'fractol-94930a7'
  | 'fractol-6afe367'
  | 'fractol-57feb0f'
  | 'fractol-f428fce'
  | 'fractol-8a4a43e'
  | 'fractol-22e6199'
  | 'fractol-8eb83e2'
  | 'fractol'
  | 'simple'
  | 'v2-547400d'
  | 'v2-29e33a5'
  | 'v2-cbe574f'
  | 'v2-d016cb1'
  | 'v2-1b67bfc'
  | 'v2-c36cd2b'
  | 'v2'
  | 'home';
