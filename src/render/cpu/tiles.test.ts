import { describe, expect, it } from 'vitest';
import { makeCalc, type Calc } from '../../fractol/calc';
import { ORIGINAL_FORMULA } from '../../fractol/types';
import { defaultState, MAX_EYE_DISTANCE, type AppState } from '../../state';
import { screenToPlanePixel } from '../camera';
import { computedSamples, planPasses, sampleOffset, ScreenMap, TileCalc, upsample, writeTile, type CpuView } from './tiles';

const PLANE_WIDTH = 640;
const PLANE_HEIGHT = 480;

function sphereView(camera: Partial<CpuView['camera']>, width: number, height: number): CpuView {
  return {
    mode: 'sphere',
    camera: { yaw: 0, pitch: 0, fov: 1.75, position: [0, 0, 0], ...camera },
    plane: { centerRe: -0.25, centerIm: 0, rangeX: 3.5, rangeY: 3, width: PLANE_WIDTH, height: PLANE_HEIGHT },
    width,
    height,
  };
}

function stateOf(view: CpuView): AppState {
  const state = defaultState();
  state.mode = view.mode;
  state.camera = view.camera;
  state.plane.width = view.plane.width;
  state.plane.height = view.plane.height;
  return state;
}

/** Plane pixel of camera.ts at the center of buffer pixel (x, y), y from the bottom. */
function cameraPixel(view: CpuView, x: number, y: number): [number, number] {
  const nx = ((x + 0.5) / view.width) * 2 - 1;
  const ny = ((y + 0.5) / view.height) * 2 - 1;
  return screenToPlanePixel(stateOf(view), nx, ny, view.width / view.height);
}

/** Plane pixel of ScreenMap at the center of buffer pixel (x, y). */
function mapPixel(map: ScreenMap, view: CpuView, x: number, y: number): [number, number] {
  map.set(x + 0.5, y + 0.5);
  return [(map.u + 0.5) * view.plane.width, (map.v + 0.5) * view.plane.height];
}

/** Difference of plane x coordinates, across the longitude seam (where px jumps by the plane width) when shorter. */
function seamDistance(a: number, b: number, width: number): number {
  const d = Math.abs(a - b) % width;
  return Math.min(d, width - d);
}

// Deterministic pseudo-random values in [0, 1).
let seed = 2024;
function random(): number {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return seed / 4294967296;
}

function randomCamera(): CpuView['camera'] {
  // Eye anywhere up to MAX_EYE_DISTANCE from the center.
  let position: [number, number, number];
  do position = [random() * 2 - 1, random() * 2 - 1, random() * 2 - 1];
  while (Math.hypot(...position) > MAX_EYE_DISTANCE);
  return {
    yaw: (random() * 2 - 1) * Math.PI,
    pitch: (random() * 2 - 1) * (Math.PI / 2),
    fov: 0.05 + random() * 2.5,
    position,
  };
}

describe('ScreenMap', () => {
  it('sees the plane pixel camera.ts sees, in sphere mode, for any camera and eye', () => {
    for (let i = 0; i < 300; i++) {
      const view = sphereView(randomCamera(), 1 + Math.floor(random() * 2000), 1 + Math.floor(random() * 1200));
      const map = new ScreenMap(view);
      for (let j = 0; j < 10; j++) {
        const x = Math.floor(random() * view.width);
        const y = Math.floor(random() * view.height);
        const [px, py] = mapPixel(map, view, x, y);
        const [ex, ey] = cameraPixel(view, x, y);
        expect(seamDistance(px, ex, PLANE_WIDTH)).toBeLessThan(1e-7);
        expect(Math.abs(py - ey)).toBeLessThan(1e-7);
      }
    }
  });

  it('crosses the longitude seam where camera.ts does', () => {
    for (const position of [[0, 0, 0], [0.3, -0.2, 0.5]] as [number, number, number][]) {
      const view = sphereView({ yaw: Math.PI, position }, 1920, 1080);
      const map = new ScreenMap(view);
      for (const x of [700, 959, 960, 1200, 1300, 1500]) {
        for (const y of [0, 540, 1079]) {
          const [px, py] = mapPixel(map, view, x, y);
          const [ex, ey] = cameraPixel(view, x, y);
          expect(Math.abs(px - ex)).toBeLessThan(1e-7);
          expect(Math.abs(py - ey)).toBeLessThan(1e-7);
        }
      }
    }
    // Looking toward +Z (longitude PI) from the center, the seam is the middle column: px is near the
    // plane width just left of it and near 0 just right of it.
    const view = sphereView({ yaw: Math.PI }, 1920, 1080);
    const map = new ScreenMap(view);
    expect(mapPixel(map, view, 959, 540)[0]).toBeGreaterThan(PLANE_WIDTH - 1);
    expect(mapPixel(map, view, 960, 540)[0]).toBeLessThan(1);
  });

  it('sees the plane pixel camera.ts sees in flat mode, whatever the camera', () => {
    const view: CpuView = { ...sphereView(randomCamera(), 333, 201), mode: 'flat' };
    const map = new ScreenMap(view);
    for (const [x, y] of [[0, 0], [332, 0], [0, 200], [332, 200], [166, 100], [17, 150]]) {
      const [px, py] = mapPixel(map, view, x!, y!);
      const [ex, ey] = cameraPixel(view, x!, y!);
      expect(px).toBeCloseTo(ex, 9);
      expect(py).toBeCloseTo(ey, 9);
    }
  });
});

