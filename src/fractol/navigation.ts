// The state changes of the original mouse_hook, zoomplus, key_hook and reboot functions.
import { resizeWindowSize } from './export';
import type { AutoIterFormula, Formula, KeyProfile, PanStep, WheelZoom } from './types';

export interface ViewBounds {
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
}

type Direction = 1 | -1;

/** One wheel notch, with the C cursor fractions x0 = x / width and y0 = y / height. */
export function wheel(
  kind: WheelZoom,
  view: ViewBounds,
  zoom: number,
  dir: Direction,
  x0: number,
  y0: number,
  julia: boolean,
): { view: ViewBounds; zoom: number } {
  if (dir < 0 && zoom <= 0 && (kind === 'x2floor' || (kind === 'v1floor' && !julia))) {
    return { view, zoom };
  }
  let { xmin, xmax, ymin, ymax } = view;
  if (kind === 'v1' || kind === 'v1floor') {
    // The second statement in each pair reads the already moved lower bound; this is not x2.
    if (dir > 0) {
      xmin += x0 * (xmax - xmin) / 2;
      xmax -= (1 - x0) * (xmax - xmin) / 2;
      ymin += y0 * (ymax - ymin) / 2;
      ymax -= (1 - y0) * (ymax - ymin) / 2;
    } else {
      xmin -= x0 * (xmax - xmin) / 2;
      xmax += (1 - x0) * (xmax - xmin) / 2;
      ymin -= y0 * (ymax - ymin) / 2;
      ymax += (1 - y0) * (ymax - ymin) / 2;
    }
  } else {
    // zoomplus / mouse_hook at x2, and the app's anchored x1.5 per notch. The app applies its
    // smooth wheel's fractional deltas and depth floor separately (src/ui/input.ts).
    const scale = kind === 'smooth' ? (dir > 0 ? 1 / 1.5 : 1.5) : (dir > 0 ? 0.5 : 2);
    const w = (xmax - xmin) * scale;
    const h = (ymax - ymin) * scale;
    if (scale === 0.5) {
      xmin += x0 * w;
      ymin += y0 * h;
    } else {
      xmin -= x0 * (w - (xmax - xmin));
      ymin -= y0 * (h - (ymax - ymin));
    }
    xmax = xmin + w;
    ymax = ymin + h;
  }
  return { view: { xmin, xmax, ymin, ymax }, zoom: zoom + dir };
}

/** floc2.c's wheel changes subdivision depth, not the view; it stops at the bare triangle. */
export function stepKochDepth(formula: Formula, dir: Direction): Formula {
  if (dir < 0 && formula.kochDepth <= 0) return formula;
  return { ...formula, kochDepth: formula.kochDepth + dir };
}

/** C arrow step in complex units, or a fraction of the view for the app's relative pan. */
export function panStep(kind: PanStep, zoom: number): number {
  if (kind === 'view') return 0.05;
  // pow(negative zoom, .75) was NaN and poisoned all bounds; use the zoom-0 step there.
  return kind === 'cosh' && zoom >= 0 ? 0.1 * (1 / Math.cosh(Math.pow(zoom, 0.75))) : 0.1;
}

/** Early fractol's max_iter: truncation is at the same place in each expression as in the C. */
export function autoMaxIter(kind: AutoIterFormula, zoom: number): number | undefined {
  switch (kind) {
    case 'm50': return 50 + Math.trunc(zoom * 1.3);
    case 'm50b': return Math.trunc(50 + zoom * 1.3);
    case 'm47': return Math.trunc(47 + zoom * 2.2);
    case 'j95a': return 95 + Math.trunc(zoom * 1.2);
    case 'j95b': return Math.trunc(95 + zoom * 1.4);
    case 'depth': return undefined; // The app uses the actual magnification, not a notch count.
  }
}

const SPACE = 32;
const TAB = 65289;
const ESCAPE = 65307;
const LEFT = 65361;
const UP = 65362;
const RIGHT = 65363;
const DOWN = 65364;
const KP_LEFT = 65430;
const KP_BEGIN = 65437;
const KP_PLUS = 65451;
const KP_MINUS = 65453;

