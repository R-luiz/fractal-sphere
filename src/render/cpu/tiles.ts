// Pure computation of the CPU render path (./pool.ts): the screen-to-plane mapping in doubles, the
// layout of a progressive render (passes, bands of rows) and the calc of one band. Runs in the
// workers (./cpu.worker.ts) and in the tests. Nothing here allocates per pixel.
//
// Progressive layout: a render is a series of passes of step s = coarsest, coarsest / 2, ..., 1 (powers
// of two). The texel (k, l) of a pass of step s holds the full-resolution pixel
// (k s + sampleOffset(s), l s + sampleOffset(s)), in drawing-buffer pixels from the bottom-left corner.
// On-screen samples of a pass are also samples of the next one: each on-screen pixel is computed
// once over the whole render, `pixel` argument of the calc included (see reusedParity). The last
// block of a coarse pass may extend beyond the viewport; its sample may be outside it and is
// discarded when it no longer has a texel in a finer pass.
import type { Calc } from '../../fractol/calc';
import type { Camera, ViewMode } from '../../state';
import { cameraBasis } from '../camera';

/** What fixes the point of the plane seen at each pixel. */
export interface CpuView {
  mode: ViewMode;
  camera: Camera;
  /**
   * The plane in doubles: center and full ranges (x_max - x_min, y_max - y_min); width, height: the
   * plane's pixel grid (DeepPlane.width / height). The grid size cancels out of c = center + range *
   * (pixel / size - 0.5): the mapping works on pixel / size directly.
   */
  plane: { centerRe: number; centerIm: number; rangeX: number; rangeY: number; width: number; height: number };
  /** Output size: the drawing buffer, in pixels. */
  width: number;
  height: number;
}

/** A band of rows of one pass: texels (k, l), 0 <= k < width, y0 <= l < y0 + rows. */
export interface TileTask {
  step: number;
  /** Texels with both k and l of this parity are the previous pass's samples and are not computed; -1 for the first pass. */
  skip: number;
  /** Width of the pass, in texels. */
  width: number;
  y0: number;
  rows: number;
}

export interface PassPlan {
  step: number;
  /** Size of the pass in texels: ceil(output size / step). */
  width: number;
  height: number;
  skip: number;
  /** Bands covering every row once, in computing order: the middle of the screen first. */
  bands: TileTask[];
}

/** Samples computed between two looks at the clock in TileCalc.compute. */
const CHECK_EVERY = 32;

/** Pixel of the full image held by texel 0 of a pass of `step`, on each axis: the bits of step - 1 at even positions (binary 0101...). */
export function sampleOffset(step: number): number {
  return (step - 1) & 0x55555555;
}

/** Texels of a pass of `step` along an axis of `size` pixels. */
export function passSize(size: number, step: number): number {
  return Math.ceil(size / step);
}

/**
 * Parity of the texels (both coordinates) of a pass of `step` that hold the samples of the pass of
 * step 2 * step: sampleOffset(2 step) = sampleOffset(step) + reusedParity(step) * step.
 */
export function reusedParity(step: number): number {
  return step & 0x55555555 ? 1 : 0;
}

/**
 * The passes of a render of width x height pixels, from step `coarsest` (a power of two) down to 1.
 * A pass is cut into bands of at most `bandTexels` texels (one row at least), and into `minBands` bands
 * at least when it has the rows, so that every worker gets a share of the first pass.
 */
export function planPasses(width: number, height: number, coarsest: number, minBands: number, bandTexels: number): PassPlan[] {
  const passes: PassPlan[] = [];
  for (let step = coarsest; step >= 1; step /= 2) {
    const passWidth = passSize(width, step);
    const passHeight = passSize(height, step);
    const skip = step === coarsest ? -1 : reusedParity(step);
    const rowsPerBand = Math.max(1, Math.min(Math.floor(bandTexels / passWidth), Math.floor(passHeight / minBands)));
    const bands: TileTask[] = [];
    for (let y0 = 0; y0 < passHeight; y0 += rowsPerBand) {
      bands.push({ step, skip, width: passWidth, y0, rows: Math.min(rowsPerBand, passHeight - y0) });
    }
    const middle = passHeight / 2;
    bands.sort((a, b) => Math.abs(a.y0 + a.rows / 2 - middle) - Math.abs(b.y0 + b.rows / 2 - middle));
    passes.push({ step, width: passWidth, height: passHeight, skip, bands });
  }
  return passes;
}