/** Every point a calc was asked for, keyed by its exact coordinates. */
type Calls = Map<string, { count: number; pixel: number }>;

function recordingCalc(calls: Calls, value: (re: number, im: number) => number): Calc {
  return (re, im, pixel) => {
    const key = `${re},${im}`;
    const call = calls.get(key);
    if (call) call.count++;
    else calls.set(key, { count: 1, pixel });
    return value(re, im);
  };
}

/**
 * The frames of a progressive render as ./pool.ts assembles them, each pass complete. `sliced`:
 * every band in the smallest slices compute allows (its deadline already past).
 */
function renderPasses(view: CpuView, calc: Calc, coarsest: number, sliced = false): { step: number; width: number; height: number; frame: Float32Array }[] {
  const tiles = new TileCalc(view, calc);
  const frames: { step: number; width: number; height: number; frame: Float32Array }[] = [];
  for (const plan of planPasses(view.width, view.height, coarsest, 3, 64)) {
    const frame = new Float32Array(plan.width * plan.height);
    const previous = frames[frames.length - 1];
    if (previous) upsample(previous.frame, previous.width, frame, plan.width, plan.height);
    for (const task of plan.bands) {
      const out = new Float32Array(task.width * task.rows);
      let next = 0;
      do next = tiles.compute(task, out, next, sliced ? -Infinity : Infinity);
      while (next < out.length);
      writeTile(frame, task, out);
    }
    frames.push({ step: plan.step, width: plan.width, height: plan.height, frame });
  }
  return frames;
}

describe('progressive passes', () => {
  // Flat view whose plane coordinates are buffer coordinates: re = x + 0.5, im = height - (y + 0.5).
  const WIDTH = 37;
  const HEIGHT = 23;
  const identityView: CpuView = {
    mode: 'flat',
    camera: { yaw: 0, pitch: 0, fov: 1.75, position: [0, 0, 0] },
    plane: { centerRe: WIDTH / 2, centerIm: HEIGHT / 2, rangeX: WIDTH, rangeY: HEIGHT, width: PLANE_WIDTH, height: PLANE_HEIGHT },
    width: WIDTH,
    height: HEIGHT,
  };
  /** Number of the pixel (x, y), y from the bottom, from the point the calc gets. */
  const pixelId = (re: number, im: number) => Math.floor(re) + 1000 * Math.floor(im);
  const idOf = (x: number, y: number) => x + 1000 * (HEIGHT - 1 - y);

  it('puts the bottom screen row first and samples texel (k, l) of a pass of step s at pixel (k s + o, l s + o)', () => {
    const frames = renderPasses(identityView, (re, im) => pixelId(re, im), 8);
    expect(frames.map((f) => [f.step, f.width, f.height])).toEqual([[8, 5, 3], [4, 10, 6], [2, 19, 12], [1, 37, 23]]);
    for (const { step, width, height, frame } of frames) {
      const offset = sampleOffset(step);
      for (let l = 0; l < height; l++) {
        for (let k = 0; k < width; k++) expect(frame[l * width + k]).toBe(idOf(k * step + offset, l * step + offset));
      }
    }
  });

  it('computes every pixel once over all passes, with the pixel size the full pass alone gives it', () => {
    const view = sphereView({ yaw: 2.9, pitch: 0.3, fov: 1.2, position: [0.2, -0.1, 0.4] }, 45, 29);
    const value = (re: number, im: number) => Math.floor(Math.abs(re * 7919 + im * 104729) * 1000) % 1000003;
    const progressive: Calls = new Map();
    const frames = renderPasses(view, recordingCalc(progressive, value), 8, true);
    const direct: Calls = new Map();
    const [full] = renderPasses(view, recordingCalc(direct, value), 1);
    expect(frames[frames.length - 1]!.frame).toEqual(full!.frame);
    expect(direct.size).toBe(45 * 29);
    for (const [key, call] of progressive) expect(call.count, key).toBe(1);
    let computed = 0;
    for (const plan of planPasses(45, 29, 8, 3, 64)) for (const task of plan.bands) computed += computedSamples(task);
    expect(progressive.size).toBe(computed);
    for (const [key, call] of direct) expect(progressive.get(key)?.pixel, key).toBe(call.pixel);
    // Samples of the coarse passes that fall on the screen are the final values there.
    for (const { step, width, height, frame } of frames) {
      const offset = sampleOffset(step);
      for (let l = 0; l < height; l++) {
        for (let k = 0; k < width; k++) {
          const x = k * step + offset;
          const y = l * step + offset;
          if (x < 45 && y < 29) expect(frame[l * width + k]).toBe(full!.frame[y * 45 + x]);
        }
      }
    }
  });

  it('cuts each pass into bands covering every row once, the middle first', () => {
    for (const plan of planPasses(1920, 1080, 8, 22, 8192)) {
      const rows = new Array<number>(plan.height).fill(0);
      for (const band of plan.bands) for (let l = band.y0; l < band.y0 + band.rows; l++) rows[l]!++;
      expect(rows.every((count) => count === 1)).toBe(true);
      expect(plan.bands.length).toBeGreaterThanOrEqual(Math.min(22, plan.height));
      const first = plan.bands[0]!;
      expect(first.y0 <= plan.height / 2 && plan.height / 2 <= first.y0 + first.rows).toBe(true);
      for (const band of plan.bands) expect(band.width * band.rows).toBeLessThanOrEqual(Math.max(8192, band.width));
    }
  });
});

