import { COLOR_PROGRAMS, keypadColors, rebootColors, spaceColors } from '../fractol/colors';
import type { FractolColors } from '../fractol/colorTypes';
import {
  applyKey, arrowDirection, autoMaxIter, KEY_PROFILES, keysymOf, wheel,
  type KeyEffect, type KeyState, type ViewBounds,
} from '../fractol/navigation';
import { PRESETS, type Preset } from '../fractol/presets';
import type { Spot } from '../fractol/spots';
import type { PanStep } from '../fractol/types';
import { doubleToFixed, fixedToDouble, ldexp } from '../math/bigfixed';
import { autoIterations, pan, setCenterFromDecimal, setZoomLog10, zoomAt } from '../math/deep';
import { defaultState, type AppState, type DeepPlane } from '../state';

// A unit view lets the C rules express a relative pan or zoom without rounding the actual center
// and span to doubles. A fixed/cosh pan gives world offsets instead, using the zero lower bounds.
const UNIT_VIEW: ViewBounds = { xmin: 0, xmax: 1, ymin: 0, ymax: 1 };
const KEYPAD_LEFT = keysymOf('ArrowLeft', 'Numpad4');
const KOCH_PRESET = PRESETS.find(({ formula }) => formula.kind === 'koch')!;
export const MAX_KOCH_DEPTH = 9;
// fractol 57feb0f..8a4a43e read an uninitialised max_iter (0 in the presets): such a view opens with
// the 20 iterations f428fce hard-codes for Mandelbrot and Julia, and the keys raise it as in the C.
const UNINITIALISED_MAX_ITER = 20;

function planeWithView(plane: DeepPlane, { xmin, xmax, ymin, ymax }: ViewBounds): DeepPlane {
  const width = xmax - xmin;
  const height = ymax - ymin;
  const spanExp = Math.floor(Math.log2(Math.max(width, height))) - 1;
  const bits = Math.max(64, 64 - spanExp);
  return {
    ...plane,
    center: { re: doubleToFixed(xmin + width / 2, bits), im: doubleToFixed(ymin + height / 2, bits), bits },
    spanX: ldexp(width, -spanExp),
    spanY: ldexp(height, -spanExp),
    spanExp,
  };
}

function viewOf({ center, spanX, spanY, spanExp }: DeepPlane): ViewBounds {
  const x = fixedToDouble(center.re, -center.bits);
  const y = fixedToDouble(center.im, -center.bits);
  const dx = ldexp(spanX, spanExp - 1);
  const dy = ldexp(spanY, spanExp - 1);
  return { xmin: x - dx, xmax: x + dx, ymin: y - dy, ymax: y + dy };
}

export function toKeyState(state: AppState, view = viewOf(state.plane)): KeyState {
  const { width, height, iterations } = state.plane;
  return { formula: state.formula, maxIter: iterations, colorint: state.fractol.colorint, zoom: state.fractolZoom, view, width, height };
}

/** A key that leaves its input view alone must also leave every bit of the web view alone. */
export function fromKeyState(state: AppState, before: KeyState, after: KeyState, panKind?: PanStep, colors?: FractolColors): AppState {
  let plane = state.plane;
  if (after.view !== before.view) {
    if (panKind === undefined) {
      plane = planeWithView(plane, after.view);
    } else {
      const dx = after.view.xmin - before.view.xmin;
      const dy = after.view.ymin - before.view.ymin;
      if (dx !== 0 || dy !== 0) {
        plane = { ...plane, center: { ...plane.center } };
        if (panKind === 'view') pan(plane, dx, dy);
        else {
          plane.center.re += doubleToFixed(dx, plane.center.bits);
          plane.center.im += doubleToFixed(dy, plane.center.bits);
        }
      }
    }
  }
  const { maxIter, width, height, formula, zoom, colorint } = after;
  if (maxIter !== plane.iterations || width !== plane.width || height !== plane.height) {
    if (plane === state.plane) plane = { ...plane };
    plane.iterations = maxIter;
    plane.width = width;
    plane.height = height;
  }
  const fractol = colors ?? (colorint === state.fractol.colorint ? state.fractol : { ...state.fractol, colorint });
  if (plane === state.plane && formula === state.formula && fractol === state.fractol && zoom === state.fractolZoom) return state;
  return { ...state, formula, fractol, plane, fractolZoom: zoom };
}

export function applyPreset(state: AppState, preset?: Preset): AppState {
  const { width, height } = state.plane;
  if (!preset) {
    const defaults = defaultState();
    return { ...defaults, mode: state.mode, camera: state.camera, renderScale: state.renderScale, plane: { ...defaults.plane, width, height } };
  }
  // The drawing buffer and the app's coordinate grid are independent of the C window size.
  const plane = planeWithView(state.plane, preset.view);
  plane.iterations = preset.maxIter > 0 ? preset.maxIter : UNINITIALISED_MAX_ITER;
  return {
    ...state, formula: { ...preset.formula }, plane, autoIterations: preset.nav.auto !== 'depth',
    fractol: { ...COLOR_PROGRAMS[preset.colors] }, coloring: { ...state.coloring, palette: 'fractol' },
    nav: { ...preset.nav }, fractolZoom: 0,
  };
}

