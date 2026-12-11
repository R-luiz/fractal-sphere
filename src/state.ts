import { DEFAULT_FRACTOL_COLORS, type FractolColors } from './fractol/colorTypes';
import { ORIGINAL_FORMULA, type Formula, type FractolNav } from './fractol/types';

/** 'sphere': the 2D image wraps the inside of a unit sphere. 'flat': the original 2D display. */
export type ViewMode = 'sphere' | 'flat';

/**
 * The original ComplexPlane (x_min, x_max, y_min, y_max, width, height, iterations) in a form that
 * survives unlimited zoom: a center in arbitrary-precision fixed point and a span with a separate
 * binary exponent. The bounds of the original are center -+ span / 2.
 */
export interface DeepPlane {
  /** Center = re / 2^bits + i * im / 2^bits. `bits` grows as the zoom deepens (see src/math/deep.ts). */
  center: { re: bigint; im: bigint; bits: number };
  /** x_max - x_min = spanX * 2^spanExp, y_max - y_min = spanY * 2^spanExp. spanX and spanY stay in [0.5, 8). */
  spanX: number;
  spanY: number;
  /** Integer; 0 at the starting view, more and more negative while zooming in. */
  spanExp: number;
  /** The original's SCREEN_WIDTH / SCREEN_HEIGHT: the pixel grid of pixelToComplex. */
  width: number;
  height: number;
  /** The original's `iterations` (max iterations). Driven by the zoom depth when `autoIterations` is on. */
  iterations: number;
}

export interface Camera {
  /** Rotation about +Y, radians. At yaw 0 and pitch 0 the camera looks down -Z. */
  yaw: number;
  /** Rotation about the camera's X axis, radians, in [-PI/2, PI/2]; positive looks up (+Y). */
  pitch: number;
  /** Vertical field of view, radians. */
  fov: number;
  /** Eye position inside the unit sphere; [0, 0, 0] is the center. Length is kept <= MAX_EYE_DISTANCE. */
  position: [number, number, number];
}

/** 'gray' is the original coloring (r = g = b = iterations / maxIterations). */
export const PALETTES = [
  { id: 'gray', label: 'Gris (original)' },
  { id: 'fire', label: 'Feu' },
  { id: 'ocean', label: 'Océan' },
  { id: 'rainbow', label: 'Arc-en-ciel' },
  { id: 'twilight', label: 'Crépuscule' },
  // The palette of the fractol programs: a table indexed by the calc result, built from AppState.fractol.
  { id: 'fractol', label: 'fractol (palette d’origine)' },
] as const;
export type PaletteId = (typeof PALETTES)[number]['id'];

export interface Coloring {
  palette: PaletteId;
  /** Non-gray palettes repeat every `cycle` iterations (color = palette(fract(count / cycle + offset))). */
  cycle: number;
  /** Phase of the palette, in [0, 1). */
  offset: number;
  /**
   * Off: the count is the original integer `iterations`, escape test |z| < 2, exactly as the original.
   * On: fractional (smooth) count, which needs a larger escape radius; a deliberate deviation, non-gray palettes only.
   */
  smooth: boolean;
}

export interface AppState {
  mode: ViewMode;
  plane: DeepPlane;
  camera: Camera;
  coloring: Coloring;
  /** When on, plane.iterations follows the zoom depth (see autoIterations in src/math/deep.ts). */
  autoIterations: boolean;
  /** The iteration each pixel runs (formula, power, constants, bailout): see src/fractol/types.ts. */
  formula: Formula;
  /** Colours of the fractol programs; drawn when coloring.palette is 'fractol'. */
  fractol: FractolColors;
  /** Which original behaviour the wheel, the arrow keys and the automatic iteration count follow. */
  nav: FractolNav;
  /** Historical zoom counter: one step per wheel notch that changes the plane. */
  fractolZoom: number;
  /** Rendered pixels per CSS pixel, as a fraction of devicePixelRatio (0.25 to 1). */
  renderScale: number;
}

export const MAX_EYE_DISTANCE = 0.95;
export const MIN_FOV = 0.05;
export const MAX_FOV = 2.6;

/** Same plane (-2..1.5, -1.5..1.5) and iteration count (100) the original program starts with. */
export function defaultState(): AppState {
  return {
    mode: 'sphere',
    plane: {
      center: { re: -(1n << 62n), im: 0n, bits: 64 }, // -0.25 + 0i
      spanX: 3.5,
      spanY: 3.0,
      spanExp: 0,
      width: 640,
      height: 480,
      iterations: 100,
    },
    camera: { yaw: 0, pitch: 0, fov: 1.75, position: [0, 0, 0] },
    coloring: { palette: 'twilight', cycle: 64, offset: 0, smooth: false },
    autoIterations: true,
    formula: { ...ORIGINAL_FORMULA },
    fractol: { ...DEFAULT_FRACTOL_COLORS },
    nav: { wheel: 'smooth', pan: 'view', auto: 'depth', keys: 'app' },
    fractolZoom: 0,
    renderScale: 1,
  };
}

type Listener = (state: AppState) => void;

/** Single mutable state object; every change goes through `update` so listeners can redraw. */
export class Store {
  readonly state: AppState = defaultState();
  private listeners = new Set<Listener>();

  update(mutate: (state: AppState) => void): void {
    mutate(this.state);
    for (const listener of this.listeners) listener(this.state);
  }

  reset(): void {
    this.update((state) => Object.assign(state, defaultState()));
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
