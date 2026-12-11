import { fixedToDouble, roundShift } from '../math/bigfixed';
import { ORBIT_MAX_ENTRIES, ORBIT_ROW } from '../math/orbit';
import type { AppState, DeepPlane, Store } from '../state';
import { cameraBasis, directionToLonLat, unitSphereExit } from './camera';
import type { OrbitRequest, OrbitResult } from './orbit.worker';
import { DEEP_FRAGMENT_SHADER, DIRECT_FRAGMENT_SHADER, PALETTE_INDEX, VERTEX_SHADER } from './shader';

export interface RenderStatus {
  /** 'direct': the literal float shader. 'deep': perturbation around a high-precision reference orbit. */
  path: 'direct' | 'deep';
  /** True while the reference orbit for the current view is still being computed (the last finished image stays on screen meanwhile). */
  computing: boolean;
}

export interface Renderer {
  /** Called after each drawn frame with the GPU-side frame time in ms (or CPU draw time if timer queries are unavailable). */
  onFrame: ((ms: number) => void) | null;
  /** Called when the render path or the computing flag changes. */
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
const FRAME_KEY_LENGTH = 22;

/** The part of EXT_disjoint_timer_query_webgl2 the renderer uses (absent from the DOM typings). */
interface TimerQueryExtension {
  readonly TIME_ELAPSED_EXT: GLenum;
  readonly GPU_DISJOINT_EXT: GLenum;
}

type Locations<Names extends string> = Record<Names, WebGLUniformLocation | null>;

const COMMON_UNIFORMS = ['uInvResolution', 'uRay', 'uEye', 'uEyeC', 'uSphereFrame', 'uFlat', 'uPalette', 'uCycle', 'uOffset', 'uSmooth'] as const;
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

interface Program<Names extends string> {
  program: WebGLProgram;
  uniforms: Locations<Names>;
}

/** Everything that dies with the WebGL context and is rebuilt when it is restored. */
interface GpuResources {
  direct: Program<(typeof DIRECT_UNIFORMS)[number]>;
  deep: Program<(typeof DEEP_UNIFORMS)[number]>;
  orbitTexture: WebGLTexture;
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
  let drawnCenter: { re: bigint; im: bigint } | null = null;
  const rayMatrix = new Float32Array(9);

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
    const { plane } = state;
    const width = Math.max(1, Math.round(deviceWidth * state.renderScale));
    const height = Math.max(1, Math.round(deviceHeight * state.renderScale));
    const spacing = minPixelSpacing(state, width, height);
    // log2 of (pixel spacing / float32 step of c) over the direct path's limit: >= 0 while it is exact.
    const directMargin = Math.log2(spacing) + plane.spanExp - Math.log2(DIRECT_MIN_ULPS) - float32StepLog2(plane);
    const deep = directMargin < 0;
    const drawable = plane.iterations > 0;

