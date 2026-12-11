import { describe, expect, it } from 'vitest';
import { defaultState, type DeepPlane } from '../state';
import { doubleToFixed, fixedToDouble } from './bigfixed';
import {
  autoIterations,
  centerToDecimal,
  pan,
  setCenterFromDecimal,
  setZoomLog10,
  zoomAt,
  zoomLog10,
  zoomOn,
} from './deep';
import { pan as originalPan, pixelToComplex, zoom as originalZoom, type ComplexPlane } from './fractal';
import { computeReferenceOrbit, ORBIT_TINY_MARK } from './orbit';

// A deep location, 76 decimals.
const DEEP_RE = '-1.7400623825793399052208441670658256382966417204361718668798624184611829196702';
const DEEP_IM = '0.028175339779211048992411521144319509687539076742990608570401309595880174324';

function startPlane(): DeepPlane {
  return defaultState().plane;
}

function bounds(plane: DeepPlane): [number, number, number, number] {
  const re = fixedToDouble(plane.center.re, -plane.center.bits);
  const im = fixedToDouble(plane.center.im, -plane.center.bits);
  const halfX = plane.spanX * 2 ** (plane.spanExp - 1);
  const halfY = plane.spanY * 2 ** (plane.spanExp - 1);
  return [re - halfX, re + halfX, im - halfY, im + halfY];
}

function original(plane: DeepPlane): ComplexPlane {
  const [xMin, xMax, yMin, yMax] = bounds(plane);
  return { xMin, xMax, yMin, yMax, width: plane.width, height: plane.height, iterations: plane.iterations };
}

/** The complex point at plane pixel (px, py) as fixed point with `bits` fractional bits (64 more than the center). */
function pointAt(plane: DeepPlane, px: number, py: number, bits: number): [bigint, bigint] {
  const shift = BigInt(bits - plane.center.bits);
  const dx = (plane.spanX * px) / plane.width - plane.spanX / 2;
  const dy = (plane.spanY * py) / plane.height - plane.spanY / 2;
  return [
    (plane.center.re << shift) + doubleToFixed(dx, plane.spanExp + bits),
    (plane.center.im << shift) + doubleToFixed(dy, plane.spanExp + bits),
  ];
}

/** Distance from the point to the plane pixel (px, py), in plane pixels. */
function pixelError(plane: DeepPlane, point: [bigint, bigint], bits: number, px: number, py: number): number {
  const [re, im] = pointAt(plane, px, py, bits);
  const ex = fixedToDouble(re - point[0], -bits - plane.spanExp) / plane.spanX;
  const ey = fixedToDouble(im - point[1], -bits - plane.spanExp) / plane.spanY;
  return Math.max(Math.abs(ex) * plane.width, Math.abs(ey) * plane.height);
}

function expectInvariants(plane: DeepPlane): void {
  for (const span of [plane.spanX, plane.spanY]) {
    expect(span).toBeGreaterThanOrEqual(0.5);
    expect(span).toBeLessThan(8);
  }
  expect(Number.isInteger(plane.spanExp)).toBe(true);
  expect(plane.center.bits).toBeGreaterThanOrEqual(Math.max(64, 64 - plane.spanExp));
}

describe('zoomOn and pan at shallow depth', () => {
  it('match the original ComplexPlane::zoom (recentering on the pixel) and ::pan', () => {
    const plane = startPlane();
    const reference = original(plane);
    for (const [factor, px, py] of [
      [2, 100, 380],
      [1.5, 600.5, 20],
      [1 / 1.5, 320, 240],
      [3, 0, 479],
    ] as const) {
      const [cx, cy] = pixelToComplex(reference, px, py);
      originalZoom(reference, factor, cx, cy);
      zoomOn(plane, factor, px, py);
      originalPan(reference, 0.1, -0.05);
      pan(plane, 0.1, -0.05);
      const [xMin, xMax, yMin, yMax] = bounds(plane);
      expect(xMin).toBeCloseTo(reference.xMin, 13);
      expect(xMax).toBeCloseTo(reference.xMax, 13);
      expect(yMin).toBeCloseTo(reference.yMin, 13);
      expect(yMax).toBeCloseTo(reference.yMax, 13);
      expectInvariants(plane);
    }
  });

  it('ignores a factor that is not finite and positive', () => {
    const plane = startPlane();
    for (const factor of [0, -2, Infinity, NaN]) zoomOn(plane, factor, 10, 10);
    expect(plane).toEqual(startPlane());
  });
});

