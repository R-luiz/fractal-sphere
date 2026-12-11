// The deep family shader mirrored in float32, an independent BigInt iteration, and test points
// refined by Newton's method so the comparison exercises the boundary at any zoom.
import { bitLength, doubleToFixed, fixedToDouble, roundShift } from './bigfixed';
import { FAMILY_INDEX, type FamilyIndex } from '../render/deepFamilyShader';
import { fastStepThreshold, type DeepConfig } from './deepFormula';
import { computeFamilyOrbit, exactFractionBits, ORBIT_MAX_ENTRIES, type FamilyOrbit } from './orbit';

const MIN_NORMAL = 2 ** -126;
/** float32 as the GPU computes: round to nearest, results below the normal range flushed to zero. */
function float32(x: number): number {
  const r = Math.fround(x);
  return Math.abs(r) < MIN_NORMAL ? 0 : r;
}

export interface PixelCount {
  iterations: number;
  escaped: boolean;
}

/** What one frame of the shader sees: its program, its uniforms and the orbit texture. */
export interface MirrorFrame {
  config: DeepConfig;
  orbit: FamilyOrbit;
  spanExp: number;
  iterations: number;
  startAtC?: boolean;
  testAfter?: boolean;
  index?: FamilyIndex;
}

const NONE = -1073741824;
const FAR = 100;
const scratch = new DataView(new ArrayBuffer(8));

function pow2(e: number): number {
  return e < -126 ? 0 : 2 ** Math.min(e, 127);
}

/** e with |x| in [2^e, 2^(e+1)), for a normal x. */
function exponentOf(x: number): number {
  scratch.setFloat64(0, x);
  return ((scratch.getUint32(0) >>> 20) & 0x7ff) - 1023;
}

interface TraceEntry {
  m: number;
  x: number;
  y: number;
  exponent: number;
}

interface PixelValue extends PixelCount {
  value: number;
}

function mirrorIndex(index: FamilyIndex, i: number, x: number, y: number, e: number, maxIter: number): number {
  const { mode, logtOffsets } = index;
  const r = float32;
  const div = r(index.divisor);
  const norm = (a: number, b: number): number => r(r(a * a) + r(b * b));
  if (mode === FAMILY_INDEX.iter) return i;
  let delta: number;
  if (mode === FAMILY_INDEX.logt) {
    if (Number.isNaN(div)) return 0;
    const k = r(norm(r(x * pow2(e)), r(y * pow2(e))) * 1000);
    if (!(k >= 0 && k < 6001)) return i;
    const bucket = Math.trunc(k / 1000);
    if (bucket < 2) return 0;
    delta = logtOffsets[bucket - 2]!;
  } else if (mode === FAMILY_INDEX.logLogI) {
    if (i <= 1) return 0;
    delta = Math.floor(r(r(Math.log(r(Math.log(i)))) / div));
  } else {
    const magnitude = norm(x, y);
    if (!(magnitude > 0)) return 0;
    const scale = Math.max(Math.abs(x), Math.abs(y));
    const logSq = Number.isFinite(magnitude) ? r(Math.log(magnitude)) :
      r(r(Math.log(norm(r(x / scale), r(y / scale)))) + r(2 * r(Math.log(scale))));
    let logMag = r(logSq + r(e * r(2 * Math.LN2)));
    if (logMag >= r(Math.log(Number.MAX_VALUE))) return 0;
    if (mode === FAMILY_INDEX.abs) logMag = r(logMag * 0.5);
    if (!(logMag > 0)) return 0;
    delta = Math.floor(r(1 - r(r(Math.log(logMag)) / div)));
  }
  const m = i + delta;
  return m >= 1 && m < 2 ** 31 ? Math.min(m, maxIter) : 0;
}

/**
 * main() of the deep family shader for the pixel whose offset from the reference point is
 * dc * 2^spanExp (dc as the shader computes it, float32). `trace`, when given, records the
 * reference entry and unconverted delta at each bailout test.
 */