/** DOM key values converted to the X11 keysyms the original hooks read. */
export function keysymOf(key: string, code = ''): number | undefined {
  if (code === 'NumpadAdd') return KP_PLUS;
  if (code === 'NumpadSubtract') return KP_MINUS;
  if (code.startsWith('Numpad')) {
    if (key === 'ArrowLeft') return KP_LEFT;
    if (key === 'ArrowUp') return 65431;
    if (key === 'ArrowRight') return 65432;
    if (key === 'ArrowDown') return 65433;
    if (key.length === 1 && key >= '0' && key <= '9') return 65456 + key.charCodeAt(0) - 48;
  }
  switch (key) {
    case 'Escape': return ESCAPE;
    case 'Tab': return TAB;
    case 'ArrowLeft': return LEFT;
    case 'ArrowUp': return UP;
    case 'ArrowRight': return RIGHT;
    case 'ArrowDown': return DOWN;
    case 'Clear': return KP_BEGIN;
  }
  const char = key.charCodeAt(0);
  return key.length === 1 && char <= 0xff ? char : undefined;
}

type ConstantKeys = Readonly<Partial<Record<number, readonly [dc1: number, dc2: number]>>>;
interface IterationKeys {
  readonly plus: number;
  readonly minus: number;
  readonly min?: number;
  readonly plusUnder?: number;
}
interface RebootProfile {
  readonly width: number;
  readonly mandelbrot: Readonly<ViewBounds>;
  readonly julia?: Readonly<ViewBounds>;
  readonly heightRatio: number;
  readonly modulo7?: true;
  readonly resetModf?: true;
  readonly refreshCos?: true;
}
interface JuliaSwitch {
  readonly juliaOp: Formula['op'];
  readonly mandelbrot: Pick<Formula, 'kind' | 'op' | 'bailout' | 'index'> & Partial<Pick<Formula, 'newton'>>;
}
type SaveAction = 'bmp' | 'fdf-color' | 'fdf-calc' | 'resize';
export interface KeyBindings {
  readonly pan: PanStep;
  readonly escape?: true;
  readonly iterations?: IterationKeys;
  readonly space?: 'inc' | 'bounded';
  readonly minusColor?: true;
  readonly c?: ConstantKeys;
  readonly power?: { readonly min: number; readonly max: number };
  readonly burn?: 'toggle' | 'modf40';
  readonly modf?: { readonly min: number; readonly max: number; readonly xAlsoDown?: true };
  readonly precision?: { readonly divide: number; readonly multiply: number };
  readonly reboot?: RebootProfile;
  readonly julia?: JuliaSwitch;
  readonly save?: SaveAction;
  readonly print?: true;
  readonly printPalette?: true;
}

const DIGITS: ConstantKeys = { 49: [0.04, 0], 50: [-0.04, 0], 51: [0, 0.04], 52: [0, -0.04] };
const AZERTY: ConstantKeys = { ...DIGITS, 34: [0.04, 0], 39: [-0.04, 0], 38: [0, 0.04], 233: [0, -0.04] };
const V2_FINE: ConstantKeys = { ...AZERTY, [TAB]: [0, 0.005], 97: [0, -0.005], 122: [0.005, 0], 101: [-0.005, 0] };
const V2_FINE_LATE: ConstantKeys = {
  ...V2_FINE, [TAB]: [0.005, 0.005], 119: [0, 0.005], 101: [0, -0.005], 113: [-0.005, 0],
};
const FREE_POWER = { min: -Infinity, max: Infinity };
const V2_MODF = { min: -12, max: 200 };
const MODF_OVERLAP = { ...V2_MODF, xAlsoDown: true } as const;

