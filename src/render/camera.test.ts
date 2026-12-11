import { describe, expect, it } from 'vitest';
import { defaultState, MAX_EYE_DISTANCE, type AppState } from '../state';
import { cameraBasis, screenToPlanePixel, unitSphereExit, type Vec3 } from './camera';

const WIDTH = 640;
const HEIGHT = 480;

function sphereState(camera: Partial<AppState['camera']> = {}): AppState {
  const state = defaultState();
  Object.assign(state.camera, camera);
  return state;
}

function expectPixel(actual: [number, number], px: number, py: number): void {
  expect(actual[0]).toBeCloseTo(px, 9);
  expect(actual[1]).toBeCloseTo(py, 9);
}

describe('screenToPlanePixel, sphere mode', () => {
  it('maps the screen center to the plane center when looking down -Z from the center', () => {
    expectPixel(screenToPlanePixel(sphereState(), 0, 0, 16 / 9), WIDTH / 2, HEIGHT / 2);
  });

  it('looks at the top row (v = 0) with pitch +PI/2 and at the bottom row with -PI/2', () => {
    expect(screenToPlanePixel(sphereState({ pitch: Math.PI / 2 }), 0, 0, 1)[1]).toBeCloseTo(0, 9);
    expect(screenToPlanePixel(sphereState({ pitch: -Math.PI / 2 }), 0, 0, 1)[1]).toBeCloseTo(HEIGHT, 9);
  });

  it('turns toward -X (u = 0.25) with yaw +PI/2 and toward +X (u = 0.75) with yaw -PI/2', () => {
    expectPixel(screenToPlanePixel(sphereState({ yaw: Math.PI / 2 }), 0, 0, 1), WIDTH / 4, HEIGHT / 2);
    expectPixel(screenToPlanePixel(sphereState({ yaw: -Math.PI / 2 }), 0, 0, 1), (3 * WIDTH) / 4, HEIGHT / 2);
  });

  it('keeps the flat orientation: screen right is larger px, screen up is smaller py', () => {
    // fov PI/2 => tan(fov/2) = 1: the screen edge is 45 degrees off axis.
    const state = sphereState({ fov: Math.PI / 2 });
    expectPixel(screenToPlanePixel(state, 1, 0, 1), WIDTH * (0.5 + 1 / 8), HEIGHT / 2);
    expectPixel(screenToPlanePixel(state, 0, 1, 1), WIDTH / 2, HEIGHT * (0.5 - 1 / 4));
  });

  it('scales the horizontal NDC by the aspect ratio', () => {
    const state = sphereState({ fov: Math.PI / 2 });
    expectPixel(screenToPlanePixel(state, 0.5, 0, 2), WIDTH * (0.5 + 1 / 8), HEIGHT / 2);
  });

  it('still sees the plane center along -Z from an eye moved along Z', () => {
    expectPixel(screenToPlanePixel(sphereState({ position: [0, 0, 0.5] }), 0, 0, 1.5), WIDTH / 2, HEIGHT / 2);
  });

  it('uses the sphere hit point, not the view direction, for an eye moved sideways', () => {
    // Ray from (0.5, 0, 0) along -Z hits (0.5, 0, -sqrt(0.75)): longitude PI/6.
    const state = sphereState({ position: [0.5, 0, 0] });
    expectPixel(screenToPlanePixel(state, 0, 0, 1), WIDTH * (0.5 + 1 / 12), HEIGHT / 2);
  });
});

describe('screenToPlanePixel, flat mode', () => {
  it('maps the canvas corners to the plane corners, top-left first, whatever the camera', () => {
    const state = sphereState({ yaw: 1, pitch: -0.4, fov: 0.3, position: [0.2, 0.1, -0.3] });
    state.mode = 'flat';
    expectPixel(screenToPlanePixel(state, -1, 1, 2), 0, 0);
    expectPixel(screenToPlanePixel(state, 1, 1, 2), WIDTH, 0);
    expectPixel(screenToPlanePixel(state, -1, -1, 2), 0, HEIGHT);
    expectPixel(screenToPlanePixel(state, 1, -1, 2), WIDTH, HEIGHT);
    expectPixel(screenToPlanePixel(state, 0, 0, 2), WIDTH / 2, HEIGHT / 2);
  });
});

describe('unitSphereExit', () => {
  // Deterministic pseudo-random values in [-1, 1).
  let seed = 12345;
  const random = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed / 4294967296) * 2 - 1;
  };
  const randomUnit = (): Vec3 => {
    const v: Vec3 = [random(), random(), random()];
    const length = Math.hypot(...v);
    return [v[0] / length, v[1] / length, v[2] / length];
  };

  it('returns a point of the unit sphere ahead of the eye on its ray, for eyes up to MAX_EYE_DISTANCE', () => {
    for (let i = 0; i < 200; i++) {
      const toward = randomUnit();
      const distance = (i / 199) * MAX_EYE_DISTANCE;
      const origin: Vec3 = [toward[0] * distance, toward[1] * distance, toward[2] * distance];
      const dir = randomUnit();
      const hit = unitSphereExit(origin, dir);
      expect(Math.hypot(...hit)).toBeCloseTo(1, 12);
      const offset: Vec3 = [hit[0] - origin[0], hit[1] - origin[1], hit[2] - origin[2]];
      const along = offset[0] * dir[0] + offset[1] * dir[1] + offset[2] * dir[2];
      expect(along).toBeGreaterThan(0);
      expect(Math.hypot(offset[0] - along * dir[0], offset[1] - along * dir[1], offset[2] - along * dir[2])).toBeCloseTo(0, 12);
    }
  });
});

describe('cameraBasis', () => {
  it('is the identity frame at yaw = pitch = 0', () => {
    const { forward, right, up } = cameraBasis({ yaw: 0, pitch: 0, fov: 1, position: [0, 0, 0] });
    forward.forEach((value, i) => expect(value).toBeCloseTo([0, 0, -1][i]!, 12));
    right.forEach((value, i) => expect(value).toBeCloseTo([1, 0, 0][i]!, 12));
    up.forEach((value, i) => expect(value).toBeCloseTo([0, 1, 0][i]!, 12));
  });

  it('is right-handed and orthonormal for any yaw and pitch', () => {
    const { forward, right, up } = cameraBasis({ yaw: 2.3, pitch: -0.7, fov: 1, position: [0, 0, 0] });
    const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for (const v of [forward, right, up]) expect(dot(v, v)).toBeCloseTo(1, 12);
    expect(dot(forward, right)).toBeCloseTo(0, 12);
    expect(dot(forward, up)).toBeCloseTo(0, 12);
    expect(dot(right, up)).toBeCloseTo(0, 12);
    // right x up = backward (-forward).
    const cross: Vec3 = [
      right[1] * up[2] - right[2] * up[1],
      right[2] * up[0] - right[0] * up[2],
      right[0] * up[1] - right[1] * up[0],
    ];
    cross.forEach((value, i) => expect(value).toBeCloseTo(-forward[i]!, 12));
  });
});