export function mirrorPixel(frame: MirrorFrame, dcx: number, dcy: number, trace: TraceEntry[] | null = null): PixelValue {
  const { config, orbit, spanExp } = frame;
  const P = config.power;
  const burn = config.burn;
  const julia = config.julia;
  const startAtC = !julia && frame.startAtC;
  const testAfter = frame.testAfter ?? false;
  const bailout = config.bailout === null ? null : Math.fround(config.bailout);
  const theta = fastStepThreshold(P);
  const data = orbit.data;
  const r = float32;

  const cmulX = (ax: number, ay: number, bx: number, by: number): number => r(r(ax * bx) - r(ay * by));
  const cmulY = (ax: number, ay: number, bx: number, by: number): number => r(r(ax * by) + r(ay * bx));
  const dot = (x: number, y: number): number => r(r(x * x) + r(y * y));
  const escapes = (x: number, y: number): boolean => {
    const mag2 = dot(x, y);
    const mag = bailout === null ? r(Math.sqrt(mag2)) : mag2;
    const bound = bailout ?? 2;
    return testAfter ? mag > bound : !(mag < bound);
  };
  const exit = (steps: number, x: number, y: number, e: number): PixelValue => {
    const i = steps - Number(testAfter);
    return { iterations: i, escaped: true, value: frame.index ? mirrorIndex(frame.index, i, x, y, e, frame.iterations) : i };
  };
  // quotient(a, b) of the shader.
  let qx = 0;
  let qy = 0;
  const quotient = (ax: number, ay: number, bx: number, by: number): void => {
    let sx = r(ax + bx);
    let sy = r(ay + by);
    let anx = ax;
    let any = ay;
    for (let n = 2; n < P; n++) {
      const tx = cmulX(anx, any, ax, ay);
      any = cmulY(anx, any, ax, ay);
      anx = tx;
      const ux = r(cmulX(bx, by, sx, sy) + anx);
      sy = r(cmulY(bx, by, sx, sy) + any);
      sx = ux;
    }
    qx = sx;
    qy = sy;
  };
  const foldDiff = (zk: number, d: number): number => {
    const s = r(zk + d);
    if (zk > 0) return s >= 0 ? d : r(-d - r(2 * zk));
    if (zk < 0) return s <= 0 ? -d : r(d + r(2 * zk));
    return Math.abs(d);
  };

  let wx = julia || startAtC ? dcx : 0;
  let wy = julia || startAtC ? dcy : 0;
  let k = spanExp;
  let sk = 0;
  let dk = 0;
  let fast = false;
  const renormalize = (): void => {
    const largest = Math.max(Math.abs(wx), Math.abs(wy));
    if (largest === 0) {
      k = spanExp;
    } else {
      const e = exponentOf(largest);
      wx = r(wx * pow2(-e));
      wy = r(wy * pow2(-e));
      k += e;
    }
    sk = pow2(k);
    dk = pow2(spanExp - k);
    fast = julia || spanExp - k <= 30;
  };
  renormalize();

  let iterations = 0;
  let m = startAtC ? 1 : 0;
  let last = orbit.last;
  while (iterations < frame.iterations || testAfter) {
    if (trace && trace.length === iterations) trace.push({ m, x: wx, y: wy, exponent: k });
    let tx = data[4 * m]!;
    let ty = data[4 * m + 1]!;
    let ezx = data[4 * m + 2]!;
    let ezy = data[4 * m + 3]!;
    const zfx = r(tx * pow2(ezx));
    const zfy = r(ty * pow2(ezy));
    if (fast && k < 120 && (iterations !== 0 || !(julia || startAtC)) && Math.max(Math.abs(zfx), Math.abs(zfy)) >= theta) {
      const deltaX = r(wx * sk);
      const deltaY = r(wy * sk);
      const zx = r(zfx + deltaX);
      const zy = r(zfy + deltaY);
      if (iterations !== 0 && escapes(zx, zy)) return exit(iterations, zx, zy, 0);
      if (iterations === frame.iterations) break;
      if (dot(zx, zy) < dot(deltaX, deltaY) || m >= last) {
        wx = zx;
        wy = zy;
        k = 0;
        m = orbit.critBase;
        last = orbit.critLast;
        renormalize();
        continue;
      }
      let ux = wx;
      let uy = wy;
      let refX = zfx;
      let refY = zfy;
      if (burn) {
        ux = foldDiff(r(tx * pow2(Math.min(ezx - k, FAR))), wx);
        uy = foldDiff(r(ty * pow2(Math.min(ezy - k, FAR))), wy);
        refX = Math.abs(zfx);
        refY = Math.abs(zfy);
      }
      quotient(refX, refY, r(refX + r(ux * sk)), r(refY + r(uy * sk)));
      wx = cmulX(ux, uy, qx, qy);
      wy = cmulY(ux, uy, qx, qy);
      if (!julia) {
        wx = r(wx + r(dk * dcx));
        wy = r(wy + r(dk * dcy));
      }
      m++;
      iterations++;
      const largest = Math.max(Math.abs(wx), Math.abs(wy));
      if (largest > 256 || largest < 0.00390625) renormalize();
      continue;
    }

    let ex = tx === 0 ? NONE : ezx + exponentOf(tx);
    let ey = ty === 0 ? NONE : ezy + exponentOf(ty);
    let rr = Math.max(ex, ey, wx === 0 && wy === 0 ? NONE : k + exponentOf(Math.max(Math.abs(wx), Math.abs(wy))));
    let rebase = m >= last;
    if (rr !== NONE) {
      rr += 1;
      const drx = r(wx * pow2(k - rr));
      const dry = r(wy * pow2(k - rr));
      const zrx = r(r(tx * pow2(ezx - rr)) + drx);
      const zry = r(r(ty * pow2(ezy - rr)) + dry);
      if (iterations !== 0 && escapes(r(zrx * pow2(rr)), r(zry * pow2(rr)))) return exit(iterations, zrx, zry, rr);
      rebase = rebase || dot(zrx, zry) < dot(drx, dry);
      if (rebase) {
        wx = zrx;
        wy = zry;
        k = rr;
      }
    }
    if (iterations === frame.iterations) break;
    if (rebase) {
      m = orbit.critBase;
      last = orbit.critLast;
      tx = 0;
      ty = 0;
      ezx = 0;
      ezy = 0;
      ex = NONE;
      ey = NONE;
      renormalize();
    }
    let ux = wx;
    let uy = wy;
    if (burn) {
      ux = foldDiff(r(tx * pow2(Math.min(ezx - k, FAR))), wx);
      uy = foldDiff(r(ty * pow2(Math.min(ezy - k, FAR))), wy);
    }
    let e1 = NONE;
    let px = 0;
    let py = 0;
    if (ux !== 0 || uy !== 0) {
      const s = Math.max(ex, ey, k + exponentOf(Math.max(Math.abs(ux), Math.abs(uy)))) + 1;
      let refX = r(tx * pow2(ezx - s));
      let refY = r(ty * pow2(ezy - s));
      if (burn) {
        refX = Math.abs(refX);
        refY = Math.abs(refY);
      }
      const scale = pow2(k - s);
      quotient(refX, refY, r(refX + r(ux * scale)), r(refY + r(uy * scale)));
      px = cmulX(ux, uy, qx, qy);
      py = cmulY(ux, uy, qx, qy);
      if (px !== 0 || py !== 0) e1 = k + s * (P - 1);
    }
    const e3 = julia || (dcx === 0 && dcy === 0) ? NONE : spanExp;
    const e = Math.max(e1, e3);
    if (e === NONE) {
      wx = 0;
      wy = 0;
    } else {
      wx = r(r(px * pow2(e1 - e)) + r(dcx * pow2(e3 - e)));
      wy = r(r(py * pow2(e1 - e)) + r(dcy * pow2(e3 - e)));
      k = e;
    }
    m++;
    iterations++;
    renormalize();
  }
  if (trace && trace.length === iterations) trace.push({ m, x: wx, y: wy, exponent: k });
  return { iterations, escaped: false, value: frame.iterations };
}

