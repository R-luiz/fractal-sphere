import type { AppState, Store } from '../state';
import { cameraBasis } from './camera';
import { FRAGMENT_SHADER, VERTEX_SHADER } from './shader';

export interface Renderer {
  /** Called after each drawn frame with the GPU-side frame time in ms (or CPU draw time if timer queries are unavailable). */
  onFrame: ((ms: number) => void) | null;
  dispose(): void;
}

/** The part of EXT_disjoint_timer_query_webgl2 the renderer uses (absent from the DOM typings). */
interface TimerQueryExtension {
  readonly TIME_ELAPSED_EXT: GLenum;
  readonly GPU_DISJOINT_EXT: GLenum;
}

/** Everything that dies with the WebGL context and is rebuilt when it is restored. */
interface GpuResources {
  program: WebGLProgram;
  timer: TimerQueryExtension | null;
  uniforms: {
    invResolution: WebGLUniformLocation | null;
    ray: WebGLUniformLocation | null;
    eye: WebGLUniformLocation | null;
    eyeC: WebGLUniformLocation | null;
    flat: WebGLUniformLocation | null;
    xMin: WebGLUniformLocation | null;
    xMax: WebGLUniformLocation | null;
    yMin: WebGLUniformLocation | null;
    yMax: WebGLUniformLocation | null;
    width: WebGLUniformLocation | null;
    height: WebGLUniformLocation | null;
    iterations: WebGLUniformLocation | null;
  };
}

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
  const frameKey = new Float64Array(16);
  const drawnKey = new Float64Array(16).fill(NaN);
  const rayMatrix = new Float32Array(9);

  const renderer: Renderer = { onFrame: null, dispose };

  function draw(): void {
    if (!gpu || deviceWidth === 0 || deviceHeight === 0) return;
    const state = store.state;
    const width = Math.max(1, Math.round(deviceWidth * state.renderScale));
    const height = Math.max(1, Math.round(deviceHeight * state.renderScale));
    if (!writeFrameKey(state, width, height)) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    const start = performance.now();
    const bufferWidth = gl.drawingBufferWidth;
    const bufferHeight = gl.drawingBufferHeight;
    gl.viewport(0, 0, bufferWidth, bufferHeight);
    uploadUniforms(gpu, state, bufferWidth, bufferHeight);

    const timer = gpu.timer;
    if (timer) {
      const query = freeQueries.pop() ?? gl.createQuery();
      gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.endQuery(timer.TIME_ELAPSED_EXT);
      pendingQueries.push(query);
      // Results arrive in a later frame: keep polling until they do.
      scheduleFrame();
    } else {
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      renderer.onFrame?.(performance.now() - start);
    }
  }

  /** Writes the frame key; returns true when it differs from the last drawn one. */
  function writeFrameKey(state: AppState, width: number, height: number): boolean {
    const { plane, camera } = state;
    const [x, y, z] = camera.position;
    frameKey[0] = state.mode === 'flat' ? 1 : 0;
    frameKey[1] = plane.xMin;
    frameKey[2] = plane.xMax;
    frameKey[3] = plane.yMin;
    frameKey[4] = plane.yMax;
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
    for (let i = 0; i < frameKey.length; i++) {
      if (frameKey[i] !== drawnKey[i]) {
        drawnKey.set(frameKey);
        return true;
      }
    }
    return false;
  }

  function uploadUniforms(resources: GpuResources, state: AppState, width: number, height: number): void {
    const u = resources.uniforms;
    const { plane, camera } = state;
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

    gl.uniform2f(u.invResolution, 1 / width, 1 / height);
    gl.uniformMatrix3fv(u.ray, false, rayMatrix);
    gl.uniform3f(u.eye, x, y, z);
    gl.uniform1f(u.eyeC, x * x + y * y + z * z - 1);
    gl.uniform1i(u.flat, state.mode === 'flat' ? 1 : 0);
    gl.uniform1f(u.xMin, plane.xMin);
    gl.uniform1f(u.xMax, plane.xMax);
    gl.uniform1f(u.yMin, plane.yMin);
    gl.uniform1f(u.yMax, plane.yMax);
    gl.uniform1f(u.width, plane.width);
    gl.uniform1f(u.height, plane.height);
    gl.uniform1i(u.iterations, plane.iterations);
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
    if (gpu) {
      for (const query of pendingQueries) gl.deleteQuery(query);
      for (const query of freeQueries) gl.deleteQuery(query);
      gl.deleteProgram(gpu.program);
    }
    pendingQueries.length = 0;
    freeQueries.length = 0;
    gpu = null;
  }

  return renderer;
}

function createGpuResources(gl: WebGL2RenderingContext): GpuResources {
  const program = linkProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER);
  // The only program: bound once for the life of the context.
  gl.useProgram(program);
  // The output is already an exact byte value (see the fragment shader); dithering must not move it.
  gl.disable(gl.DITHER);
  const at = (name: string) => gl.getUniformLocation(program, name);
  return {
    program,
    timer: gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExtension | null,
    uniforms: {
      invResolution: at('uInvResolution'),
      ray: at('uRay'),
      eye: at('uEye'),
      eyeC: at('uEyeC'),
      flat: at('uFlat'),
      xMin: at('uPlane.xMin'),
      xMax: at('uPlane.xMax'),
      yMin: at('uPlane.yMin'),
      yMax: at('uPlane.yMax'),
      width: at('uPlane.width'),
      height: at('uPlane.height'),
      iterations: at('uPlane.iterations'),
    },
  };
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