describe('zoomAt', () => {
  it('keeps the point under the pixel, at the start and at 1e-60', () => {
    const plane = startPlane();
    const bits = plane.center.bits + 64;
    const point = pointAt(plane, 123.25, 401, bits);
    zoomAt(plane, 1.5, 123.25, 401);
    expect(pixelError(plane, point, bits, 123.25, 401)).toBeLessThan(1e-9);

    expect(setCenterFromDecimal(plane, DEEP_RE, DEEP_IM)).toBe(true);
    setZoomLog10(plane, 60);
    const deepBits = plane.center.bits + 64;
    const deepPoint = pointAt(plane, 600, 7, deepBits);
    zoomAt(plane, 1 / 1.5, 600, 7);
    expect(pixelError(plane, deepPoint, deepBits, 600, 7)).toBeLessThan(1e-9);
  });

  it('zooms without limit: 200 doublings reach 2^200 with the point kept under the pixel at every step', () => {
    const plane = startPlane();
    for (let i = 0; i < 200; i++) {
      const bits = plane.center.bits + 64;
      const point = pointAt(plane, 400, 100, bits);
      zoomAt(plane, 2, 400, 100);
      expect(pixelError(plane, point, bits, 400, 100)).toBeLessThan(1e-9);
      expectInvariants(plane);
    }
    expect(zoomLog10(plane)).toBeCloseTo(200 * Math.log10(2), 9);
  });
});

describe('zoomLog10 and setZoomLog10', () => {
  it('is 0 at the start and round-trips at any depth', () => {
    expect(zoomLog10(startPlane())).toBe(0);
    for (const depth of [-1, 0, 3.7, 75, 400]) {
      const plane = startPlane();
      setZoomLog10(plane, depth);
      expect(zoomLog10(plane)).toBeCloseTo(depth, 9);
      expect(plane.spanY / plane.spanX).toBeCloseTo(3 / 3.5, 12);
      expectInvariants(plane);
      const { spanX, spanY, spanExp } = plane;
      setZoomLog10(plane, zoomLog10(plane));
      expect(plane.spanExp).toBe(spanExp);
      expect(plane.spanX).toBeCloseTo(spanX, 12);
      expect(plane.spanY).toBeCloseTo(spanY, 12);
    }
  });
});