/**
 * Independent fixed-point step: the C's P - 1 products, not the reference orbit's binary
 * powering or the shader's perturbation quotient. The caller supplies the scaled constant c.
 */
function exactStep(config: DeepConfig, [x, y]: Vec, [cx, cy]: Vec, B: bigint): Vec {
  const bx = config.burn && x < 0n ? -x : x;
  const by = config.burn && y < 0n ? -y : y;
  let px = bx;
  let py = by;
  for (let n = 1; n < config.power; n++) {
    const t = (px * bx - py * by) >> B;
    py = (px * by + py * bx) >> B;
    px = t;
  }
  return [px + cx, py + cy];
}

/**
 * The C loop in fixed point with `bits` fractional bits, from z0 with constant c:
 * The first step is untested, then the loop stops when |z|^2 >= T or it reaches the cap.
 * fold(z)^P uses the C's P - 1 products (pow_c / pow_i), T = 4 for 'abs2' (module(z) < 2).
 */
function exactPixel(config: DeepConfig, z: Vec, c: Vec, bits: number, iterations: number): PixelCount {
  const B = BigInt(bits);
  const limit = doubleToFixed(config.bailout ?? 4, 2 * bits);
  for (let i = 0; i < iterations; i++) {
    if (i !== 0 && squaredNorm(z) >= limit) return { iterations: i, escaped: true };
    z = exactStep(config, z, c, B);
  }
  return { iterations, escaped: false };
}