const EARLY_KEYS: KeyBindings = { pan: 'cosh', escape: true };
const FRACTOL_5_KEYS: KeyBindings = {
  ...EARLY_KEYS, iterations: { plus: 5, minus: -5, min: 1 }, space: 'bounded', c: DIGITS,
};
const FRACTOL_KEYS: KeyBindings = { ...FRACTOL_5_KEYS, c: AZERTY, power: FREE_POWER };
const V2_EARLY_REBOOT: RebootProfile = {
  width: 1500, heightRatio: 0.75, mandelbrot: { xmin: -2, xmax: 1, ymin: -1, ymax: 1 }, refreshCos: true,
};
const V2_JULIA_REBOOT: RebootProfile = {
  ...V2_EARLY_REBOOT, julia: { xmin: -1, xmax: 1, ymin: -1.2, ymax: 1.2 }, modulo7: true,
};
const V2_MODF_REBOOT: RebootProfile = { ...V2_JULIA_REBOOT, resetModf: true, refreshCos: undefined };
const V2_LATE_REBOOT: RebootProfile = {
  ...V2_MODF_REBOOT, width: 2850, heightRatio: 1,
  mandelbrot: { xmin: -1.8, xmax: 1.2, ymin: -1.8, ymax: 1.2 },
  julia: { xmin: -1, xmax: 1.2, ymin: -1.2, ymax: 1.2 },
};
const V2_SQ4 = { kind: 'escape', op: 'product', bailout: 'sq4', index: 'logt' } as const;
const V2_LINEAR = { ...V2_SQ4, kind: 'newton', newton: 'linear' } as const;
const V2_29_KEYS: KeyBindings = {
  ...FRACTOL_KEYS, iterations: { plus: 3, minus: -2, min: 1 }, power: { min: 1, max: 9 },
  reboot: V2_JULIA_REBOOT, julia: { juliaOp: 'square', mandelbrot: V2_SQ4 },
};
const V2_MODF_KEYS: KeyBindings = {
  ...V2_29_KEYS, minusColor: true, burn: 'modf40', modf: V2_MODF, c: V2_FINE, reboot: V2_MODF_REBOOT,
  julia: { juliaOp: 'product', mandelbrot: { ...V2_SQ4, bailout: 'modf' } }, save: 'bmp',
};
const V2_FINE_KEYS: KeyBindings = {
  ...V2_MODF_KEYS, c: V2_FINE_LATE, modf: MODF_OVERLAP, reboot: { ...V2_MODF_REBOOT, width: 1350 },
  julia: { juliaOp: 'product', mandelbrot: V2_SQ4 }, print: true,
};
const V2_LATE_KEYS: KeyBindings = {
  ...V2_FINE_KEYS, pan: 'fixed', power: FREE_POWER, precision: { divide: 10000, multiply: 1000 },
  reboot: V2_LATE_REBOOT, julia: { juliaOp: 'product', mandelbrot: V2_LINEAR },
};

/** minihelper.c by commit (the three fractol ±5 profiles differ in palette rebuild, see ./colors.ts). */
export const KEY_PROFILES: Readonly<Record<KeyProfile, KeyBindings>> = {
  app: { pan: 'view', iterations: { plus: 100, minus: -100 } },
  'fractol-c5c5c85': EARLY_KEYS,
  'fractol-94930a7': { ...EARLY_KEYS, space: 'inc' },
  'fractol-6afe367': { ...EARLY_KEYS, space: 'inc', c: DIGITS },
  'fractol-57feb0f': { ...EARLY_KEYS, space: 'inc', c: DIGITS, iterations: { plus: 10, minus: -10 } },
  'fractol-f428fce': { ...FRACTOL_5_KEYS, iterations: { plus: 10, minus: -10, min: 1 } },
  'fractol-8a4a43e': FRACTOL_5_KEYS,
  'fractol-22e6199': FRACTOL_5_KEYS,
  'fractol-8eb83e2': FRACTOL_5_KEYS,
  fractol: FRACTOL_KEYS,
  simple: { ...EARLY_KEYS, iterations: { plus: 20, minus: -5, min: 1, plusUnder: 190 }, c: AZERTY, burn: 'toggle' },
  'v2-547400d': { ...FRACTOL_KEYS, reboot: V2_EARLY_REBOOT },
  'v2-29e33a5': V2_29_KEYS,
  'v2-cbe574f': V2_MODF_KEYS,
  'v2-d016cb1': V2_FINE_KEYS,
  'v2-1b67bfc': V2_LATE_KEYS,
  'v2-c36cd2b': {
    ...V2_LATE_KEYS, reboot: { ...V2_LATE_REBOOT, width: 600 }, save: 'fdf-color',
    julia: { juliaOp: 'product', mandelbrot: { ...V2_SQ4, op: 'product2', bailout: 'sq3', index: 'iter' } },
  },
  v2: {
    ...V2_LATE_KEYS, reboot: { ...V2_LATE_REBOOT, width: 800 }, save: 'fdf-calc', printPalette: true,
    julia: { juliaOp: 'product', mandelbrot: { ...V2_LINEAR, newton: 'const' } },
  },
  home: { ...V2_LATE_KEYS, save: 'resize', julia: { juliaOp: 'product', mandelbrot: { ...V2_SQ4, op: 'square' } } },
};

