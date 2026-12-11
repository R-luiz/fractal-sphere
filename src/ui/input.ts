// Pointer, wheel and keyboard controls of the view. Changes go through `store.update`.
import { stepKochDepth, type KeyEffect } from '../fractol/navigation';
import { pan, zoomAt, zoomLog10 } from '../math/deep';
import { screenToPlanePixel } from '../render/camera';
import { MAX_FOV, MIN_FOV, type Store } from '../state';
import { followZoom, historicalWheel, MAX_KOCH_DEPTH, routeFractolKey } from './fractolState';

/** Iteration step of the original's + and - keys. */
export const ITERATION_STEP = 100;
/** Zooming out stops here: about the starting view (zoomLog10 0). Zooming in has no limit. */
export const MIN_ZOOM_LOG10 = -0.5;
/** Plane zoom per wheel pixel: exp(100 * k) = 1.5, so one mouse notch zooms x1.5. */
const ZOOM_PER_WHEEL_PX = Math.log(1.5) / 100;
/** Plane zoom of a double click or double tap. */
const DOUBLE_TAP_ZOOM = 2;
/** Longest time, in ms, between the two releases of a double click or double tap. */
const DOUBLE_TAP_MS = 450;
/** Farthest apart, in CSS pixels, the two taps of a double tap may be. */
const DOUBLE_TAP_PX = 24;
/** A press that moves farther than this, in CSS pixels, is a drag, not a tap. */
const TAP_SLOP_PX = 8;
/** Held W / S zoom speed, as ln(magnification) per second: x2 every 0.5 s. */
const KEY_ZOOM_PER_S = Math.log(4);
/** Held W / S speed multiplier while Shift is down. */
const KEY_ZOOM_FAST = 4;
/** Longest frame step of the key zoom loop, so a stalled tab does not jump the zoom. */
const MAX_KEY_DT = 0.1;
/** Fraction of the plane range one pan key press moves. */
const KEY_PAN_STEP = 0.05;
/** Pixels per wheel line (3 lines, the usual notch, count as 100 pixels). */
const WHEEL_LINE_PX = 100 / 3;
/** Field of view multiplier per wheel pixel: exp(100 * 0.0015) is about 1.16 per mouse notch. */
const FOV_PER_WHEEL_PX = 0.0015;
const HALF_PI = Math.PI / 2;