type Vec = [bigint, bigint];

/**
 * One step z -> fold(z)^P + c with the derivatives of z along two parameters (columns dX, dY of the
 * real Jacobian), plus (dcX, dcY) for c's own: fold multiplies a column's components by the signs,
 * the power multiplies it by P fold(z)^(P-1) as a complex number.
 */
function stepWithJacobian(z: Vec, dX: Vec, dY: Vec, c: Vec, dcX: Vec, dcY: Vec, power: number, burn: boolean, B: bigint): [Vec, Vec, Vec] {
  const sx = burn && z[0] < 0n ? -1n : 1n;
  const sy = burn && z[1] < 0n ? -1n : 1n;
  const w: Vec = [sx * z[0], sy * z[1]];
  const mul = (a: Vec, b: Vec): Vec => [(a[0] * b[0] - a[1] * b[1]) >> B, (a[0] * b[1] + a[1] * b[0]) >> B];
  let q = w;
  for (let n = 2; n < power; n++) q = mul(q, w);
  const p = mul(q, w);
  const slope: Vec = [BigInt(power) * q[0], BigInt(power) * q[1]];
  const nX = mul(slope, [sx * dX[0], sy * dX[1]]);
  const nY = mul(slope, [sx * dY[0], sy * dY[1]]);
  return [
    [p[0] + c[0], p[1] + c[1]],
    [nX[0] + dcX[0], nX[1] + dcX[1]],
    [nY[0] + dcY[0], nY[1] + dcY[1]],
  ];
}

/** x - J^-1 g for the 2x2 real Jacobian with columns (jX, jY), in fixed point with B fractional bits. */
function newtonUpdate(x: Vec, g: Vec, jX: Vec, jY: Vec, B: bigint): Vec {
  const det = (jX[0] * jY[1] - jY[0] * jX[1]) >> B;
  const dx = (jY[1] * g[0] - jY[0] * g[1]) / det;
  const dy = (jX[0] * g[1] - jX[1] * g[0]) / det;
  return [x[0] - dx, x[1] - dy];
}

/**
 * The Misiurewicz point near `seed` where z_(k+1)(c) = z_k(c) for the Mandelbrot type (z_0 = 0),
 * with `bits` fractional bits: a boundary point with structure at every depth.
 */