/** The app's own navigation and palette, centred on `spot` at its depth. */
export function applySpot(state: AppState, spot: Spot): AppState {
  const defaults = defaultState();
  const plane = { ...defaults.plane, width: state.plane.width, height: state.plane.height, iterations: spot.iterations };
  setCenterFromDecimal(plane, spot.re, spot.im);
  setZoomLog10(plane, spot.zoom);
  const palette = state.coloring.palette === 'fractol' ? defaults.coloring.palette : state.coloring.palette;
  return {
    ...state, formula: { ...spot.formula }, plane, autoIterations: false,
    coloring: { ...state.coloring, palette }, nav: defaults.nav, fractolZoom: 0,
  };
}

export type FormulaType = 'mandelbrot' | 'julia' | 'newton' | 'koch';

export function withFormulaType(state: AppState, type: FormulaType): AppState {
  const kind = type === 'mandelbrot' || type === 'julia' ? 'escape' : type;
  const julia = type === 'julia';
  const formula: AppState['formula'] = { ...state.formula, kind, julia };
  if (kind === state.formula.kind || (kind !== 'koch' && state.formula.kind !== 'koch')) return { ...state, formula };
  // Koch uses the original 1100×1100 image coordinates, not the complex coordinates of the other formulas.
  const plane = kind === 'koch'
    ? planeWithView(state.plane, KOCH_PRESET.view)
    : { ...defaultState().plane, width: state.plane.width, height: state.plane.height };
  const next = { ...state, formula, plane, fractolZoom: 0 };
  followZoom(next);
  return next;
}

/** Called in the same store update as a zoom change or a change to the automatic mode. */
export function followZoom(state: AppState): void {
  if (state.autoIterations) {
    state.plane.iterations = autoMaxIter(state.nav.auto, state.fractolZoom) ?? autoIterations(state.plane);
  }
}

/** One discrete historical wheel notch; a blocked zoom leaves the plane and the counter alone. */
export function historicalWheel(state: AppState, dir: 1 | -1, px: number, py: number): void {
  const plane = state.plane;
  const { view, zoom } = wheel(state.nav.wheel, UNIT_VIEW, state.fractolZoom, dir, px / plane.width, py / plane.height, state.formula.julia);
  if (view === UNIT_VIEW) return;
  const { xmin, xmax, ymin, ymax } = view;
  pan(plane, (xmin + xmax) / 2 - 0.5, (ymin + ymax) / 2 - 0.5);
  const factor = 1 / (xmax - xmin);
  // v1 updates the sides in order, and can scale the axes differently. zoomAt normalizes the new spans.
  plane.spanY *= (ymax - ymin) * factor;
  zoomAt(plane, factor, plane.width / 2, plane.height / 2);
  state.fractolZoom = zoom;
  followZoom(state);
}

/** A null result is an unbound key, not a bound key whose action had no visible effect. */
export function routeFractolKey(state: AppState, key: string, code: string): { state: AppState; effect: KeyEffect | null } | null {
  const keysym = keysymOf(key, code);
  if (keysym === undefined) return null;
  const profile = state.nav.keys;
  const keys = KEY_PROFILES[profile];
  const arrow = arrowDirection(keysym);
  const sign = code === 'NumpadAdd' ? 1 : code === 'NumpadSubtract' ? -1 : 0;
  if (!arrow) {
    if (profile === 'app') return null;
    const bound = keys.c?.[keysym] ||
      (sign !== 0 && (keys.iterations || (sign < 0 && keys.minusColor))) ||
      (keys.precision && (keysym === KEYPAD_LEFT || key === 'Clear')) ||
      (key === ' ' && keys.space) || (key === 'b' && keys.burn) ||
      ((key === 'p' || key === 'o') && keys.power) || ((key === 'x' || key === 'w') && keys.modf) ||
      (key === 'j' && keys.julia) || (key === 'r' && keys.reboot) || (key === 's' && keys.save) ||
      (key === 'h' && keys.print) || (key === 'v' && keys.printPalette) || (key === 'Escape' && keys.escape);
    if (!bound) return null;
  }
  const before = toKeyState(state, UNIT_VIEW);
  const result = applyKey(profile, before, keysym, state.nav.pan);
  if (result.effect === 'resize' || result.effect === 'escape') return { state, effect: result.effect };
  let colors: FractolColors | undefined;
  if (result.colors === 'space') colors = spaceColors(state.fractol, profile, before.formula, result.state.maxIter);
  else if (result.colors === 'reboot') colors = rebootColors(state.fractol, profile);
  else if (sign !== 0) colors = keypadColors(state.fractol, profile, before.formula, sign, before.maxIter);
  const next = fromKeyState(state, before, result.state, arrow ? state.nav.pan : undefined, colors);
  return {
    state: sign !== 0 && next.plane.iterations !== before.maxIter && next.autoIterations ? { ...next, autoIterations: false } : next,
    effect: result.effect,
  };
}