/** Number of texels of the band that TileCalc.compute computes (all but the reused ones). */
export function computedSamples(task: TileTask): number {
  const { skip, width, y0, rows } = task;
  if (skip < 0) return width * rows;
  return width * rows - parityCount(y0, y0 + rows, skip) * parityCount(0, width, skip);
}

/** Integers n in [start, end) with n & 1 === parity. */
function parityCount(start: number, end: number, parity: number): number {
  return Math.floor((end - parity + 1) / 2) - Math.floor((start - parity + 1) / 2);
}

/**
 * Fills a pass's frame from the complete frame of the previous pass (step twice as large): every texel
 * takes the value of the previous texel covering it. This puts the previous samples where the pass
 * reuses them, and a preview of the rest until it is computed.
 */
export function upsample(source: Float32Array, sourceWidth: number, target: Float32Array, targetWidth: number, targetHeight: number): void {
  for (let l = 0; l < targetHeight; l++) {
    const row = l * targetWidth;
    // Rows 2j and 2j + 1 come from the same source row.
    if (l & 1) {
      target.copyWithin(row, row - targetWidth, row);
      continue;
    }
    const from = (l >> 1) * sourceWidth;
    for (let k = 0; k < targetWidth; k++) target[row + k] = source[from + (k >> 1)]!;
  }
}

/** Copies the texels a band computed (all but the reused ones) into its pass's frame. */
export function writeTile(frame: Float32Array, task: TileTask, tile: Float32Array): void {
  const { skip, width, y0, rows } = task;
  for (let r = 0; r < rows; r++) {
    const from = r * width;
    const to = (y0 + r) * width;
    if (((y0 + r) & 1) !== skip) {
      frame.set(tile.subarray(from, from + width), to);
      continue;
    }
    for (let k = 1 - skip; k < width; k += 2) frame[to + k] = tile[from + k]!;
  }
}

/**
 * The point of the plane seen at a point of the drawing buffer, in doubles, for one view: the mapping
 * of the direct shader (src/render/shader.ts) and of camera.ts screenToPlanePixel, with the per-view
 * constants computed once so that `set` allocates nothing.
 */
export class ScreenMap {
  /** Result of the last `set`: (px / plane.width - 0.5, py / plane.height - 0.5) for the plane pixel (px, py) seen. */
  u = 0;
  v = 0;

  private readonly flat: boolean;
  private readonly invWidth: number;
  private readonly invHeight: number;
  // Columns of the shader's uRay: right * tan(fov/2) * aspect, up * tan(fov/2), forward.
  private readonly rx: number;
  private readonly ry: number;
  private readonly rz: number;
  private readonly ux: number;
  private readonly uy: number;
  private readonly uz: number;
  private readonly fx: number;
  private readonly fy: number;
  private readonly fz: number;
  private readonly ex: number;
  private readonly ey: number;
  private readonly ez: number;
  /** |eye|^2 - 1 (uEyeC). */
  private readonly eyeC: number;

  constructor(view: CpuView) {
    const { camera } = view;
    const { forward, right, up } = cameraBasis(camera);
    const tanY = Math.tan(camera.fov / 2);
    const tanX = (view.width / view.height) * tanY;
    const [ex, ey, ez] = camera.position;
    this.flat = view.mode === 'flat';
    this.invWidth = 1 / view.width;
    this.invHeight = 1 / view.height;
    this.rx = right[0] * tanX;
    this.ry = right[1] * tanX;
    this.rz = right[2] * tanX;
    this.ux = up[0] * tanY;
    this.uy = up[1] * tanY;
    this.uz = up[2] * tanY;
    this.fx = forward[0];
    this.fy = forward[1];
    this.fz = forward[2];
    this.ex = ex;
    this.ey = ey;
    this.ez = ez;
    this.eyeC = ex * ex + ey * ey + ez * ez - 1;
  }