export function misiurewiczPoint(seed: readonly [number, number], k: number, power: number, burn: boolean, bits: number): Vec {
  const B = BigInt(bits);
  const one = 1n << B;
  let c: Vec = [doubleToFixed(seed[0], bits), doubleToFixed(seed[1], bits)];
  for (let round = 0; round < 12; round++) {
    let z: Vec = [0n, 0n];
    let dX: Vec = [0n, 0n];
    let dY: Vec = [0n, 0n];
    let zk = z;
    let kX = dX;
    let kY = dY;
    for (let i = 0; i <= k; i++) {
      if (i === k) {
        zk = z;
        kX = dX;
        kY = dY;
      }
      [z, dX, dY] = stepWithJacobian(z, dX, dY, c, [one, 0n], [0n, one], power, burn, B);
    }
    c = newtonUpdate(c, [z[0] - zk[0], z[1] - zk[1]], [dX[0] - kX[0], dX[1] - kX[1]], [dY[0] - kY[0], dY[1] - kY[1]], B);
  }
  return c;
}

/** The fixed point of z -> fold(z)^P + c near `seed`, c exact, with `bits` fractional bits. */
export function juliaFixedPoint(seed: readonly [number, number], c: readonly [number, number], power: number, burn: boolean, bits: number): Vec {
  const B = BigInt(bits);
  const one = 1n << B;
  const cFixed: Vec = [doubleToFixed(c[0], bits), doubleToFixed(c[1], bits)];
  let z: Vec = [doubleToFixed(seed[0], bits), doubleToFixed(seed[1], bits)];
  for (let round = 0; round < 12; round++) {
    const [f, dX, dY] = stepWithJacobian(z, [one, 0n], [0n, one], cFixed, [0n, 0n], [0n, 0n], power, burn, B);
    z = newtonUpdate(z, [f[0] - z[0], f[1] - z[1]], [dX[0] - one, dX[1]], [dY[0], dY[1] - one], B);
  }
  return z;
}

/** One view of the comparison: a point to look at, its depth and how pixels are laid out. */
export interface ViewCase {
  config: DeepConfig;
  /** The view's center, with pointBits fractional bits. */
  point: Vec;
  pointBits: number;
  /** The view spans 3.5 x 3 * 10^-depth. */
  depth: number;
  iterations: number;
  /** false: a grid over the flat view; true: scattered pixels with a uv origin away from the center (sphere mode). */
  sphere: boolean;
  /** Pixels: grid side, or count when scattered. */
  pixels: number;
  seed: number;
}

export interface CaseReport {
  pixels: number;
  /** The float32 mirror gives the exact count. */
  agree: number;
  /** Mismatches where the exact count itself changes with 64 more bits: no ground truth. */
  unstable: number;
  /** Mismatches for which every traced shader step and test is consistent with float32 roundoff. */
  sensitive: number;
  wrong: Array<{ dc: [number, number]; mirror: PixelCount; exact: PixelCount; residual: string }>;
}

function squaredNorm([x, y]: Vec): bigint {
  return x * x + y * y;
}

/** log2 of a fixed-point complex magnitude, even when it is below double's exponent range. */
function magnitudeLog2([x, y]: Vec, bits: number): number {
  const e = Math.max(bitLength(x), bitLength(y));
  if (e === 0) return -Infinity;
  return e - bits + Math.log2(Math.hypot(fixedToDouble(x, -e), fixedToDouble(y, -e)));
}

/**
 * Check a mismatched trajectory locally against the exact step. A wrong count on a chaotic
 * trajectory is explainable only when the shader's entire trajectory is attainable with small
 * per-step rounding, not just when random noise somewhere could change the count.
 */
