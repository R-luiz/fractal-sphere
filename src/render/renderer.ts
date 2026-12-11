import type { FractolColors } from '../fractol/colorTypes';
import { buildPalette } from '../fractol/colors';
import { isOriginalFormula, ORIGINAL_FORMULA, type Formula } from '../fractol/types';
import { fixedToDouble, roundShift } from '../math/bigfixed';
import { deepConfig, type DeepConfig } from '../math/deepFormula';
import { exactFractionBits, ORBIT_MAX_ENTRIES, ORBIT_ROW, type OrbitFormula } from '../math/orbit';
import type { AppState, DeepPlane, Store } from '../state';
import { cameraBasis, directionToLonLat, unitSphereExit, type Vec3 } from './camera';
import { createCpuPath, type CpuFrame, type CpuJob, type CpuPath } from './cpu/pool';
import { deepFamilyFragmentShader, deepFamilyProgramKey, writeFamilyIndex, type FamilyIndex } from './deepFamilyShader';
import type { OrbitRequest, OrbitResult } from './orbit.worker';
import { DEEP_FRAGMENT_SHADER, DIRECT_FRAGMENT_SHADER, PALETTE_INDEX, VERTEX_SHADER } from './shader';
import { VALUE_FRAGMENT_SHADER } from './valueTextureShader';

const PATH_INDEX = { direct: 0, deep: 1, family: 2, cpu: 3 } as const;

export interface RenderStatus {
  /** Original programs (direct and deep), perturbation for the extended family, or double CPU values. */
  path: keyof typeof PATH_INDEX;
  /** The current view is waiting for its reference orbit or for the CPU render to finish. */
  computing: boolean;
  /** CPU pixels are closer than a double-precision step at this view's scale. */
  precisionLimited: boolean;
  /** App palette smoothing needs the GPU escape orbit and does not apply to gray/fractol palettes. */
  smoothApplies: boolean;
}

export interface Renderer {
  /** Called after each drawn frame with the GPU-side frame time in ms (or CPU draw time if timer queries are unavailable). */
  onFrame: ((ms: number) => void) | null;
  /** Called when any render status changes. */
  onStatus: ((status: RenderStatus) => void) | null;
  dispose(): void;
}

/** The direct path is used while two neighboring screen pixels are at least this many float32 steps of c apart. */
const DIRECT_MIN_ULPS = 32;
/** In the direct path, the reference orbit is prepared ahead once the switch is this close (zoom factor). */
const PREFETCH_ZOOM = 16;
/** Fractional bits of a new reference orbit beyond the span's binary exponent (2^-96 of the span). */
const ORBIT_GUARD_BITS = 96;
/** An orbit stays usable while it has at least this many bits beyond the span's exponent. */
const ORBIT_MIN_GUARD_BITS = 56;
/** An orbit stays usable while its reference point is within this many spans of the plane center... */
const ORBIT_REACH_SPANS = 4;
/** ...and within this many screen pixels (float32 sums of offsets keep 2^-8 pixel accuracy there). */
const ORBIT_REACH_PIXELS = 2 ** 16;
/** A new orbit covers this many times the current iteration count, so raising it reuses the orbit. */
const ORBIT_ITERATION_HEADROOM = 1.25;
/**
 * Long frames are drawn as several draw calls (horizontal bands): a GPU that can only preempt between
 * primitives then never runs one for seconds. A band covers at most BAND_WORK pixel-iterations (worst
 * case, every pixel inside the set) but at least BAND_MIN_PIXELS, so each band still fills the GPU.
 */
const BAND_WORK = 2 ** 30;
const BAND_MIN_PIXELS = 2 ** 18;
const SAMPLE_KEY_LENGTH = 18;
const FRAME_KEY_LENGTH = SAMPLE_KEY_LENGTH + 7;
const FORMULA_FIELDS = Object.keys(ORIGINAL_FORMULA) as (keyof Formula)[];

/** The part of EXT_disjoint_timer_query_webgl2 the renderer uses (absent from the DOM typings). */
interface TimerQueryExtension {
  readonly TIME_ELAPSED_EXT: GLenum;
  readonly GPU_DISJOINT_EXT: GLenum;
}

type Locations<Names extends string> = Record<Names, WebGLUniformLocation | null>;

const COLOR_UNIFORMS = ['uPalette', 'uCycle', 'uOffset'] as const;
const COMMON_UNIFORMS = ['uInvResolution', 'uRay', 'uEye', 'uEyeC', 'uSphereFrame', 'uFlat', ...COLOR_UNIFORMS, 'uSmooth'] as const;
const DIRECT_UNIFORMS = [
  ...COMMON_UNIFORMS,
  'uPlane.xMin',
  'uPlane.xMax',
  'uPlane.yMin',
  'uPlane.yMax',
  'uPlane.width',
  'uPlane.height',
  'uPlane.iterations',
  'uLonLat0',
] as const;
const DEEP_UNIFORMS = [
  ...COMMON_UNIFORMS,
  'uIterations',
  'uSpan',
  'uSpanExp',
  'uRefOffset',
  'uSeam',
  'uRefPoint',
  'uOrbit',
  'uOrbitLast',
] as const;
const FAMILY_UNIFORMS = [
  ...DEEP_UNIFORMS, 'uCritBase', 'uCritLast', 'uBailout', 'uJuliaC', 'uStartAtC', 'uTestAfter',
  'uIndexMode', 'uIndexDivisor', 'uLogtOffsets[0]', 'uFractolPalette',
] as const;
const VALUE_UNIFORMS = [...COLOR_UNIFORMS, 'uIterations', 'uFractolPalette', 'uValues', 'uStep', 'uKoch'] as const;

