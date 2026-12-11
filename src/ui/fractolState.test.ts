import { describe, expect, it } from 'vitest';
import { COLOR_PROGRAMS } from '../fractol/colors';
import { applyKey, keysymOf, type ViewBounds } from '../fractol/navigation';
import { PRESETS } from '../fractol/presets';
import { SHIP_SPOTS } from '../fractol/spots';
import { fixedToDouble } from '../math/bigfixed';
import { centerToDecimal, setCenterFromDecimal, setZoomLog10, zoomLog10 } from '../math/deep';
import { defaultState } from '../state';
import { applyPreset, applySpot, fromKeyState, historicalWheel, routeFractolKey, toKeyState } from './fractolState';

function expectView(actual: ViewBounds, expected: ViewBounds): void {
  expect(actual.xmin).toBeCloseTo(expected.xmin, 13);
  expect(actual.xmax).toBeCloseTo(expected.xmax, 13);
  expect(actual.ymin).toBeCloseTo(expected.ymin, 13);
  expect(actual.ymax).toBeCloseTo(expected.ymax, 13);
}

it('applies each historical preset without changing the existing display grid or camera', () => {
  const base = defaultState();
  base.mode = 'flat';
  base.renderScale = 0.75;
  base.camera.yaw = 0.2;
  base.plane.width = 700;
  base.plane.height = 432;
  base.fractolZoom = 17;
  for (const preset of PRESETS) {
    const state = applyPreset(base, preset);
    const keys = toKeyState(state);
    expectView(keys.view, preset.view);
    expect(keys).toMatchObject({ width: 700, height: 432, formula: preset.formula, maxIter: preset.maxIter || 20, zoom: 0 });
    expect(state).toMatchObject({
      mode: 'flat', renderScale: 0.75, camera: { yaw: 0.2 }, nav: preset.nav,
      autoIterations: preset.nav.auto !== 'depth', coloring: { palette: 'fractol' }, fractol: COLOR_PROGRAMS[preset.colors],
    });
  }
  expect(base.fractolZoom).toBe(17);
  expect(base.plane.iterations).toBe(100);
});

it('switches back to the original formula and zoom without changing the display mode', () => {
  const base = defaultState();
  const historical = applyPreset(base, PRESETS.find(({ formula }) => formula.kind === 'koch')!);
  historical.mode = 'flat';
  historical.fractolZoom = 6;
  const state = applyPreset(historical);
  expectView(toKeyState(state).view, { xmin: -2, xmax: 1.5, ymin: -1.5, ymax: 1.5 });
  expect(state).toMatchObject({ mode: 'flat', formula: base.formula, coloring: base.coloring, nav: base.nav, fractolZoom: 0, autoIterations: true });
});

it('opens the deepest Burning Ship spot on its nucleus, at its depth, with the app navigation', () => {
  const spot = SHIP_SPOTS.at(-1)!;
  const base = applyPreset(defaultState(), PRESETS[0]!);
  const state = applySpot(base, spot);
  expect(zoomLog10(state.plane)).toBeCloseTo(spot.zoom, 9);
  const center = centerToDecimal(state.plane);
  expect(spot.re.startsWith(center.re.slice(0, spot.zoom + 4))).toBe(true);
  expect(spot.im.startsWith(center.im.slice(0, spot.zoom + 4))).toBe(true);
  expect(state).toMatchObject({
    formula: spot.formula, autoIterations: false, nav: defaultState().nav,
    coloring: { palette: defaultState().coloring.palette }, plane: { iterations: spot.iterations },
  });
});

describe('KeyState bridge', () => {
  it('maps a reboot back to the historical view, window grid and control values', () => {
    const state = applyPreset(defaultState(), PRESETS.find(({ id }) => id === 'fractol-v2-e69ee8c-julia')!);
    state.fractolZoom = 12;
    state.plane.iterations = 73;
    state.formula.power = 5;
    const before = toKeyState(state);
    expect(before).toMatchObject({ zoom: 12, maxIter: 73, colorint: 7, formula: { power: 5, julia: true }, width: 640, height: 480 });
    const { state: rebooted } = applyKey('v2', before, keysymOf('r')!);
    const after = fromKeyState(state, before, rebooted);
    expectView(toKeyState(after).view, { xmin: -1, xmax: 1.2, ymin: -1.2, ymax: 1.2 });
    expect(after).toMatchObject({
      fractolZoom: 0, plane: { width: 800, height: 800, iterations: 20 }, formula: { power: 2, julia: true }, fractol: { colorint: 0 },
    });
    expect(state).toMatchObject({ fractolZoom: 12, plane: { width: 640, height: 480, iterations: 73 }, formula: { power: 5 } });
  });

  it('preserves deep center digits on a formula key and still pans at a sub-double span', () => {
    const state = defaultState();
    state.nav.keys = 'v2';
    setZoomLog10(state.plane, 350);
    setCenterFromDecimal(state.plane, '-0.743643887037151', '0.131825904205330');
    const powered = routeFractolKey(state, 'p', 'KeyP')!.state;
    expect(powered.formula.power).toBe(3);
    expect(powered.plane.center).toEqual(state.plane.center);
    const panned = routeFractolKey(powered, 'ArrowUp', 'ArrowUp')!.state;
    const { center, spanY, spanExp } = powered.plane;
    expect(panned.plane.center.re).toBe(center.re);
    expect(fixedToDouble(panned.plane.center.im - center.im, -center.bits - spanExp) / spanY).toBeCloseTo(-0.05, 14);
  });

  it('consumes a saturated historical W rather than starting the app zoom', () => {
    const state = defaultState();
    state.nav.keys = 'v2-cbe574f';
    state.formula.modf = -12;
    expect(routeFractolKey(state, 'w', 'KeyW')?.state.formula.modf).toBe(-12);
    expect(routeFractolKey(state, 'm', 'KeyM')).toBeNull();
  });

  it('runs the historical colour side effects without adopting the C all-black reboot', () => {
    const state = applyPreset(defaultState(), PRESETS.find(({ id }) => id === 'fractol-v2-e69ee8c-julia')!);
    const after = routeFractolKey(state, 'r', 'KeyR')!.state;
    expect(after.fractol.colorint).toBe(1);
    expect(after.fractol.segments[0]?.seed).toBe(8);
    const minus = routeFractolKey(after, '-', 'NumpadSubtract')!.state;
    expect(minus.plane.iterations).toBe(18);
    expect(minus.fractol.colorint).toBe(1);
  });
});

it('uses the asymmetric v1 wheel at the cursor and the historical automatic iteration count', () => {
  const state = applyPreset(defaultState(), PRESETS[0]!);
  historicalWheel(state, 1, state.plane.width / 4, state.plane.height * 3 / 4);
  expectView(toKeyState(state).view, { xmin: -1.625, xmax: 0.015625, ymin: -0.25, ymax: 0.84375 });
  expect(state.fractolZoom).toBe(1);
  expect(state.plane.iterations).toBe(51);
});