    let usable: Orbit | null = null;
    let offsetX = 0;
    let offsetY = 0;
    if (drawable && (deep || directMargin < Math.log2(PREFETCH_ZOOM))) {
      const reach = Math.min(ORBIT_REACH_SPANS * Math.max(plane.spanX, plane.spanY), ORBIT_REACH_PIXELS * spacing);
      const needed = Math.min(plane.iterations, ORBIT_MAX_ENTRIES - 1);
      if (orbit && orbitCovers(orbit.bits, orbit.escaped ? Infinity : orbit.length - 1, plane, needed)) {
        offsetX = fixedDifference(plane.center.re, plane.center.bits, orbit.re, orbit.bits, plane.spanExp);
        offsetY = fixedDifference(plane.center.im, plane.center.bits, orbit.im, orbit.bits, plane.spanExp);
        if (Math.max(Math.abs(offsetX), Math.abs(offsetY)) <= reach) usable = orbit;
      }
      if (!usable && !requestCovers(plane, needed, reach)) requestOrbit(plane);
      if (deep && !usable) {
        // Keep the last frame (and the canvas size) until the orbit arrives.
        setStatus('deep', true);
        return;
      }
    }
    setStatus(deep ? 'deep' : 'direct', false);
    if (!writeFrameKey(state, width, height, deep, usable)) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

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
    } else {
      if (deep && usable) uploadDeepUniforms(gpu, state, bufferWidth, bufferHeight, usable, offsetX, offsetY);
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

  function setStatus(path: RenderStatus['path'], computing: boolean): void {
    if (status && status.path === path && status.computing === computing) return;
    status = { path, computing };
    renderer.onStatus?.(status);
  }

  /** True when the request in flight will give an orbit usable for this view. */
  function requestCovers(plane: DeepPlane, iterations: number, reach: number): boolean {
    if (!request || !orbitCovers(request.bits, request.maxIterations, plane, iterations)) return false;
    const x = fixedDifference(plane.center.re, plane.center.bits, request.re, request.bits, plane.spanExp);
    const y = fixedDifference(plane.center.im, plane.center.bits, request.im, request.bits, plane.spanExp);
    return Math.max(Math.abs(x), Math.abs(y)) <= reach;
  }

  /** Asks the worker for the orbit of the plane center; supersedes the request in flight. */
  function requestOrbit(plane: DeepPlane): void {
    const bits = Math.max(64, Math.ceil((ORBIT_GUARD_BITS - plane.spanExp) / 32) * 32);
    const shift = plane.center.bits - bits;
    request = {
      id: nextRequestId++,
      re: roundShift(plane.center.re, shift),
      im: roundShift(plane.center.im, shift),
      bits,
      maxIterations: Math.min(ORBIT_MAX_ENTRIES - 1, Math.ceil(plane.iterations * ORBIT_ITERATION_HEADROOM)),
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

  /** Writes the frame key; returns true when it differs from the last drawn one. */
  function writeFrameKey(state: AppState, width: number, height: number, deep: boolean, used: Orbit | null): boolean {
    const { plane, camera, coloring } = state;
    const [x, y, z] = camera.position;
    frameKey[0] = state.mode === 'flat' ? 1 : 0;
    frameKey[1] = plane.spanX;
    frameKey[2] = plane.spanY;
    frameKey[3] = plane.spanExp;
    frameKey[4] = plane.center.bits;
    frameKey[5] = plane.width;
    frameKey[6] = plane.height;
    frameKey[7] = plane.iterations;
    frameKey[8] = camera.yaw;
    frameKey[9] = camera.pitch;
    frameKey[10] = camera.fov;
    frameKey[11] = x;
    frameKey[12] = y;
    frameKey[13] = z;
    frameKey[14] = width;
    frameKey[15] = height;
    frameKey[16] = PALETTE_INDEX[coloring.palette];
    frameKey[17] = coloring.cycle;
    frameKey[18] = coloring.offset;
    frameKey[19] = coloring.smooth ? 1 : 0;
    frameKey[20] = deep ? 1 : 0;
    frameKey[21] = deep && used ? used.id : 0;
    let changed = drawnCenter === null || drawnCenter.re !== plane.center.re || drawnCenter.im !== plane.center.im;
    for (let i = 0; !changed && i < FRAME_KEY_LENGTH; i++) changed = frameKey[i] !== drawnKey[i];
    if (changed) {
      drawnKey.set(frameKey);
      drawnCenter = { re: plane.center.re, im: plane.center.im };
    }
    return changed;
  }

  /** Uploads the uniforms both programs share; returns the longitude and latitude of the point seen at the screen center. */
  function uploadCommonUniforms(u: Locations<(typeof COMMON_UNIFORMS)[number]>, state: AppState, width: number, height: number): [number, number] {
    const { camera, coloring } = state;
    const { forward, right, up } = cameraBasis(camera);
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
    const center = directionToLonLat(unitSphereExit(camera.position, forward));
    gl.uniform4f(u.uSphereFrame, Math.cos(center[0]), Math.sin(center[0]), Math.cos(center[1]), Math.sin(center[1]));
    gl.uniform1i(u.uFlat, state.mode === 'flat' ? 1 : 0);
    gl.uniform1i(u.uPalette, PALETTE_INDEX[coloring.palette]);
    gl.uniform1f(u.uCycle, coloring.cycle);
    gl.uniform1f(u.uOffset, coloring.offset);
    gl.uniform1i(u.uSmooth, coloring.smooth ? 1 : 0);
    return center;
  }

  function uploadDirectUniforms(resources: GpuResources, state: AppState, width: number, height: number): void {
    const { program, uniforms: u } = resources.direct;
    gl.useProgram(program);
    const [lon0, lat0] = uploadCommonUniforms(u, state, width, height);
    gl.uniform2f(u.uLonLat0, lon0, lat0);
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

  function uploadDeepUniforms(
    resources: GpuResources,
    state: AppState,
    width: number,
    height: number,
    used: Orbit,
    offsetX: number,
    offsetY: number,
  ): void {
    const { program, uniforms: u } = resources.deep;
    gl.useProgram(program);
    const [lon0, lat0] = uploadCommonUniforms(u, state, width, height);
    const { plane } = state;
    // uv origin (see the deep shader's uRefOffset): (u, v) offset of the screen-center point from the plane center.
    const u0 = state.mode === 'flat' ? 0 : lon0 / (2 * Math.PI);
    const v0 = state.mode === 'flat' ? 0 : -lat0 / Math.PI;
    gl.uniform1i(u.uIterations, plane.iterations);
    gl.uniform2f(u.uSpan, plane.spanX, plane.spanY);
    gl.uniform1i(u.uSpanExp, plane.spanExp);
    gl.uniform2f(u.uRefOffset, offsetX + plane.spanX * u0, offsetY + plane.spanY * v0);
    gl.uniform2f(u.uSeam, 0.5 - u0, -0.5 - u0);
    gl.uniform2f(u.uRefPoint, fixedToDouble(used.re, -used.bits), fixedToDouble(used.im, -used.bits));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, resources.orbitTexture);
    gl.uniform1i(u.uOrbit, 0);
    gl.uniform1i(u.uOrbitLast, used.length - 1);
  }

  function uploadOrbit(resources: GpuResources, source: Orbit): void {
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
    if (gpu) {
      for (const query of pendingQueries) gl.deleteQuery(query);
      for (const query of freeQueries) gl.deleteQuery(query);
      gl.deleteProgram(gpu.direct.program);
      gl.deleteProgram(gpu.deep.program);
      gl.deleteTexture(gpu.orbitTexture);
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

/** (a / 2^aBits - b / 2^bBits) / 2^exponent as a double, exact up to its rounding. */
function fixedDifference(a: bigint, aBits: number, b: bigint, bBits: number, exponent: number): number {
  const bits = Math.max(aBits, bBits);
  const difference = (a << BigInt(bits - aBits)) - (b << BigInt(bits - bBits));
  return fixedToDouble(difference, -bits - exponent);
}

/**
 * log2 of the float32 step (ulp) of the largest coordinate the plane shows, at least that of 1:
 * the iteration's own values reach 2 anyway.
 */
function float32StepLog2(plane: DeepPlane): number {
  const halfX = plane.spanX * 2 ** (plane.spanExp - 1);
  const halfY = plane.spanY * 2 ** (plane.spanExp - 1);
  const largest = Math.max(
    1,
    Math.abs(fixedToDouble(plane.center.re, -plane.center.bits)) + halfX,
    Math.abs(fixedToDouble(plane.center.im, -plane.center.bits)) + halfY,
  );
  return Math.floor(Math.log2(largest)) - 23;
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
  const arc = angle * (1 - Math.hypot(...camera.position));
  return arc * Math.min(plane.spanX / (2 * Math.PI), plane.spanY / Math.PI);
}

function createGpuResources(gl: WebGL2RenderingContext): GpuResources {
  // The output is already an exact byte value (see the fragment shaders); dithering must not move it.
  gl.disable(gl.DITHER);
  const orbitTexture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, orbitTexture);
  // Float textures are read with texelFetch only; NEAREST keeps them complete without float filtering.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return {
    direct: createProgram(gl, DIRECT_FRAGMENT_SHADER, DIRECT_UNIFORMS),
    deep: createProgram(gl, DEEP_FRAGMENT_SHADER, DEEP_UNIFORMS),
    orbitTexture,
    timer: gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExtension | null,
  };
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