  /** Sets u, v for the buffer point (x, y), in pixels from the bottom-left corner: pixel centers are at + 0.5. */
  set(x: number, y: number): void {
    const sx = x * this.invWidth;
    const sy = y * this.invHeight;
    if (this.flat) {
      // pixel = (screen.x * width, (1 - screen.y) * height).
      this.u = sx - 0.5;
      this.v = 0.5 - sy;
      return;
    }
    const nx = 2 * sx - 1;
    const ny = 2 * sy - 1;
    let dx = this.rx * nx + this.ux * ny + this.fx;
    let dy = this.ry * nx + this.uy * ny + this.fy;
    let dz = this.rz * nx + this.uz * ny + this.fz;
    const inverse = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
    dx *= inverse;
    dy *= inverse;
    dz *= inverse;
    // Exit point of the ray through the unit sphere (camera.ts unitSphereExit).
    const b = this.ex * dx + this.ey * dy + this.ez * dz;
    const q = Math.sqrt(b * b - this.eyeC);
    const s = b <= 0 ? q - b : -this.eyeC / (b + q);
    const hx = this.ex + s * dx;
    const hy = this.ey + s * dy;
    const hz = this.ez + s * dz;
    // u = longitude / 2pi, v = -latitude / pi (camera.ts lonLatToUv minus 0.5); the latitude as the
    // shader's atan(y, |xz|), exact near the poles where asin(y) is not.
    this.u = Math.atan2(hx, -hz) / (2 * Math.PI);
    this.v = -Math.atan2(hy, Math.sqrt(hx * hx + hz * hz)) / Math.PI;
  }
}

/** Brings a difference of u across the longitude seam (u jumps by 1 there) back into [-0.5, 0.5]. */
function wrapU(du: number): number {
  return du > 0.5 ? du - 1 : du < -0.5 ? du + 1 : du;
}

/**
 * The calc of the bands of one job. Point of texel (k, l) of a pass of step s: c = center + range *
 * (u, v) at the full-resolution pixel center (k s + o + 0.5, l s + o + 0.5), o = sampleOffset(s).
 * `pixel`: the size in plane units of one full-resolution screen pixel there, the longer of the finite
 * differences of c to the right and to the upper neighbour.
 */
export class TileCalc {
  private readonly map: ScreenMap;
  private readonly calc: Calc;
  private readonly centerRe: number;
  private readonly centerIm: number;
  private readonly rangeX: number;
  private readonly rangeY: number;
  /** rangeY / rangeX: the pixel size is rangeX * |(du, ratio dv)|, with no underflow at any range. */
  private readonly ratio: number;
  // Step-1 bands: u and v of the pixels of the current row and of the row above, width + 1 of them
  // (the last is the right neighbour of the last texel).
  private rowU = new Float64Array(0);
  private rowV = new Float64Array(0);
  private aboveU = new Float64Array(0);
  private aboveV = new Float64Array(0);

  constructor(view: CpuView, calc: Calc) {
    this.map = new ScreenMap(view);
    this.calc = calc;
    this.centerRe = view.plane.centerRe;
    this.centerIm = view.plane.centerIm;
    this.rangeX = view.plane.rangeX;
    this.rangeY = view.plane.rangeY;
    this.ratio = this.rangeX === 0 ? 0 : this.rangeY / this.rangeX;
  }

  /**
   * Computes the texels of `task` into `out` (width * rows, row-major, reused texels left as they are)
   * from index `from` on, until done or until the clock passes `deadline` (performance.now() ms, looked
   * at every CHECK_EVERY samples). Returns the index of the first texel not computed: out.length once
   * done. A call with from > 0 must continue the call on the same task and `out` that returned it.
   */
  compute(task: TileTask, out: Float32Array, from: number, deadline: number): number {
    return task.step === 1 ? this.computeFine(task, out, from, deadline) : this.computeCoarse(task, out, from, deadline);
  }