interface Program<Names extends string> {
  program: WebGLProgram;
  uniforms: Locations<Names>;
}

interface SizedTexture {
  texture: WebGLTexture;
  width: number;
  height: number;
}

interface PaletteTexture extends SizedTexture {
  colors: FractolColors;
  iterations: number;
  version: number;
}

interface ValueProgram extends SizedTexture, Program<(typeof VALUE_UNIFORMS)[number]> {
  version: number;
}

/** Everything that dies with the WebGL context and is rebuilt when it is restored. */
interface GpuResources {
  direct: Program<(typeof DIRECT_UNIFORMS)[number]>;
  deep: Program<(typeof DEEP_UNIFORMS)[number]>;
  /** Programs of ./deepFamilyShader.ts, built on first use, by deepFamilyProgramKey. */
  family: Map<string, Program<(typeof FAMILY_UNIFORMS)[number]>>;
  orbitTexture: WebGLTexture;
  palette: PaletteTexture | null;
  values: ValueProgram | null;
  maxTextureSize: number;
  timer: TimerQueryExtension | null;
}

/** A finished reference orbit (`ms` aside): Z_n of the point (re + i im) / 2^bits. */
type Orbit = OrbitResult;

/** Subscribes to the store itself and redraws only when state or canvas size changed. Throws Error with a readable message if WebGL2 is unavailable. */
export function createRenderer(canvas: HTMLCanvasElement, store: Store): Renderer {
  const context = canvas.getContext('webgl2', {
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    powerPreference: 'high-performance',
    desynchronized: true,
  });
  if (!context) throw new Error('WebGL2 is not available in this browser or on this GPU, so the fractal cannot be drawn.');
  const gl: WebGL2RenderingContext = context;

  let gpu: GpuResources | null = createGpuResources(gl);
  // Canvas content size in device pixels, from the ResizeObserver.
  let deviceWidth = Math.round(canvas.clientWidth * devicePixelRatio);
  let deviceHeight = Math.round(canvas.clientHeight * devicePixelRatio);
  let dirty = false;
  let frameId = 0;
  // Timer queries in flight, oldest first, and finished ones kept for reuse.
  const pendingQueries: WebGLQuery[] = [];
  const freeQueries: WebGLQuery[] = [];
  // Everything a frame depends on; a draw is skipped when nothing changed since the last one.
  const frameKey = new Float64Array(FRAME_KEY_LENGTH);
  const drawnKey = new Float64Array(FRAME_KEY_LENGTH).fill(NaN);
  let drawnRe: bigint | null = null;
  let drawnIm: bigint | null = null;
  const basis: { forward: Vec3; right: Vec3; up: Vec3 } = { forward: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0] };
  const centerHit: Vec3 = [0, 0, 0];
  const lonLat: [number, number] = [0, 0];
  const rayMatrix = new Float32Array(9);
  const formula: Formula = { ...ORIGINAL_FORMULA };
  let formulaVersion = 0;
  let original = true;
  let familyConfig = deepConfig(formula);
  const familyIndex: FamilyIndex = { mode: 0, divisor: 1, logtOffsets: new Int32Array(5) };
  let indexVersion = -1;
  let lastIndexColorint = 0;

  const cpuKey = new Float64Array(SAMPLE_KEY_LENGTH);
  let cpuRe: bigint | null = null;
  let cpuIm: bigint | null = null;
  let cpu: CpuPath | null = null;
  let cpuSerial = 0;
  let cpuFrame: CpuFrame | null = null;
  let cpuFrameVersion = 0;
  // The pool snapshots the input before returning, including when a worker is still starting up.
  const cpuJob: CpuJob = {
    formula, maxIter: 0, colorint: 0, mode: 'flat', camera: store.state.camera,
    plane: { centerRe: 0, centerIm: 0, rangeX: 0, rangeY: 0, width: 0, height: 0 },
    width: 0, height: 0,
  };

  // Reference orbits: the latest finished one (also kept on the CPU for context restoration) and the request in flight.
  let worker: Worker | null = null;
  let orbit: Orbit | null = null;
  let request: OrbitRequest | null = null;
  let nextRequestId = 1;
  let status: RenderStatus | null = null;

  const renderer: Renderer = { onFrame: null, onStatus: null, dispose };

  function draw(): void {
    if (!gpu || deviceWidth === 0 || deviceHeight === 0) return;
    const state = store.state;
    const { plane, coloring } = state;
    refreshFormula(state.formula);
    const legacy = original && coloring.palette !== 'fractol';
    const family = legacy ? null : familyConfig;
    const useCpu = !legacy && family === null;
    const drawable = plane.iterations > 0;
    const koch = formula.kind === 'koch';
    const smoothApplies = !useCpu && coloring.palette !== 'gray' && coloring.palette !== 'fractol';
    const indexColorint = formula.kind === 'escape' && formula.cosColorint === 'live' &&
      (formula.index === 'logCosInt' || formula.index === 'logCos' || formula.index === 'logt') ? state.fractol.colorint : 0;
    let width = Math.max(1, Math.round(deviceWidth * state.renderScale));
    let height = Math.max(1, Math.round(deviceHeight * state.renderScale));
    if (useCpu) {
      // The final R32F pass must fit in a texture, and the worker maps the actual buffer's pixels.
      resizeCanvas(Math.min(width, gpu.maxTextureSize), Math.min(height, gpu.maxTextureSize));
      width = gl.drawingBufferWidth;
      height = gl.drawingBufferHeight;
    }
    const spacing = minPixelSpacing(state, width, height);
    const spacingLog2 = Math.log2(spacing) + plane.spanExp;
    // log2 of (pixel spacing / float32 step of c) over the direct path's limit.
    const directMargin = legacy ? spacingLog2 - Math.log2(DIRECT_MIN_ULPS) - floatStepLog2(plane, 23) : 0;
    const path = useCpu ? 'cpu' : family ? 'family' : directMargin < 0 ? 'deep' : 'direct';

    writeSampleKey(state, width, height, indexColorint);
    if (useCpu && drawable) {
      if (!cpu || cpuRe !== plane.center.re || cpuIm !== plane.center.im || keyChanged(cpuKey)) {
        startCpuJob(state, width, height);
      }
      setStatus(path, cpu!.busy, spacingLog2 < floatStepLog2(plane, 52), smoothApplies);
      if (!cpuFrame) return;
    } else {
      stopCpu();
    }

    let usable: Orbit | null = null;
    let offsetX = 0;
    let offsetY = 0;
    if (drawable && !useCpu && (path !== 'direct' || directMargin < Math.log2(PREFETCH_ZOOM))) {
      const reach = Math.min(ORBIT_REACH_SPANS * Math.max(plane.spanX, plane.spanY), ORBIT_REACH_PIXELS * spacing);
      const start = family && !family.julia && formula.startAtC ? 1 : 0;
      const needed = Math.min(plane.iterations + start, orbitEntries(family) - 1);
      if (orbit && sameOrbitFormula(orbit.formula, family) && orbitCovers(orbit.bits, orbit.covered, plane, needed)) {
        offsetX = fixedDifference(plane.center.re, plane.center.bits, orbit.re, orbit.bits, plane.spanExp);
        offsetY = fixedDifference(plane.center.im, plane.center.bits, orbit.im, orbit.bits, plane.spanExp);
        if (Math.max(Math.abs(offsetX), Math.abs(offsetY)) <= reach) usable = orbit;
      }
      if (!usable && !requestCovers(plane, family, needed, reach)) requestOrbit(plane, family);
      if (path !== 'direct' && !usable) {
        // Keep the last frame (and the canvas size) until the orbit arrives.
        setStatus(path, true, false, smoothApplies);
        return;
      }
    }
    if (!useCpu || !drawable) setStatus(path, false, false, smoothApplies);
    const palette = drawable && !koch && coloring.palette === 'fractol' ? updatePalette(gpu, state.fractol, plane.iterations) : null;
    if (!writeFrameKey(state, path, path === 'direct' ? 0 : (usable?.id ?? 0), palette?.version ?? 0, smoothApplies)) return;
    if (!useCpu) resizeCanvas(width, height);

    const start = performance.now();
    const bufferWidth = gl.drawingBufferWidth;
    const bufferHeight = gl.drawingBufferHeight;
    gl.viewport(0, 0, bufferWidth, bufferHeight);
    const timer = gpu.timer;
    const query = timer ? (freeQueries.pop() ?? gl.createQuery()) : null;
    if (timer && query) gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
    if (!drawable) {
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    } else if (cpuFrame) {
      uploadValueUniforms(gpu, state, cpuFrame);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else {
      if (usable && family) uploadFamilyUniforms(gpu, family, state, bufferWidth, bufferHeight, usable, offsetX, offsetY, indexColorint);
      else if (usable && path === 'deep') uploadDeepUniforms(gpu, gpu.deep, state, bufferWidth, bufferHeight, usable, offsetX, offsetY);
      else uploadDirectUniforms(gpu, state, bufferWidth, bufferHeight);
      drawBands(bufferWidth, bufferHeight, plane.iterations);
    }
    if (timer && query) {
      gl.endQuery(timer.TIME_ELAPSED_EXT);
      pendingQueries.push(query);
      // Results arrive in a later frame: keep polling until they do.
      scheduleFrame();
    } else {
      renderer.onFrame?.(performance.now() - start);
    }
  }

  /** The fullscreen triangle, in equal horizontal bands (see BAND_WORK), one draw call each. */
  function drawBands(width: number, height: number, iterations: number): void {
    const pixels = width * height;
    const bands = Math.min(Math.ceil((pixels * iterations) / BAND_WORK), Math.floor(pixels / BAND_MIN_PIXELS), height);
    if (bands <= 1) {
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return;
    }
    const rows = Math.ceil(height / bands);
    gl.enable(gl.SCISSOR_TEST);
    for (let y = 0; y < height; y += rows) {
      gl.scissor(0, y, width, Math.min(rows, height - y));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.SCISSOR_TEST);
  }

  function setStatus(path: RenderStatus['path'], computing: boolean, precisionLimited: boolean, smoothApplies: boolean): void {
    if (status && status.path === path && status.computing === computing &&
        status.precisionLimited === precisionLimited && status.smoothApplies === smoothApplies) return;
    status = { path, computing, precisionLimited, smoothApplies };
    renderer.onStatus?.(status);
  }

  function resizeCanvas(width: number, height: number): void {
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  }

  function refreshFormula(next: Formula): void {
    for (const field of FORMULA_FIELDS) {
      if (Object.is(formula[field], next[field])) continue;
      Object.assign(formula, next);
      formulaVersion++;
      original = isOriginalFormula(formula);
      familyConfig = deepConfig(formula);
      break;
    }
  }

  function startCpuJob(state: AppState, width: number, height: number): void {
    if (!cpu) {
      cpu = createCpuPath();
      cpu.onFrame = (next) => {
        if (next.serial !== cpuSerial) return;
        cpuFrame = next;
        cpuFrameVersion++;
        requestDraw();
      };
      cpu.onError = requestDraw;
    }
    const { plane } = state;
    cpuJob.maxIter = plane.iterations;
    cpuJob.colorint = state.fractol.colorint;
    cpuJob.mode = state.mode;
    cpuJob.camera = state.camera;
    cpuJob.width = width;
    cpuJob.height = height;
    cpuJob.plane.centerRe = fixedToDouble(plane.center.re, -plane.center.bits);
    cpuJob.plane.centerIm = fixedToDouble(plane.center.im, -plane.center.bits);
    const scale = 2 ** plane.spanExp;
    cpuJob.plane.rangeX = plane.spanX * scale;
    cpuJob.plane.rangeY = plane.spanY * scale;
    cpuJob.plane.width = plane.width;
    cpuJob.plane.height = plane.height;
    cpuFrame = null;
    cpuSerial = cpu.render(cpuJob);
    cpuRe = plane.center.re;
    cpuIm = plane.center.im;
    for (let i = 0; i < SAMPLE_KEY_LENGTH; i++) cpuKey[i] = frameKey[i]!;
  }

  function stopCpu(): void {
    if (!cpu) return;
    cpu.dispose();
    cpu = null;
    cpuFrame = null;
    cpuSerial = 0;
  }

  /** True when the request in flight will give an orbit usable for this view. */
  function requestCovers(plane: DeepPlane, family: DeepConfig | null, iterations: number, reach: number): boolean {
    if (!request || !sameOrbitFormula(request.formula, family) || !orbitCovers(request.bits, request.maxIterations, plane, iterations)) {
      return false;
    }
    const x = fixedDifference(plane.center.re, plane.center.bits, request.re, request.bits, plane.spanExp);
    const y = fixedDifference(plane.center.im, plane.center.bits, request.im, request.bits, plane.spanExp);
    return Math.max(Math.abs(x), Math.abs(y)) <= reach;
  }

  /**
   * Asks the worker for the orbit of the plane center (the family's orbits, or the original's for
   * null); supersedes the request in flight.
   */
  function requestOrbit(plane: DeepPlane, family: DeepConfig | null): void {
    let bits = Math.max(64, Math.ceil((ORBIT_GUARD_BITS - plane.spanExp) / 32) * 32);
    // The Julia constant enters the orbits exactly.
    if (family?.julia) bits = Math.max(bits, Math.ceil(Math.max(exactFractionBits(family.c1), exactFractionBits(family.c2)) / 32) * 32);
    const shift = plane.center.bits - bits;
    request = {
      id: nextRequestId++,
      re: roundShift(plane.center.re, shift),
      im: roundShift(plane.center.im, shift),
      bits,
      maxIterations: Math.min(orbitEntries(family) - 1, Math.ceil(plane.iterations * ORBIT_ITERATION_HEADROOM)),
      // The bailout plays no part in the orbits (see FAMILY_ORBIT_ESCAPE).
      formula: family,
    };
    if (!worker) {
      worker = new Worker(new URL('./orbit.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = onOrbit;
      worker.onerror = (event) => console.error('Reference orbit worker failed:', event.message);
    }
    worker.postMessage(request);
  }

  function onOrbit(event: MessageEvent<OrbitResult>): void {
    const result = event.data;
    if (request && result.id === request.id) request = null;
    // A superseded result is still newer than the current orbit, and may serve the current view.
    if (orbit && result.id < orbit.id) return;
    orbit = result;
    if (gpu) uploadOrbit(gpu, orbit);
    requestDraw();
  }

  /** Prefix shared by the GPU draw key and the CPU job key (which ignores palette presentation). */
  function writeSampleKey(state: AppState, width: number, height: number, indexColorint: number): void {
    const { plane, camera } = state;
    const flat = state.mode === 'flat';
    frameKey[0] = flat ? 1 : 0;
    frameKey[1] = plane.spanX;
    frameKey[2] = plane.spanY;
    frameKey[3] = plane.spanExp;
    frameKey[4] = plane.center.bits;
    frameKey[5] = plane.width;
    frameKey[6] = plane.height;
    frameKey[7] = plane.iterations;
    frameKey[8] = flat ? 0 : camera.yaw;
    frameKey[9] = flat ? 0 : camera.pitch;
    frameKey[10] = flat ? 0 : camera.fov;
    frameKey[11] = flat ? 0 : camera.position[0];
    frameKey[12] = flat ? 0 : camera.position[1];
    frameKey[13] = flat ? 0 : camera.position[2];
    frameKey[14] = width;
    frameKey[15] = height;
    frameKey[16] = formulaVersion;
    frameKey[17] = indexColorint;
  }

  function keyChanged(key: Float64Array): boolean {
    for (let i = 0; i < key.length; i++) if (!Object.is(frameKey[i], key[i])) return true;
    return false;
  }

  /** Completes the key; commits it only when something to draw changed. */
  function writeFrameKey(state: AppState, path: RenderStatus['path'], orbitId: number, paletteVersion: number, smoothApplies: boolean): boolean {
    const { plane, coloring } = state;
    const palette = formula.kind === 'koch' ? 0 : PALETTE_INDEX[coloring.palette];
    const cyclic = palette > 0 && palette !== PALETTE_INDEX.fractol;
    frameKey[18] = palette;
    frameKey[19] = cyclic ? coloring.cycle : 0;
    frameKey[20] = cyclic ? coloring.offset : 0;
    frameKey[21] = smoothApplies && coloring.smooth ? 1 : 0;
    frameKey[22] = PATH_INDEX[path];
    frameKey[23] = path === 'cpu' ? cpuFrameVersion : orbitId;
    frameKey[24] = paletteVersion;
    if (drawnRe === plane.center.re && drawnIm === plane.center.im && !keyChanged(drawnKey)) return false;
    drawnKey.set(frameKey);
    drawnRe = plane.center.re;
    drawnIm = plane.center.im;
    return true;
  }

  function uploadColorUniforms(u: Locations<(typeof COLOR_UNIFORMS)[number]>, coloring: AppState['coloring']): void {
    gl.uniform1i(u.uPalette, PALETTE_INDEX[coloring.palette]);
    gl.uniform1f(u.uCycle, coloring.cycle);
    gl.uniform1f(u.uOffset, coloring.offset);
  }

  /** Uploads the uniforms the GPU orbit programs share and writes lonLat of the screen center. */
  function uploadCommonUniforms(u: Locations<(typeof COMMON_UNIFORMS)[number]>, state: AppState, width: number, height: number): void {
    const { camera, coloring } = state;
    const { forward, right, up } = cameraBasis(camera, basis);
    const tanY = Math.tan(camera.fov / 2);
    const tanX = (width / height) * tanY;
    rayMatrix[0] = right[0] * tanX;
    rayMatrix[1] = right[1] * tanX;
    rayMatrix[2] = right[2] * tanX;
    rayMatrix[3] = up[0] * tanY;
    rayMatrix[4] = up[1] * tanY;
    rayMatrix[5] = up[2] * tanY;
    rayMatrix[6] = forward[0];
    rayMatrix[7] = forward[1];
    rayMatrix[8] = forward[2];
    const [x, y, z] = camera.position;

    gl.uniform2f(u.uInvResolution, 1 / width, 1 / height);
    gl.uniformMatrix3fv(u.uRay, false, rayMatrix);
    gl.uniform3f(u.uEye, x, y, z);
    gl.uniform1f(u.uEyeC, x * x + y * y + z * z - 1);
    directionToLonLat(unitSphereExit(camera.position, forward, centerHit), lonLat);
    gl.uniform4f(u.uSphereFrame, Math.cos(lonLat[0]), Math.sin(lonLat[0]), Math.cos(lonLat[1]), Math.sin(lonLat[1]));
    gl.uniform1i(u.uFlat, state.mode === 'flat' ? 1 : 0);
    uploadColorUniforms(u, coloring);
    gl.uniform1i(u.uSmooth, coloring.smooth ? 1 : 0);
  }

  function uploadDirectUniforms(resources: GpuResources, state: AppState, width: number, height: number): void {
    const { program, uniforms: u } = resources.direct;
    gl.useProgram(program);
    uploadCommonUniforms(u, state, width, height);
    gl.uniform2f(u.uLonLat0, lonLat[0], lonLat[1]);
    const { plane } = state;
    // The original bounds, center -+ range / 2, rounded to float by the upload.
    const centerRe = fixedToDouble(plane.center.re, -plane.center.bits);
    const centerIm = fixedToDouble(plane.center.im, -plane.center.bits);
    const halfX = plane.spanX * 2 ** (plane.spanExp - 1);
    const halfY = plane.spanY * 2 ** (plane.spanExp - 1);
    gl.uniform1f(u['uPlane.xMin'], centerRe - halfX);
    gl.uniform1f(u['uPlane.xMax'], centerRe + halfX);
    gl.uniform1f(u['uPlane.yMin'], centerIm - halfY);
    gl.uniform1f(u['uPlane.yMax'], centerIm + halfY);
    gl.uniform1f(u['uPlane.width'], plane.width);
    gl.uniform1f(u['uPlane.height'], plane.height);
    gl.uniform1i(u['uPlane.iterations'], plane.iterations);
  }

  /** Uploads the uniforms of the deep program, and those the family programs share with it. */
  function uploadDeepUniforms(
    resources: GpuResources,
    deepProgram: Program<(typeof DEEP_UNIFORMS)[number]>,
    state: AppState,
    width: number,
    height: number,
    used: Orbit,
    offsetX: number,
    offsetY: number,
  ): void {
    const { program, uniforms: u } = deepProgram;
    gl.useProgram(program);
    uploadCommonUniforms(u, state, width, height);
    const { plane } = state;
    // uv origin (see the deep shader's uRefOffset): (u, v) offset of the screen-center point from the plane center.
    const u0 = state.mode === 'flat' ? 0 : lonLat[0] / (2 * Math.PI);
    const v0 = state.mode === 'flat' ? 0 : -lonLat[1] / Math.PI;
    gl.uniform1i(u.uIterations, plane.iterations);
    gl.uniform2f(u.uSpan, plane.spanX, plane.spanY);
    gl.uniform1i(u.uSpanExp, plane.spanExp);
    gl.uniform2f(u.uRefOffset, offsetX + plane.spanX * u0, offsetY + plane.spanY * v0);
    gl.uniform2f(u.uSeam, 0.5 - u0, -0.5 - u0);
    if (u.uRefPoint !== null) gl.uniform2f(u.uRefPoint, fixedToDouble(used.re, -used.bits), fixedToDouble(used.im, -used.bits));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, resources.orbitTexture);
    gl.uniform1i(u.uOrbit, 0);
    gl.uniform1i(u.uOrbitLast, used.last);
  }

  function uploadFamilyUniforms(
    resources: GpuResources,
    family: DeepConfig,
    state: AppState,
    width: number,
    height: number,
    used: Orbit,
    offsetX: number,
    offsetY: number,
    indexColorint: number,
  ): void {
    const familyProgram = programOfFamily(gl, resources, family);
    uploadDeepUniforms(resources, familyProgram, state, width, height, used, offsetX, offsetY);
    const u = familyProgram.uniforms;
    gl.uniform1i(u.uCritBase, used.critBase);
    gl.uniform1i(u.uCritLast, used.critLast);
    if (family.bailout !== null) gl.uniform1f(u.uBailout, family.bailout);
    if (family.julia) gl.uniform2f(u.uJuliaC, family.c1, family.c2);
    gl.uniform1i(u.uStartAtC, formula.startAtC ? 1 : 0);
    gl.uniform1i(u.uTestAfter, formula.testAfter ? 1 : 0);
    if (indexVersion !== formulaVersion || lastIndexColorint !== indexColorint) {
      writeFamilyIndex(familyIndex, formula, indexColorint);
      indexVersion = formulaVersion;
      lastIndexColorint = indexColorint;
    }
    gl.uniform1i(u.uIndexMode, familyIndex.mode);
    gl.uniform1f(u.uIndexDivisor, familyIndex.divisor);
    if (formula.index === 'logt') gl.uniform1iv(u['uLogtOffsets[0]'], familyIndex.logtOffsets);
    bindPalette(resources, u.uFractolPalette);
  }

  function uploadValueUniforms(resources: GpuResources, state: AppState, source: CpuFrame): void {
    gl.activeTexture(gl.TEXTURE0);
    const value = resources.values ??= {
      ...createProgram(gl, VALUE_FRAGMENT_SHADER, VALUE_UNIFORMS),
      texture: createSampleTexture(gl), width: 0, height: 0, version: 0,
    };
    const { uniforms: u } = value;
    gl.useProgram(value.program);
    gl.bindTexture(gl.TEXTURE_2D, value.texture);
    if (value.version !== cpuFrameVersion) {
      if (value.width !== source.width || value.height !== source.height) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, source.width, source.height, 0, gl.RED, gl.FLOAT, source.data);
        value.width = source.width;
        value.height = source.height;
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, source.width, source.height, gl.RED, gl.FLOAT, source.data);
      }
      value.version = cpuFrameVersion;
    }
    gl.uniform1i(u.uValues, 0);
    gl.uniform1i(u.uStep, source.step);
    gl.uniform1i(u.uIterations, state.plane.iterations);
    gl.uniform1i(u.uKoch, formula.kind === 'koch' ? 1 : 0);
    uploadColorUniforms(u, state.coloring);
    bindPalette(resources, u.uFractolPalette);
  }

  function updatePalette(resources: GpuResources, colors: FractolColors, iterations: number): PaletteTexture {
    const palette = resources.palette;
    if (palette && palette.iterations === iterations && samePalette(palette.colors, colors)) return palette;
    const data = buildPalette(colors, iterations);
    const width = Math.min(iterations + 1, resources.maxTextureSize);
    const fullRows = Math.floor((iterations + 1) / width);
    const tail = (iterations + 1) % width;
    const height = fullRows + (tail ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1);
    const target = palette ?? {
      texture: createSampleTexture(gl), width: 0, height: 0, version: 0, colors: { ...colors }, iterations,
    };
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    const resize = target.width !== width || target.height !== height;
    if (resize) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, tail ? null : data);
      target.width = width;
      target.height = height;
    }
    if (!resize || tail) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, fullRows, gl.RGBA, gl.UNSIGNED_BYTE, data);
    // Upload the partial final row without allocating padded palette data.
    if (tail) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, fullRows, tail, 1, gl.RGBA, gl.UNSIGNED_BYTE, data, fullRows * width * 4);
    Object.assign(target.colors, colors);
    target.iterations = iterations;
    target.version++;
    resources.palette = target;
    return target;
  }

  function bindPalette(resources: GpuResources, sampler: WebGLUniformLocation | null): void {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, resources.palette?.texture ?? null);
    gl.uniform1i(sampler, 1);
  }

  function uploadOrbit(resources: GpuResources, source: Orbit): void {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, resources.orbitTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, ORBIT_ROW, Math.ceil(source.length / ORBIT_ROW), 0, gl.RGBA, gl.FLOAT, source.data);
  }

  function pollTimerQueries(): void {
    const timer = gpu?.timer;
    if (!timer || pendingQueries.length === 0) return;
    // Reading GPU_DISJOINT_EXT also clears it; a disjoint event voids every result in flight.
    const disjoint: boolean = gl.getParameter(timer.GPU_DISJOINT_EXT);
    while (pendingQueries.length > 0) {
      const query = pendingQueries[0]!;
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break;
      pendingQueries.shift();
      const nanoseconds: number = gl.getQueryParameter(query, gl.QUERY_RESULT);
      freeQueries.push(query);
      if (!disjoint) renderer.onFrame?.(nanoseconds / 1e6);
    }
  }

  function frame(): void {
    frameId = 0;
    pollTimerQueries();
    if (dirty) {
      dirty = false;
      draw();
    }
    if (pendingQueries.length > 0) scheduleFrame();
  }

  function scheduleFrame(): void {
    if (frameId === 0) frameId = requestAnimationFrame(frame);
  }

  function requestDraw(): void {
    dirty = true;
    scheduleFrame();
  }

  const resizeObserver = new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    const devicePixels = entry.devicePixelContentBoxSize?.[0];
    if (devicePixels) {
      deviceWidth = devicePixels.inlineSize;
      deviceHeight = devicePixels.blockSize;
    } else {
      deviceWidth = Math.round(entry.contentRect.width * devicePixelRatio);
      deviceHeight = Math.round(entry.contentRect.height * devicePixelRatio);
    }
    // Resize callbacks run before paint: drawing now avoids showing one stretched frame.
    dirty = false;
    draw();
  });
  // Without device-pixel-content-box, a devicePixelRatio change at constant CSS size (browser
  // zoom, another monitor) fires no resize: the resolution media query reports it instead.
  let resolutionQuery: MediaQueryList | null = null;
  function watchResolution(): void {
    resolutionQuery?.removeEventListener('change', onResolutionChange);
    resolutionQuery = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    resolutionQuery.addEventListener('change', onResolutionChange);
  }
  function onResolutionChange(): void {
    watchResolution();
    const rect = canvas.getBoundingClientRect();
    deviceWidth = Math.round(rect.width * devicePixelRatio);
    deviceHeight = Math.round(rect.height * devicePixelRatio);
    requestDraw();
  }
  try {
    resizeObserver.observe(canvas, { box: 'device-pixel-content-box' });
  } catch {
    resizeObserver.observe(canvas);
    watchResolution();
  }

  function onContextLost(event: Event): void {
    // preventDefault tells the browser the page will handle restoration.
    event.preventDefault();
    gpu = null;
    pendingQueries.length = 0;
    freeQueries.length = 0;
  }
  function onContextRestored(): void {
    gpu = createGpuResources(gl);
    if (orbit) uploadOrbit(gpu, orbit);
    drawnKey.fill(NaN);
    requestDraw();
  }
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  const unsubscribe = store.subscribe(requestDraw);
  requestDraw();

  function dispose(): void {
    unsubscribe();
    resizeObserver.disconnect();
    resolutionQuery?.removeEventListener('change', onResolutionChange);
    canvas.removeEventListener('webglcontextlost', onContextLost);
    canvas.removeEventListener('webglcontextrestored', onContextRestored);
    if (frameId !== 0) cancelAnimationFrame(frameId);
    frameId = 0;
    worker?.terminate();
    worker = null;
    request = null;
    orbit = null;
    stopCpu();
    if (gpu) {
      for (const query of pendingQueries) gl.deleteQuery(query);
      for (const query of freeQueries) gl.deleteQuery(query);
      gl.deleteProgram(gpu.direct.program);
      gl.deleteProgram(gpu.deep.program);
      for (const familyProgram of gpu.family.values()) gl.deleteProgram(familyProgram.program);
      gl.deleteTexture(gpu.orbitTexture);
      gl.deleteTexture(gpu.palette?.texture ?? null);
      if (gpu.values) {
        gl.deleteProgram(gpu.values.program);
        gl.deleteTexture(gpu.values.texture);
      }
    }
    pendingQueries.length = 0;
    freeQueries.length = 0;
    gpu = null;
  }

  return renderer;
}