function firstResidual(
  config: DeepConfig, trace: TraceEntry[], result: PixelCount, references: Vec[], c: Vec, dc: Vec, bits: number,
): string | null {
  const B = BigInt(bits);
  const threshold = config.bailout ?? 4;
  const limit = doubleToFixed(threshold, 2 * bits);
  const dcLog = magnitudeLog2(dc, bits);
  const ulp = 2 ** -24;
  let expected: Vec | null = null;
  let stepLog = -Infinity;
  let fixedRoundoff = 0n;
  for (const [i, { m, x, y, exponent }] of trace.entries()) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return `nonfinite delta at step ${i}`;
    const ref = references[m]!;
    const d: Vec = [doubleToFixed(x, bits + exponent), doubleToFixed(y, bits + exponent)];
    const z: Vec = [ref[0] + d[0], ref[1] + d[1]];
    const dLog = magnitudeLog2(d, bits);
    if (expected !== null) {
      // The quotient sums P terms, each with at most O(P) float32 operations. Scale the roundoff
      // by the step's terms, not by |Z| alone, which could hide lost perturbations at deep zoom.
      const e = Math.max(stepLog, dLog, dcLog);
      const roundoff = fixedRoundoff + (e === -Infinity ? 0n : doubleToFixed(8 * config.power ** 2 * ulp, bits + Math.ceil(e)));
      const dx = z[0] - expected[0];
      const dy = z[1] - expected[1];
      if (dx > roundoff || dx < -roundoff || dy > roundoff || dy < -roundoff) {
        return `step ${i}: residual ${magnitudeLog2([dx, dy], bits)}, scale ${e} (log2)`;
      }
    }
    if (i === result.iterations && !result.escaped) break;
    const norm = squaredNorm(z);
    if (i !== 0 && (norm >= limit) !== (i === result.iterations && result.escaped)) {
      const diff = norm - limit;
      // The escape test reconstructs Z + delta in float32; its squared norm and threshold round.
      const scale = Math.max(magnitudeLog2(ref, bits), magnitudeLog2(z, bits), dLog, 0.5 * Math.log2(threshold));
      const roundoff = doubleToFixed(16 * ulp, 2 * bits + Math.ceil(2 * scale));
      if (diff > roundoff || diff < -roundoff) return `bailout at step ${i}`;
    }
    if (i === result.iterations) break;
    expected = exactStep(config, z, c, B);
    const powerLog = (config.power - 1) * Math.max(magnitudeLog2(ref, bits), magnitudeLog2(z, bits));
    stepLog = dLog + powerLog;
    // On a deeply contracting orbit the float32 delta can out-range even the oracle. Allow for
    // snapping delta and truncating the P - 1 fixed-point products, in units of the oracle's LSB.
    fixedRoundoff = BigInt(4 * config.power + 2) << BigInt(Math.ceil(Math.max(0, powerLog)));
  }
  return null;
}
/**
 * Renders the view's pixels with the float32 mirror, from the family orbit of a reference point
 * 0.11 x -0.07 spans away from the center (as the renderer does after a pan), and compares them
 * with the exact iteration at the pixel the shader computes (reference + dc * 2^spanExp).
 */
