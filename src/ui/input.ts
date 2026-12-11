// Pointer, wheel and keyboard controls of the view. Every change goes through `store.update`, and
// the plane only ever moves through the original `zoom`, `pan` and `pixelToComplex`.
import { pan, pixelToComplex, zoom } from '../math/fractal';
import { cameraBasis, screenToPlanePixel, type Vec3 } from '../render/camera';
import { MAX_EYE_DISTANCE, MAX_FOV, MIN_FOV, type Store } from '../state';

/** Iteration step of the original's + and - keys. */
export const ITERATION_STEP = 100;
/** Plane zoom factor of one wheel notch or pinch step; above 1 zooms in, as in the original `zoom`. */
const PLANE_ZOOM_STEP = 1.25;
/** Fraction of the plane range one arrow key press pans. */
const KEY_PAN_STEP = 0.05;
/** Wheel travel, in pixels, that makes one plane zoom step: trackpads send many small deltas. */
const WHEEL_NOTCH_PX = 40;
/** A longer pause between wheel events starts a new notch. */
const WHEEL_IDLE_MS = 250;
/** Pixels per wheel line (3 lines, the usual notch, count as 100 pixels). */
const WHEEL_LINE_PX = 100 / 3;
/** Field of view multiplier per wheel pixel: exp(100 * 0.0015) is about 1.16 per mouse notch. */
const FOV_PER_WHEEL_PX = 0.0015;
/** Eye speed, in sphere radii per second. */
const EYE_SPEED = 0.5;
/** Longest frame step of the movement loop, so a stalled tab does not jump the eye. */
const MAX_MOVE_DT = 0.1;
const HALF_PI = Math.PI / 2;

const MOVE_CODES: Readonly<Record<string, true>> = { KeyW: true, KeyA: true, KeyS: true, KeyD: true, Space: true, ShiftLeft: true };
const ARROW_PAN: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-KEY_PAN_STEP, 0],
  ArrowRight: [KEY_PAN_STEP, 0],
  // Plane row 0 is the top of the image, so looking further up lowers yMin.
  ArrowUp: [0, -KEY_PAN_STEP],
  ArrowDown: [0, KEY_PAN_STEP],
};
const NON_TEXT_INPUTS: Readonly<Record<string, true>> = {
  range: true,
  radio: true,
  checkbox: true,
  button: true,
  submit: true,
  reset: true,
  color: true,
  file: true,
  image: true,
};

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Brings an angle back into [-PI, PI]; an angle already in that range is returned unchanged. */
export function wrapAngle(angle: number): number {
  if (angle >= -Math.PI && angle <= Math.PI) return angle;
  return angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI));
}

export function clampFov(fov: number): number {
  return clamp(fov, MIN_FOV, MAX_FOV);
}

/** Pulls a point outside the ball of radius MAX_EYE_DISTANCE back onto its surface. */
export function clampEye(p: Vec3): Vec3 {
  const length = Math.hypot(p[0], p[1], p[2]);
  if (length <= MAX_EYE_DISTANCE) return p;
  const k = MAX_EYE_DISTANCE / length;
  return [p[0] * k, p[1] * k, p[2] * k];
}

/** The original's + and - keys: iterations += or -= 100, without any bound. */
export function stepIterations(store: Store, direction: 1 | -1): void {
  store.update((state) => {
    state.plane.iterations += direction * ITERATION_STEP;
  });
}