describe('pixel size given to the calc', () => {
  /** The pixel argument of every pixel, row-major from the bottom row: one band of all rows. */
  function pixelSizes(view: CpuView): Float64Array {
    const sizes = new Float64Array(view.width * view.height);
    let at = 0;
    const tiles = new TileCalc(view, (_re, _im, pixel) => {
      sizes[at++] = pixel;
      return 0;
    });
    tiles.compute({ step: 1, skip: -1, width: view.width, y0: 0, rows: view.height }, new Float32Array(sizes.length), 0, Infinity);
    return sizes;
  }

  it('is the larger of range / buffer size on both axes in flat mode', () => {
    const view: CpuView = { ...sphereView({}, 300, 400), mode: 'flat' };
    for (const size of pixelSizes(view)) expect(size).toBeCloseTo(Math.max(3.5 / 300, 3 / 400), 12);
  });

  it('still samples a Koch vertex when both plane ranges underflow to zero', () => {
    const view = sphereView({}, 2, 2);
    view.plane = { ...view.plane, centerRe: 275, centerIm: 312, rangeX: 0, rangeY: 0 };
    const calc = makeCalc({ ...ORIGINAL_FORMULA, kind: 'koch', kochDepth: 0 }, 1, 1);
    const frame = renderPasses(view, calc, 1)[0]!.frame;
    expect(frame).toEqual(new Float32Array([1, 1, 1, 1]));
  });

  it('matches the distance between the plane points camera.ts sees at neighbouring pixels in sphere mode', () => {
    const view = sphereView({ yaw: 0.7, pitch: -0.9, fov: 0.9, position: [-0.4, 0.3, 0.1] }, 64, 48);
    const calls: Calls = new Map();
    const tiles = new TileCalc(view, recordingCalc(calls, () => 0));
    const map = new ScreenMap(view);
    const { rangeX, rangeY, centerRe, centerIm } = view.plane;
    for (const [x, y] of [[0, 0], [31, 24], [63, 47], [10, 40]] as [number, number][]) {
      const out = new Float32Array(view.width);
      calls.clear();
      tiles.compute({ step: 1, skip: -1, width: view.width, y0: y, rows: 1 }, out, 0, Infinity);
      map.set(x + 0.5, y + 0.5);
      const pixel = calls.get(`${centerRe + rangeX * map.u},${centerIm + rangeY * map.v}`)!.pixel;
      const [px, py] = cameraPixel(view, x, y);
      const plane = (a: [number, number]) =>
        Math.hypot((rangeX * seamDistance(a[0], px, PLANE_WIDTH)) / PLANE_WIDTH, (rangeY * (a[1] - py)) / PLANE_HEIGHT);
      const expected = Math.max(plane(cameraPixel(view, x + 1, y)), plane(cameraPixel(view, x, y + 1)));
      expect(pixel / expected).toBeCloseTo(1, 6);
    }
  });

  it('is one pixel of the view at the screen center, also on the longitude seam', () => {
    const fov = 1.2;
    const width = 192;
    const height = 108;
    // Angle between neighbouring rays at the center: 2 tan(fov / 2) / height, as longitude and latitude.
    const angle = (2 * Math.tan(fov / 2)) / height;
    const expected = Math.max((3.5 * angle) / (2 * Math.PI), (3 * angle) / Math.PI);
    for (const yaw of [0, Math.PI]) {
      const sizes = pixelSizes(sphereView({ yaw, fov }, width, height));
      expect(sizes[54 * width + 95]! / expected).toBeCloseTo(1, 3);
      // On the seam (yaw PI, between columns 95 and 96) the size stays that of a pixel, not the plane's width.
      for (let x = 90; x < 100; x++) expect(sizes[54 * width + x]! / expected).toBeCloseTo(1, 1);
    }
  });
});