export function stepC(formula: Formula, profile: KeyProfile, keysym: number): Formula {
  const delta = KEY_PROFILES[profile].c?.[keysym];
  if (!delta) return formula;
  const [a, b] = delta;
  return { ...formula, c1: a === 0 ? formula.c1 : formula.c1 + a, c2: b === 0 ? formula.c2 : formula.c2 + b };
}

export function stepPower(formula: Formula, profile: KeyProfile, dir: Direction): Formula {
  const limits = KEY_PROFILES[profile].power;
  if (!limits || !(dir > 0 ? formula.power < limits.max : formula.power > limits.min)) return formula;
  return { ...formula, power: formula.power + dir };
}

export function toggleBurn(formula: Formula, profile: KeyProfile): Formula {
  const action = KEY_PROFILES[profile].burn;
  if (!action) return formula;
  return { ...formula, burn: !formula.burn, modf: action === 'modf40' ? 40 : formula.modf };
}

export function stepModf(formula: Formula, profile: KeyProfile, dir: Direction): Formula {
  const limits = KEY_PROFILES[profile].modf;
  if (!limits) return formula;
  let modf = formula.modf;
  // d016cb1 onward tests x twice; at 200 it only decrements, otherwise the two steps cancel in range.
  if (dir > 0 && modf < limits.max) modf++;
  if ((dir < 0 || limits.xAlsoDown) && modf > limits.min) modf--;
  return modf === formula.modf ? formula : { ...formula, modf };
}

export function scalePrecision(formula: Formula, profile: KeyProfile, dir: Direction): Formula {
  const factors = KEY_PROFILES[profile].precision;
  if (!factors) return formula;
  const precision = dir > 0 ? formula.precision * factors.multiply : formula.precision / factors.divide;
  return { ...formula, precision };
}

/** j switches the C function pointer, not just the starting point of the same loop. */
export function toggleJulia(formula: Formula, profile: KeyProfile): Formula {
  const modes = KEY_PROFILES[profile].julia;
  if (!modes) return formula;
  const julia = !formula.julia;
  const loop = julia ? { ...V2_SQ4, op: modes.juliaOp } : modes.mandelbrot;
  return { ...formula, ...loop, julia, startAtC: false, testAfter: false, ...(julia ? { c1: 0, c2: 0 } : {}) };
}

export interface KeyState {
  formula: Formula;
  maxIter: number;
  colorint: number;
  zoom: number;
  view: ViewBounds;
  width: number;
  height: number;
}

export function reboot(state: KeyState, profile: KeyProfile): KeyState {
  const spec = KEY_PROFILES[profile].reboot;
  if (!spec) return state;
  const j = state.formula.julia ? spec.julia : undefined;
  const colorint = spec.modulo7 ? state.colorint % 7 : state.colorint;
  const formula = { ...state.formula, power: 2, modf: spec.resetModf ? 0 : state.formula.modf };
  if (spec.refreshCos) formula.cosColorint = j ? colorint : 'live';
  return {
    ...state, formula, maxIter: 20, colorint, zoom: 0, view: { ...j ?? spec.mandelbrot },
    width: spec.width, height: j ? spec.width : Math.trunc(spec.width * spec.heightRatio),
  };
}

export function stepIterations(maxIter: number, profile: KeyProfile, dir: Direction): number {
  const steps = KEY_PROFILES[profile].iterations;
  if (!steps) return maxIter;
  if (dir < 0) maxIter += steps.minus;
  else if (steps.plusUnder === undefined || maxIter < steps.plusUnder) maxIter += steps.plus;
  return steps.min === undefined ? maxIter : Math.max(steps.min, maxIter);
}