/** Text fields keep every key; the scene shortcuts are ignored while one has focus. */
function isTextEntry(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return NON_TEXT_INPUTS[target.type] !== true;
  return (
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

/** Attaches the view controls to the canvas. Returns a function that removes them. */
export function attachInput(canvas: HTMLCanvasElement, store: Store): () => void {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };

  /** Plane zoom about the plane point seen under a client position; `zoom` recenters on it. */
  function zoomPlaneAt(clientX: number, clientY: number, factor: number): void {
    const rect = canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = 1 - ((clientY - rect.top) / rect.height) * 2;
    store.update((state) => {
      const [px, py] = screenToPlanePixel(state, nx, ny, rect.width / rect.height);
      const [re, im] = pixelToComplex(state.plane, px, py);
      zoom(state.plane, factor, re, im);
    });
  }

  // Pointers: one drags (look around or pan), two pinch (field of view or plane zoom).
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchTravel = 0;

  function drag(dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return;
    const rect = canvas.getBoundingClientRect();
    store.update((state) => {
      if (state.mode === 'flat') {
        // The image follows the pointer: the plane moves against it, by the same fraction of the view.
        pan(state.plane, -dx / rect.width, -dy / rect.height);
        return;
      }
      // Same angular speed on screen at any zoom; the scene follows the pointer.
      const radiansPerPixel = state.camera.fov / rect.height;
      state.camera.yaw = wrapAngle(state.camera.yaw + dx * radiansPerPixel);
      state.camera.pitch = clamp(state.camera.pitch + dy * radiansPerPixel, -HALF_PI, HALF_PI);
    });
  }

  function pinch(before: number, after: number, midX: number, midY: number): void {
    if (before === 0 || after === 0) return;
    if (store.state.mode === 'sphere') {
      store.update((state) => {
        state.camera.fov = clampFov((state.camera.fov * before) / after);
      });
      return;
    }
    // Flat mode: one recentering plane zoom per pinch step, like the wheel notches.
    pinchTravel += Math.log(after / before);
    if (Math.abs(pinchTravel) < Math.log(PLANE_ZOOM_STEP)) return;
    const factor = pinchTravel > 0 ? PLANE_ZOOM_STEP : 1 / PLANE_ZOOM_STEP;
    pinchTravel = 0;
    zoomPlaneAt(midX, midY, factor);
  }

  canvas.addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      // Hand the keyboard back to the scene when a panel control had focus.
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused !== canvas) focused.blur();
      canvas.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      pinchTravel = 0;
      canvas.classList.add('dragging');
    },
    options,
  );

  canvas.addEventListener(
    'pointermove',
    (event) => {
      const moved = pointers.get(event.pointerId);
      if (!moved) return;
      if (pointers.size === 1) {
        drag(event.clientX - moved.x, event.clientY - moved.y);
      } else if (pointers.size === 2) {
        for (const [id, other] of pointers) {
          if (id === event.pointerId) continue;
          const before = Math.hypot(moved.x - other.x, moved.y - other.y);
          const after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
          pinch(before, after, (event.clientX + other.x) / 2, (event.clientY + other.y) / 2);
        }
      }
      moved.x = event.clientX;
      moved.y = event.clientY;
    },
    options,
  );

  const release = (event: PointerEvent): void => {
    if (!pointers.delete(event.pointerId)) return;
    pinchTravel = 0;
    if (pointers.size === 0) canvas.classList.remove('dragging');
  };
  canvas.addEventListener('pointerup', release, options);
  canvas.addEventListener('pointercancel', release, options);
  canvas.addEventListener('lostpointercapture', release, options);
  canvas.addEventListener('contextmenu', (event) => event.preventDefault(), options);

  // Wheel: field of view in sphere mode; plane zoom in flat mode or with Shift / Ctrl.
  let wheelTravel = 0;
  let lastWheel = -Infinity;

  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      // Browsers turn Shift + wheel into horizontal scrolling.
      let delta = event.shiftKey && event.deltaY === 0 ? event.deltaX : event.deltaY;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= WHEEL_LINE_PX;
      else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= canvas.clientHeight;
      if (delta === 0) return;

      const planeZoom = store.state.mode === 'flat' || event.shiftKey || event.ctrlKey;
      if (!planeZoom) {
        store.update((state) => {
          state.camera.fov = clampFov(state.camera.fov * Math.exp(delta * FOV_PER_WHEEL_PX));
        });
        return;
      }

      // Shift held for the wheel is a modifier here, not the "move down" key.
      if (event.shiftKey) held.delete('ShiftLeft');
      if (event.timeStamp - lastWheel > WHEEL_IDLE_MS || Math.sign(delta) !== Math.sign(wheelTravel)) wheelTravel = 0;
      lastWheel = event.timeStamp;
      wheelTravel += delta;
      if (Math.abs(wheelTravel) < WHEEL_NOTCH_PX) return;
      wheelTravel = 0;
      zoomPlaneAt(event.clientX, event.clientY, delta < 0 ? PLANE_ZOOM_STEP : 1 / PLANE_ZOOM_STEP);
    },
    { signal: listeners.signal, passive: false },
  );

  // Eye movement: a frame loop that runs only while a movement key is held.
  const held = new Set<string>();
  let moveFrame = 0;
  let lastMove = 0;

  const axis = (plus: string, minus: string): number => (held.has(plus) ? 1 : 0) - (held.has(minus) ? 1 : 0);

  function move(now: number): void {
    if (held.size === 0) {
      moveFrame = 0;
      return;
    }
    const dt = clamp((now - lastMove) / 1000, 0, MAX_MOVE_DT);
    lastMove = now;
    moveFrame = requestAnimationFrame(move);

    const f = axis('KeyW', 'KeyS');
    const r = axis('KeyD', 'KeyA');
    const u = axis('Space', 'ShiftLeft');
    const norm = Math.hypot(f, r, u);
    if (norm === 0 || dt === 0 || store.state.mode !== 'sphere') return;
    const step = (EYE_SPEED * dt) / norm;
    store.update((state) => {
      const { forward, right, up } = cameraBasis(state.camera);
      const p = state.camera.position;
      state.camera.position = clampEye([
        p[0] + step * (f * forward[0] + r * right[0] + u * up[0]),
        p[1] + step * (f * forward[1] + r * right[1] + u * up[1]),
        p[2] + step * (f * forward[2] + r * right[2] + u * up[2]),
      ]);
    });
  }

  window.addEventListener(
    'keydown',
    (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTextEntry(event.target)) return;
      // Sliders, buttons and the panel toggle keep Space, Enter and the arrows for themselves.
      const nativeKeys =
        event.target instanceof Element &&
        event.target.closest('input, button, summary, select, textarea, a[href]') !== null;

      // Physical keys (event.code): W A S D on QWERTY are Z Q S D on AZERTY.
      if (MOVE_CODES[event.code]) {
        if (event.code === 'Space' && nativeKeys) return;
        event.preventDefault();
        held.add(event.code);
        if (moveFrame === 0) {
          lastMove = performance.now();
          moveFrame = requestAnimationFrame(move);
        }
        return;
      }

      const panStep = ARROW_PAN[event.key];
      if (panStep) {
        if (nativeKeys) return;
        event.preventDefault();
        store.update((state) => pan(state.plane, panStep[0], panStep[1]));
        return;
      }

      // Characters (event.key) for the rest, so the labels on the keys match on any layout.
      if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') stepIterations(store, 1);
      else if (event.key === '-' || event.code === 'NumpadSubtract') stepIterations(store, -1);
      else if (event.key === 'r' || event.key === 'R') store.reset();
      else if (event.key === 'm' || event.key === 'M')
        store.update((state) => {
          state.mode = state.mode === 'sphere' ? 'flat' : 'sphere';
        });
      else return;
      event.preventDefault();
    },
    options,
  );

  // Releases always count, even with focus in a field, so the eye never keeps drifting.
  window.addEventListener('keyup', (event) => held.delete(event.code), options);
  window.addEventListener('blur', () => held.clear(), options);

  return () => {
    listeners.abort();
    cancelAnimationFrame(moveFrame);
    moveFrame = 0;
    held.clear();
    pointers.clear();
  };
}
