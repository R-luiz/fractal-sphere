import type { ComplexPlane } from './math/fractal';

/** 'sphere': the 2D image wraps the inside of a unit sphere. 'flat': the original 2D display. */
export type ViewMode = 'sphere' | 'flat';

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

export interface AppState {
  mode: ViewMode;
  plane: ComplexPlane;
  camera: Camera;
  /** Rendered pixels per CSS pixel, as a fraction of devicePixelRatio (0.25 to 1). */
  renderScale: number;
}

export const MAX_EYE_DISTANCE = 0.95;
export const MIN_FOV = 0.05;
export const MAX_FOV = 2.6;

/** Same plane and iteration count the original program starts with. */
export function defaultState(): AppState {
  return {
    mode: 'sphere',
    plane: { xMin: -2.0, xMax: 1.5, yMin: -1.5, yMax: 1.5, width: 640, height: 480, iterations: 100 },
    camera: { yaw: 0, pitch: 0, fov: 1.75, position: [0, 0, 0] },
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