  private pixel(du1: number, dv1: number, du2: number, dv2: number): number {
    // At zooms below the double range, retain a zero pixel size rather than producing 0 * NaN.
    if (this.rangeX === 0) return this.rangeY * Math.max(Math.abs(dv1), Math.abs(dv2));
    const ratio = this.ratio;
    const right = du1 * du1 + ratio * dv1 * (ratio * dv1);
    const above = du2 * du2 + ratio * dv2 * (ratio * dv2);
    return this.rangeX * Math.sqrt(Math.max(right, above));
  }

  /** Step >= 2: samples are pixels apart, each maps its own two neighbours. */
  private computeCoarse(task: TileTask, out: Float32Array, from: number, deadline: number): number {
    const { step, skip, width, y0, rows } = task;
    const map = this.map;
    const calc = this.calc;
    const offset = sampleOffset(step) + 0.5;
    const n = width * rows;
    let checked = 0;
    for (let i = from; i < n; i++) {
      const k = i % width;
      const l = y0 + (i - k) / width;
      if ((k & 1) === skip && (l & 1) === skip) continue;
      if (++checked === CHECK_EVERY) {
        checked = 0;
        if (performance.now() >= deadline) return i;
      }
      const x = k * step + offset;
      const y = l * step + offset;
      map.set(x, y);
      const u = map.u;
      const v = map.v;
      map.set(x + 1, y);
      const du1 = wrapU(map.u - u);
      const dv1 = map.v - v;
      map.set(x, y + 1);
      const du2 = wrapU(map.u - u);
      const dv2 = map.v - v;
      out[i] = calc(this.centerRe + this.rangeX * u, this.centerIm + this.rangeY * v, this.pixel(du1, dv1, du2, dv2));
    }
    return n;
  }

  /** Step 1: neighbours are the next texels; each row is mapped once, into rowU / rowV then aboveU / aboveV. */
  private computeFine(task: TileTask, out: Float32Array, from: number, deadline: number): number {
    const { skip, width, y0, rows } = task;
    const calc = this.calc;
    if (this.rowU.length <= width) {
      this.rowU = new Float64Array(width + 1);
      this.rowV = new Float64Array(width + 1);
      this.aboveU = new Float64Array(width + 1);
      this.aboveV = new Float64Array(width + 1);
    }
    let checked = 0;
    let r = Math.floor(from / width);
    let k = from - r * width;
    for (; r < rows; r++, k = 0) {
      const l = y0 + r;
      if (k === 0) {
        if (r === 0) this.mapRow(this.rowU, this.rowV, l + 0.5, width);
        this.mapRow(this.aboveU, this.aboveV, l + 1.5, width);
      }
      const rowU = this.rowU;
      const rowV = this.rowV;
      const aboveU = this.aboveU;
      const aboveV = this.aboveV;
      const skipRow = (l & 1) === skip;
      for (; k < width; k++) {
        if (skipRow && (k & 1) === skip) continue;
        if (++checked === CHECK_EVERY) {
          checked = 0;
          if (performance.now() >= deadline) return r * width + k;
        }
        const u = rowU[k]!;
        const v = rowV[k]!;
        const pixel = this.pixel(wrapU(rowU[k + 1]! - u), rowV[k + 1]! - v, wrapU(aboveU[k]! - u), aboveV[k]! - v);
        out[r * width + k] = calc(this.centerRe + this.rangeX * u, this.centerIm + this.rangeY * v, pixel);
      }
      this.rowU = aboveU;
      this.rowV = aboveV;
      this.aboveU = rowU;
      this.aboveV = rowV;
    }
    return width * rows;
  }

  /** u, v of the pixel centers (k + 0.5, y), k = 0 .. width. */
  private mapRow(us: Float64Array, vs: Float64Array, y: number, width: number): void {
    const map = this.map;
    for (let k = 0; k <= width; k++) {
      map.set(k + 0.5, y);
      us[k] = map.u;
      vs[k] = map.v;
    }
  }
}