describe('centerToDecimal and setCenterFromDecimal', () => {
  it('round-trips a 76-decimal center at 1e-75', () => {
    const plane = startPlane();
    setZoomLog10(plane, 75);
    expect(setCenterFromDecimal(plane, DEEP_RE, DEEP_IM)).toBe(true);
    expect(centerToDecimal(plane)).toEqual({ re: DEEP_RE, im: DEEP_IM });
  });

  it('keeps every digit of a center typed at the starting zoom, one part at a time, then zoomed in', () => {
    const plane = startPlane();
    expect(setCenterFromDecimal(plane, DEEP_RE, null)).toBe(true);
    expect(setCenterFromDecimal(plane, null, DEEP_IM)).toBe(true);
    setZoomLog10(plane, 75);
    expect(centerToDecimal(plane)).toEqual({ re: DEEP_RE, im: DEEP_IM });
  });

  it('keeps a center typed in scientific notation far below the current depth', () => {
    const plane = startPlane();
    expect(setCenterFromDecimal(plane, '1.5e-100', '-25E-61')).toBe(true);
    setZoomLog10(plane, 95);
    expect(centerToDecimal(plane)).toEqual({ re: `0.${'0'.repeat(99)}15`, im: `-0.${'0'.repeat(59)}25` });
  });

  it('gives about 6 decimals at the start', () => {
    expect(centerToDecimal(startPlane())).toEqual({ re: '-0.25', im: '0' });
    const plane = startPlane();
    expect(setCenterFromDecimal(plane, '0.1234567891', '-1')).toBe(true);
    expect(centerToDecimal(plane)).toEqual({ re: '0.123457', im: '-1' });
  });

  it('parses commas, scientific notation and the minus sign', () => {
    const plane = startPlane();
    expect(setCenterFromDecimal(plane, ' 1,5e-3 ', '\u22122.5E+1')).toBe(true);
    expect(fixedToDouble(plane.center.re, -plane.center.bits)).toBeCloseTo(0.0015, 17);
    expect(fixedToDouble(plane.center.im, -plane.center.bits)).toBe(-25);
    expect(setCenterFromDecimal(plane, '.5', '-7.')).toBe(true);
    expect(fixedToDouble(plane.center.re, -plane.center.bits)).toBe(0.5);
    expect(fixedToDouble(plane.center.im, -plane.center.bits)).toBe(-7);
  });

  it('rejects invalid input and leaves the plane untouched', () => {
    const plane = startPlane();
    for (const [re, im] of [
      ['abc', '0'],
      ['0', ''],
      ['1.2.3', '0'],
      ['e5', '0'],
      ['--1', '0'],
      ['0', '1e400'],
      ['0x10', '0'],
    ]) {
      expect(setCenterFromDecimal(plane, re!, im!)).toBe(false);
    }
    expect(plane).toEqual(startPlane());
  });
});

describe('autoIterations', () => {
  it('is the original 100 at the start and grows with depth', () => {
    expect(autoIterations(startPlane())).toBe(100);
    let previous = 100;
    for (const depth of [5, 15, 30, 60, 150]) {
      const plane = startPlane();
      setZoomLog10(plane, depth);
      const iterations = autoIterations(plane);
      expect(Number.isInteger(iterations)).toBe(true);
      expect(iterations).toBeGreaterThan(previous);
      previous = iterations;
    }
  });
});

describe('computeReferenceOrbit', () => {
  const bits = 128;
  const fixed = (d: number): bigint => doubleToFixed(d, bits);

  it('follows the double iteration, as hi + lo pairs', () => {
    const [cRe, cIm] = [-0.2, 0.1];
    const orbit = computeReferenceOrbit(fixed(cRe), fixed(cIm), bits, 50);
    expect(orbit.length).toBe(51);
    expect(orbit.escaped).toBe(false);
    let [re, im] = [0, 0];
    for (let n = 1; n <= 50; n++) {
      [re, im] = [re * re - im * im + cRe, 2 * re * im + cIm];
      const entry = orbit.data.subarray(4 * n, 4 * n + 4);
      expect(entry[0]! + entry[2]!).toBeCloseTo(re, 13);
      expect(entry[1]! + entry[3]!).toBeCloseTo(im, 13);
    }
  });

  it('stops at the first escaping entry', () => {
    // 0, 0.5, 0.75, 1.0625, 1.62890625, 3.1533...
    const orbit = computeReferenceOrbit(fixed(0.5), 0n, bits, 100);
    expect(orbit.length).toBe(6);
    expect(orbit.escaped).toBe(true);
    expect(orbit.data[20]).toBeCloseTo(3.1533355712890625, 6);
  });

  it('flags an orbit that escapes exactly at maxIterations', () => {
    expect(computeReferenceOrbit(fixed(0.5), 0n, bits, 5).escaped).toBe(true);
    expect(computeReferenceOrbit(fixed(0.5), 0n, bits, 4).escaped).toBe(false);
  });

  it('stores values below 2^-60 as mantissa and exponent', () => {
    const orbit = computeReferenceOrbit(fixed(2 ** -70 * 1.5), 0n, bits, 3);
    expect(Array.from(orbit.data.subarray(0, 4))).toEqual([0, 0, 0, ORBIT_TINY_MARK]);
    expect(Array.from(orbit.data.subarray(4, 8))).toEqual([1.5, 0, -70, ORBIT_TINY_MARK]);
  });
});