/** Physical keys (event.code): W A S D on QWERTY are Z Q S D on AZERTY. */
const KEY_ZOOM_CODES: Readonly<Record<string, true>> = { KeyW: true, KeyS: true };
const SHIFT_CODES: Readonly<Record<string, true>> = { ShiftLeft: true, ShiftRight: true };
const KEY_PAN: Readonly<Record<string, readonly [number, number]>> = {
  KeyA: [-KEY_PAN_STEP, 0],
  KeyD: [KEY_PAN_STEP, 0],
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

/**
 * Plane zoom by `factor` (above 1 zooms in) keeping the point at plane pixel (px, py) in place.
 * Unlimited inward; outward it stops at MIN_ZOOM_LOG10.
 */
export function zoomPlane(store: Store, factor: number, px: number, py: number, notch: number = 0): void {
  if (factor < 1) {
    const limit = 10 ** (MIN_ZOOM_LOG10 - zoomLog10(store.state.plane));
    if (limit >= 1) return;
    factor = Math.max(factor, limit);
  }
  if (factor === 1 || !Number.isFinite(factor)) return;
  store.update((state) => {
    zoomAt(state.plane, factor, px, py);
    state.fractolZoom += notch;
    followZoom(state);
  });
}

/** The original's + and - keys: iterations += or -= 100, without any bound. The count becomes manual. */
export function stepIterations(store: Store, direction: 1 | -1): void {
  store.update((state) => {
    state.autoIterations = false;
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
export function attachInput(canvas: HTMLCanvasElement, store: Store, onEffect: (effect: KeyEffect) => void): () => void {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };

  function clientToPlane(clientX: number, clientY: number): [number, number] {
    const rect = canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = 1 - ((clientY - rect.top) / rect.height) * 2;
    return screenToPlanePixel(store.state, nx, ny, rect.width / rect.height);
  }

  /** Plane zoom about the plane point seen under a client position, which stays under it. */
  function zoomAtClient(clientX: number, clientY: number, factor: number): void {
    const [px, py] = clientToPlane(clientX, clientY);
    zoomPlane(store, factor, px, py);
  }

  // Pointers: one drags (look around or pan), two pinch (plane zoom); two quick taps zoom x2.
  const pointers = new Map<number, { x: number; y: number; startX: number; startY: number }>();
  /** The current gesture had two pointers down at some point: it is a pinch, never a tap. */
  let pinched = false;
  let lastTap: { time: number; x: number; y: number } | null = null;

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

  function tap(event: PointerEvent): void {
    const previous = lastTap;
    if (
      previous &&
      event.timeStamp - previous.time <= DOUBLE_TAP_MS &&
      Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= DOUBLE_TAP_PX
    ) {
      lastTap = null;
      zoomAtClient(event.clientX, event.clientY, DOUBLE_TAP_ZOOM);
      return;
    }
    lastTap = { time: event.timeStamp, x: event.clientX, y: event.clientY };
  }

  canvas.addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      // Hand the keyboard back to the scene when a panel control had focus.
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused !== canvas) focused.blur();
      canvas.setPointerCapture(event.pointerId);
      if (pointers.size === 0) pinched = false;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY });
      if (pointers.size > 1) pinched = true;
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
          if (before > 0 && after > 0) zoomAtClient((event.clientX + other.x) / 2, (event.clientY + other.y) / 2, after / before);
        }
      }
      moved.x = event.clientX;
      moved.y = event.clientY;
    },
    options,
  );

  const release = (event: PointerEvent): void => {
    if (!pointers.delete(event.pointerId)) return;
    if (pointers.size === 0) canvas.classList.remove('dragging');
  };
  canvas.addEventListener(
    'pointerup',
    (event) => {
      const pointer = pointers.get(event.pointerId);
      if (pointer && !pinched && Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY) <= TAP_SLOP_PX) {
        tap(event);
      }
      release(event);
    },
    options,
  );
  canvas.addEventListener('pointercancel', release, options);
  canvas.addEventListener('lostpointercapture', release, options);
  canvas.addEventListener('contextmenu', (event) => event.preventDefault(), options);

  // Ctrl or Shift keeps the field-of-view control in sphere mode. Otherwise the chosen wheel
  // profile drives the plane, or (for Koch) the number of subdivisions.
  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      // Browsers turn Shift + wheel into horizontal scrolling.
      let delta = event.shiftKey && event.deltaY === 0 ? event.deltaX : event.deltaY;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= WHEEL_LINE_PX;
      else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= canvas.clientHeight;
      if (delta === 0) return;

      if (store.state.mode === 'sphere' && (event.ctrlKey || event.shiftKey)) {
        store.update((state) => {
          state.camera.fov = clampFov(state.camera.fov * Math.exp(delta * FOV_PER_WHEEL_PX));
        });
        return;
      }
      const { nav, formula } = store.state;
      const dir = delta < 0 ? 1 : -1;
      if (formula.kind === 'koch') {
        const next = stepKochDepth(formula, dir);
        if (next !== formula && next.kochDepth <= MAX_KOCH_DEPTH) store.update((state) => { state.formula = next; });
        return;
      }
      const [px, py] = clientToPlane(event.clientX, event.clientY);
      if (nav.wheel === 'smooth') zoomPlane(store, Math.exp(-delta * ZOOM_PER_WHEEL_PX), px, py, dir);
      else store.update((state) => historicalWheel(state, dir, px, py));
    },
    { signal: listeners.signal, passive: false },
  );

  // Held W / S: a time-based zoom loop about the screen center that runs only while one is down.
  const held = new Set<string>();
  let zoomFrame = 0;
  let lastZoom = 0;

  function keyZoom(now: number): void {
    const direction = (held.has('KeyW') ? 1 : 0) - (held.has('KeyS') ? 1 : 0);
    if (!held.has('KeyW') && !held.has('KeyS')) {
      zoomFrame = 0;
      return;
    }
    const dt = clamp((now - lastZoom) / 1000, 0, MAX_KEY_DT);
    lastZoom = now;
    zoomFrame = requestAnimationFrame(keyZoom);
    if (direction === 0 || dt === 0) return;

    const speed = held.has('ShiftLeft') || held.has('ShiftRight') ? KEY_ZOOM_PER_S * KEY_ZOOM_FAST : KEY_ZOOM_PER_S;
    const [px, py] = screenToPlanePixel(store.state, 0, 0, canvas.clientWidth / canvas.clientHeight);
    zoomPlane(store, Math.exp(direction * speed * dt), px, py);
  }

  window.addEventListener(
    'keydown',
    (event) => {
      // Shift only changes the key zoom speed; it is tracked wherever the focus is.
      if (SHIFT_CODES[event.code]) {
        held.add(event.code);
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey || isTextEntry(event.target)) return;
      // Focus navigation and widget controls take priority over historical Tab, Space and arrows.
      if ((event.key === 'Tab' || event.key === ' ' || event.key.startsWith('Arrow')) &&
          event.target instanceof Element && event.target.closest('input, button, summary, select, textarea, a[href]')) return;
      if (event.key === 'Tab' && event.shiftKey) return;

      const routed = routeFractolKey(store.state, event.key, event.code);
      if (routed) {
        event.preventDefault();
        if (routed.state !== store.state) store.update((state) => Object.assign(state, routed.state));
        if (routed.effect) onEffect(routed.effect);
        return;
      }

      if (KEY_ZOOM_CODES[event.code]) {
        event.preventDefault();
        held.add(event.code);
        if (zoomFrame === 0) {
          lastZoom = performance.now();
          zoomFrame = requestAnimationFrame(keyZoom);
        }
        return;
      }

      const panStep = KEY_PAN[event.code];
      if (panStep) {
        event.preventDefault();
        store.update((state) => pan(state.plane, panStep[0], panStep[1]));
        return;
      }

      // Characters (event.key) for the rest, so the labels on the keys match on any layout.
      if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') stepIterations(store, 1);
      else if (event.key === '-' || event.code === 'NumpadSubtract') stepIterations(store, -1);
      else if (event.key === 'r' || event.key === 'R') onEffect('escape');
      else if (event.key === 'h' || event.key === 'H') onEffect('print');
      else if (event.key === 'v' || event.key === 'V') onEffect('print-palette');
      else if (event.key === 'm' || event.key === 'M')
        store.update((state) => {
          state.mode = state.mode === 'sphere' ? 'flat' : 'sphere';
        });
      else return;
      event.preventDefault();
    },
    options,
  );

  // Releases always count, even with focus in a field, so the zoom never keeps running.
  window.addEventListener('keyup', (event) => held.delete(event.code), options);
  window.addEventListener('blur', () => held.clear(), options);

  return () => {
    listeners.abort();
    cancelAnimationFrame(zoomFrame);
    zoomFrame = 0;
    held.clear();
    pointers.clear();
  };
}