export function compareView(view: ViewCase): CaseReport {
  const { config } = view;
  const scale = 10 ** -view.depth;
  const spanExp = Math.floor(Math.log2(scale));
  const unit = scale * 2 ** -spanExp;
  const spanX = 3.5 * unit;
  const spanY = 3 * unit;
  // The renderer's orbit request (requestOrbit in src/render/renderer.ts).
  let bits = Math.max(64, Math.ceil((96 - spanExp) / 32) * 32);
  if (config.julia) bits = Math.max(bits, Math.ceil(Math.max(exactFractionBits(config.c1), exactFractionBits(config.c2)) / 32) * 32);
  const centerRe = roundShift(view.point[0], view.pointBits - bits);
  const centerIm = roundShift(view.point[1], view.pointBits - bits);
  const refRe = centerRe + doubleToFixed(0.11 * spanX, spanExp + bits);
  const refIm = centerIm + doubleToFixed(-0.07 * spanY, spanExp + bits);
  const cap = config.julia ? ORBIT_MAX_ENTRIES / 2 : ORBIT_MAX_ENTRIES;
  const orbit = computeFamilyOrbit(refRe, refIm, bits, Math.min(cap - 1, Math.ceil(view.iterations * 1.25)), config);
  const frame: MirrorFrame = { config, orbit, spanExp, iterations: view.iterations };
  const offsetX = fixedToDouble(centerRe - refRe, -bits - spanExp);
  const offsetY = fixedToDouble(centerIm - refIm, -bits - spanExp);

  let state = view.seed >>> 0 || 1;
  const random = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32 - 0.5;
  };
  const u0 = view.sphere ? random() : 0;
  const v0 = view.sphere ? random() : 0;
  const refOffsetX = Math.fround(offsetX + spanX * u0);
  const refOffsetY = Math.fround(offsetY + spanY * v0);
  const span32X = Math.fround(spanX);
  const span32Y = Math.fround(spanY);
  const uvs: Array<[number, number]> = [];
  if (view.sphere) {
    for (let i = 0; i < view.pixels; i++) uvs.push([Math.fround(random() - u0), Math.fround(random() - v0)]);
  } else {
    for (let j = 0; j < view.pixels; j++) {
      for (let i = 0; i < view.pixels; i++) uvs.push([Math.fround((i + 0.5) / view.pixels - 0.5), Math.fround(0.5 - (j + 0.5) / view.pixels)]);
    }
    if (view.pixels % 2 === 0) uvs.push([0, 0]);
  }

  const exactBits = bits + 64;
  const extra = BigInt(exactBits - bits);
  const ref: Vec = [refRe << extra, refIm << extra];
  const constant: Vec = [doubleToFixed(config.c1, exactBits), doubleToFixed(config.c2, exactBits)];
  const pixelOffset = (dcx: number, dcy: number, precision: number): Vec =>
    [doubleToFixed(dcx, spanExp + precision), doubleToFixed(dcy, spanExp + precision)];
  const exactAt = (dcx: number, dcy: number, precision: number): PixelCount => {
    const shift = BigInt(precision - exactBits);
    const d = pixelOffset(dcx, dcy, precision);
    const pixel: Vec = [(ref[0] << shift) + d[0], (ref[1] << shift) + d[1]];
    return config.julia
      ? exactPixel(config, pixel, [constant[0] << shift, constant[1] << shift], precision, view.iterations)
      : exactPixel(config, [0n, 0n], pixel, precision, view.iterations);
  };
  const same = (a: PixelCount, b: PixelCount): boolean => a.iterations === b.iterations && a.escaped === b.escaped;
  let references: Vec[] | null = null;
  const traceReferences = (): Vec[] => {
    const refs: Vec[] = [];
    const c = config.julia ? constant : ref;
    let z: Vec = config.julia ? ref : [0n, 0n];
    for (let m = 0; m < orbit.length; m++) {
      if (config.julia && m === orbit.critBase) z = [0n, 0n];
      refs.push(z);
      if (m !== orbit.last && m !== orbit.critLast) z = exactStep(config, z, c, BigInt(exactBits));
    }
    return refs;
  };

  const report: CaseReport = { pixels: uvs.length, agree: 0, unstable: 0, sensitive: 0, wrong: [] };
  for (const [uvx, uvy] of uvs) {
    const dcx = float32(refOffsetX + float32(span32X * uvx));
    const dcy = float32(refOffsetY + float32(span32Y * uvy));
    const mirror = mirrorPixel(frame, dcx, dcy);
    const exact = exactAt(dcx, dcy, exactBits);
    if (same(mirror, exact)) {
      report.agree++;
      continue;
    }
    if (!same(exact, exactAt(dcx, dcy, exactBits + 64))) {
      report.unstable++;
      continue;
    }
    const trace: TraceEntry[] = [];
    mirrorPixel(frame, dcx, dcy, trace);
    const d = pixelOffset(dcx, dcy, exactBits);
    const c: Vec = config.julia ? constant : [ref[0] + d[0], ref[1] + d[1]];
    const residual = firstResidual(config, trace, mirror, references ??= traceReferences(), c, config.julia ? [0n, 0n] : d, exactBits);
    if (residual === null) report.sensitive++;
    else report.wrong.push({ dc: [dcx, dcy], mirror, exact, residual });
  }
  return report;
}