/**
 * True when an orbit of the given precision and iteration coverage serves the plane: at least
 * ORBIT_MIN_GUARD_BITS fractional bits beyond the span, and entries for `iterations` (or escaped).
 */
function orbitCovers(bits: number, coveredIterations: number, plane: DeepPlane, iterations: number): boolean {
  return bits >= ORBIT_MIN_GUARD_BITS - plane.spanExp && coveredIterations >= iterations;
}

/** Most entries one orbit of the family holds (a Julia formula's two orbits share the storage). */
function orbitEntries(family: DeepConfig | null): number {
  return family?.julia ? ORBIT_MAX_ENTRIES / 2 : ORBIT_MAX_ENTRIES;
}

/** True when the two describe the same orbits (null: the original iteration). */
function sameOrbitFormula(a: OrbitFormula | null, b: OrbitFormula | null): boolean {
  if (a === null || b === null) return a === b;
  return a.power === b.power && a.burn === b.burn && a.julia === b.julia && a.c1 === b.c1 && a.c2 === b.c2;
}

function samePalette(a: FractolColors, b: FractolColors): boolean {
  if (a.algo !== b.algo || a.variant !== b.variant || a.colorint !== b.colorint || a.builtIter !== b.builtIter) return false;
  if (a.segments === b.segments) return true;
  if (a.segments.length !== b.segments.length) return false;
  for (let i = 0; i < a.segments.length; i++) {
    const x = a.segments[i]!;
    const y = b.segments[i]!;
    if (x.seed !== y.seed || x.scale !== y.scale || x.length !== y.length) return false;
  }
  return true;
}