/** Arrow direction in image coordinates, where y increases downward. */
export function arrowDirection(keysym: number): readonly [dx: number, dy: number] | undefined {
  switch (keysym) {
    case LEFT: return [-1, 0];
    case RIGHT: return [1, 0];
    case UP: return [0, -1];
    case DOWN: return [0, 1];
  }
}

export type KeyEffect = SaveAction | 'escape' | 'print' | 'print-palette';
export interface KeyResult {
  state: KeyState;
  /** Palette side effect; hand the original colour state to spaceColors / rebootColors in colors.ts. */
  colors: 'space' | 'reboot' | null;
  /** Host action (for resize, state already contains the new dimensions). */
  effect: KeyEffect | null;
}

/**
 * The state part of key_hook in source order. colorint intentionally keeps C's zero/negative values;
 * the palette layer (colors.ts) separately decides how to render invalid colour sets. Keypad changes
 * can be forwarded to keypadColors with this input state's maxIter. No MLX/UI side effects here.
 */
export function applyKey(profile: KeyProfile, state: KeyState, keysym: number, panKind?: PanStep): KeyResult {
  const keys = KEY_PROFILES[profile];
  let effect: KeyEffect | null = null;
  // Save early-returns in d016cb1 onward, but cbe574f also did the ordinary redraw/min check.
  if (keysym === 115 && keys.save) {
    const saved = keys.save === 'resize' ? { ...state, ...resizeWindowSize(state.width, state.height) } : state;
    if (profile !== 'v2-cbe574f') return { state: saved, colors: null, effect: keys.save };
    effect = keys.save;
  }
  if (keysym === ESCAPE && keys.escape) return { state, colors: null, effect: 'escape' };
  if (keysym === 104 && keys.print) effect = 'print';
  if (keysym === 118 && keys.printPalette) effect = 'print-palette';

  let formula = state.formula;
  if (keysym === KP_BEGIN) formula = scalePrecision(formula, profile, -1);
  if (keysym === KP_LEFT) formula = scalePrecision(formula, profile, 1);
  if (keysym === 98) formula = toggleBurn(formula, profile);
  if (keysym === 120 || keysym === 119) formula = stepModf(formula, profile, keysym === 120 ? 1 : -1);
  if (keysym === 106 && keys.julia) {
    return { state: reboot({ ...state, formula: toggleJulia(formula, profile) }, profile), colors: 'reboot', effect };
  }
  if (keysym === 114 && keys.reboot) return { state: reboot(state, profile), colors: 'reboot', effect };

  const plus = keysym === KP_PLUS || (profile === 'app' && (keysym === 43 || keysym === 61));
  const minus = keysym === KP_MINUS || (profile === 'app' && keysym === 45);
  const min = keys.iterations?.min;
  const maxIter = plus || minus
    ? stepIterations(state.maxIter, profile, plus ? 1 : -1)
    : min === undefined ? state.maxIter : Math.max(min, state.maxIter);
  let colorint = state.colorint;
  if (minus && keys.minusColor) colorint--;
  const space = keysym === SPACE && keys.space !== undefined;
  if (space && (keys.space === 'inc' || maxIter > colorint)) colorint++;

  formula = stepC(formula, profile, keysym);
  if (keysym === 112 || keysym === 111) formula = stepPower(formula, profile, keysym === 112 ? 1 : -1);
  let view = state.view;
  const arrow = arrowDirection(keysym);
  if (arrow) {
    const kind = panKind ?? keys.pan;
    const step = panStep(kind, state.zoom);
    if (arrow[0]) {
      const x = arrow[0] * step * (kind === 'view' ? view.xmax - view.xmin : 1);
      view = { ...view, xmin: view.xmin + x, xmax: view.xmax + x };
    } else {
      const y = arrow[1] * step * (kind === 'view' ? view.ymax - view.ymin : 1);
      view = { ...view, ymin: view.ymin + y, ymax: view.ymax + y };
    }
  }
  const next = formula === state.formula && colorint === state.colorint && maxIter === state.maxIter && view === state.view
    ? state : { ...state, formula, maxIter, colorint, view };
  return { state: next, colors: space ? 'space' : null, effect };
}