/** (a / 2^aBits - b / 2^bBits) / 2^exponent as a double, exact up to its rounding. */
function fixedDifference(a: bigint, aBits: number, b: bigint, bBits: number, exponent: number): number {
  const bits = Math.max(aBits, bBits);
  const difference = (a << BigInt(bits - aBits)) - (b << BigInt(bits - bBits));
  return fixedToDouble(difference, -bits - exponent);
}

/**
 * log2 of the floating-point step (ulp) of the largest coordinate the plane shows, at least
 * that of 1: the iteration's own values reach 2 anyway. Fraction bits: 23 (float), 52 (double).
 */
function floatStepLog2(plane: DeepPlane, fractionBits: number): number {
  const halfX = plane.spanX * 2 ** (plane.spanExp - 1);
  const halfY = plane.spanY * 2 ** (plane.spanExp - 1);
  const largest = Math.max(
    1,
    Math.abs(fixedToDouble(plane.center.re, -plane.center.bits)) + halfX,
    Math.abs(fixedToDouble(plane.center.im, -plane.center.bits)) + halfY,
  );
  return Math.floor(Math.log2(largest)) - fractionBits;
}

/**
 * Lower bound of the distance between the plane points seen by two neighboring screen pixels, in
 * units of 2^spanExp, anywhere on screen. Flat: range / canvas size. Sphere: the smallest angle
 * between neighboring rays (tan(fov/2) * 2 / height at the center, shrunk by 1 + tan^2 toward the
 * corners), times the shortest eye-to-wall distance 1 - |eye|, as longitude (range / 2pi per radian)
 * or latitude (range / pi per radian).
 */
function minPixelSpacing(state: AppState, width: number, height: number): number {
  const { plane, camera } = state;
  if (state.mode === 'flat') return Math.min(plane.spanX / width, plane.spanY / height);
  const tanY = Math.tan(camera.fov / 2);
  const tanX = (width / height) * tanY;
  const angle = (2 * tanY) / height / (1 + tanX * tanX + tanY * tanY);
  const [x, y, z] = camera.position;
  const arc = angle * (1 - Math.hypot(x, y, z));
  return arc * Math.min(plane.spanX / (2 * Math.PI), plane.spanY / Math.PI);
}

function createGpuResources(gl: WebGL2RenderingContext): GpuResources {
  // The output is already an exact byte value (see the fragment shaders); dithering must not move it.
  gl.disable(gl.DITHER);
  gl.activeTexture(gl.TEXTURE0);
  const orbitTexture = createSampleTexture(gl);
  return {
    direct: createProgram(gl, DIRECT_FRAGMENT_SHADER, DIRECT_UNIFORMS),
    deep: createProgram(gl, DEEP_FRAGMENT_SHADER, DEEP_UNIFORMS),
    family: new Map(),
    orbitTexture,
    palette: null,
    values: null,
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    timer: gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExtension | null,
  };
}

function createSampleTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  // Float textures use texelFetch only; NEAREST keeps them complete without float filtering.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

/** The family's program, compiled on first use. */
function programOfFamily(gl: WebGL2RenderingContext, resources: GpuResources, family: DeepConfig): Program<(typeof FAMILY_UNIFORMS)[number]> {
  const key = deepFamilyProgramKey(family);
  let program = resources.family.get(key);
  if (!program) {
    program = createProgram(gl, deepFamilyFragmentShader(family), FAMILY_UNIFORMS);
    resources.family.set(key, program);
  }
  return program;
}

function createProgram<Names extends string>(gl: WebGL2RenderingContext, fragmentSource: string, names: readonly Names[]): Program<Names> {
  const program = linkProgram(gl, VERTEX_SHADER, fragmentSource);
  const uniforms = {} as Locations<Names>;
  for (const name of names) uniforms[name] = gl.getUniformLocation(program, name);
  return { program, uniforms };
}

function linkProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram {
  const program = gl.createProgram();
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.detachShader(program, vertex);
  gl.detachShader(program, fragment);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`The fractal shader program failed to link: ${log}`);
  }
  return program;
}

function compileShader(gl: WebGL2RenderingContext, type: GLenum, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('The WebGL context was lost while creating the fractal shaders.');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    const stage = type === gl.VERTEX_SHADER ? 'vertex' : 'fragment';
    throw new Error(`The fractal ${stage} shader failed to compile: ${log}`);
  }
  return shader;
}
