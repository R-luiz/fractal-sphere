// Control panel: every parameter of the state, bound both ways. Controls write only through
// `store.update`, and the panel re-reads the whole state after every change, whoever made it.
import { pan, zoom } from '../math/fractal';
import type { Vec3 } from '../render/camera';
import type { Renderer } from '../render/renderer';
import { defaultState, MAX_EYE_DISTANCE, MAX_FOV, MIN_FOV, type AppState, type Store, type ViewMode } from '../state';
import { clamp, clampFov, ITERATION_STEP, stepIterations, wrapAngle } from './input';

const DEG = 180 / Math.PI;
const BUTTON_ZOOM_FACTOR = 2;
const BUTTON_PAN_STEP = 0.1;
const ITERATION_SLIDER_MAX = 5000;
const MIN_RENDER_SCALE = 0.25;
const PERF_INTERVAL_MS = 250;
/** No frame for this long: the renderer is idle (it draws only on change). */
const PERF_IDLE_MS = 500;
const COMPACT_VIEWPORT = '(max-width: 699.98px)';

type Read = (state: AppState) => number;
type Write = (state: AppState, value: number) => void;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children);
  return element;
}

/** Moves one eye coordinate as far toward `value` as MAX_EYE_DISTANCE allows, the others unchanged. */
function setEyeAxis(state: AppState, axis: 0 | 1 | 2, value: number): void {
  const p: Vec3 = [...state.camera.position];
  p[axis] = 0;
  const room = Math.sqrt(Math.max(0, MAX_EYE_DISTANCE ** 2 - (p[0] ** 2 + p[1] ** 2 + p[2] ** 2)));
  p[axis] = clamp(value, -room, room);
  state.camera.position = p;
}

/** Builds the panel into `parent`. Returns a function that removes it. */
export function mountPanel(parent: HTMLElement, store: Store, renderer: Renderer): () => void {
  const syncs: ((state: AppState) => void)[] = [];

  /** Number field committed on Enter or blur; full double precision, never rewritten while typed in. */
  const numberInput = (read: Read, write: Write, options: { integer?: boolean; min?: number; title: string }) => {
    const input = h('input', { type: 'number', step: options.integer ? '1' : 'any', title: options.title });
    if (options.min !== undefined) input.min = String(options.min);
    const show = (state: AppState): void => {
      const text = String(read(state));
      if (input.value !== text) input.value = text;
    };
    input.addEventListener('change', () => {
      const value = options.integer ? Math.trunc(input.valueAsNumber) : input.valueAsNumber;
      if (Number.isFinite(value) && (options.min === undefined || value >= options.min)) {
        store.update((state) => write(state, value));
      }
      show(store.state);
    });
    input.addEventListener('blur', () => show(store.state));
    syncs.push((state) => {
      if (document.activeElement !== input) show(state);
    });
    return input;
  };

  const rangeInput = (min: number, max: number, step: number, read: Read, write: Write, label: string) => {
    const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step) });
    input.setAttribute('aria-label', label);
    input.addEventListener('input', () => store.update((state) => write(state, input.valueAsNumber)));
    syncs.push((state) => {
      // Moves under half a step are invisible; skipping them keeps a dragged thumb where it is.
      const value = read(state);
      if (Math.abs(input.valueAsNumber - value) > step / 2) input.value = String(value);
    });
    return input;
  };

  const sliderRow = (label: string, title: string, input: HTMLInputElement, format: (state: AppState) => string) => {
    const output = h('output');
    syncs.push((state) => {
      output.textContent = format(state);
    });
    return h('label', { className: 'slider', title }, h('span', {}, label), input, output);
  };

  const field = (label: string, input: HTMLInputElement) => h('label', { className: 'field' }, h('span', {}, label), input);

  const button = (text: string, title: string, action: () => void) => {
    const element = h('button', { type: 'button', textContent: text, title });
    element.addEventListener('click', action);
    return element;
  };

  const modeChoice = (mode: ViewMode, text: string) => {
    const input = h('input', { type: 'radio', name: 'mode', value: mode });
    input.addEventListener('change', () => {
      if (input.checked) {
        store.update((state) => {
          state.mode = mode;
        });
      }
    });
    syncs.push((state) => {
      input.checked = state.mode === mode;
    });
    return h('label', {}, input, h('span', {}, text));
  };

  const section = (title: string, className: string, open: boolean, ...children: (Node | string)[]) =>
    h('details', { className: `section ${className}`, open }, h('summary', {}, title), h('div', { className: 'section-body' }, ...children));

  const zoomPlane = (factor: number) =>
    store.update((state) => {
      const p = state.plane;
      zoom(p, factor, (p.xMin + p.xMax) / 2, (p.yMin + p.yMax) / 2);
    });

  const panPlane = (dx: number, dy: number) => store.update((state) => pan(state.plane, dx, dy));

  const bound = (key: 'xMin' | 'xMax' | 'yMin' | 'yMax', label: string) =>
    field(
      label,
      numberInput(
        (state) => state.plane[key],
        (state, value) => {
          state.plane[key] = value;
        },
        { title: `${label} du plan complexe (Entrée pour valider)` },
      ),
    );

  const eyeAxis = (axis: 0 | 1 | 2, name: string) =>
    sliderRow(
      `Œil ${name}`,
      `Position de l’œil sur l’axe ${name}, à au plus ${MAX_EYE_DISTANCE} du centre`,
      rangeInput(
        -MAX_EYE_DISTANCE,
        MAX_EYE_DISTANCE,
        0.01,
        (state) => state.camera.position[axis],
        (state, value) => setEyeAxis(state, axis, value),
        `Œil ${name}`,
      ),
      (state) => state.camera.position[axis].toFixed(2),
    );

  const keys = (...names: string[]) => h('dt', {}, ...names.flatMap((name, i) => [i === 0 ? '' : ' ', h('kbd', {}, name)]));

  const perf = h('span', { className: 'perf', textContent: '—', title: 'Temps de rendu d’une image et images dessinées par seconde' });

  const panel = h(
    'details',
    { className: 'panel', open: !window.matchMedia(COMPACT_VIEWPORT).matches },
    h('summary', { className: 'panel-head' }, h('span', { className: 'panel-title' }, 'Fractale'), perf),
    h(
      'div',
      { className: 'panel-body' },
      section(
        'Affichage',
        'display',
        true,
        h('div', { className: 'seg', role: 'radiogroup', ariaLabel: 'Mode d’affichage' }, modeChoice('sphere', 'Sphère'), modeChoice('flat', 'Plat')),
        sliderRow(
          'Résolution',
          'Pixels calculés par pixel d’écran (moins = plus rapide)',
          rangeInput(
            MIN_RENDER_SCALE,
            1,
            0.05,
            (state) => state.renderScale,
            (state, value) => {
              state.renderScale = clamp(value, MIN_RENDER_SCALE, 1);
            },
            'Résolution',
          ),
          (state) => `${Math.round(state.renderScale * 100)} %`,
        ),
        h('div', { className: 'row' }, button('Réinitialiser', 'Revenir à l’état de départ (touche R)', () => store.reset())),
      ),
      section(
        'Itérations',
        'iterations',
        true,
        h(
          'div',
          { className: 'row' },
          button(`−${ITERATION_STEP}`, `Itérations −${ITERATION_STEP} (touche −)`, () => stepIterations(store, -1)),
          numberInput(
            (state) => state.plane.iterations,
            (state, value) => {
              state.plane.iterations = value;
            },
            { integer: true, title: 'Nombre maximal d’itérations (Entrée pour valider)' },
          ),
          button(`+${ITERATION_STEP}`, `Itérations +${ITERATION_STEP} (touche +)`, () => stepIterations(store, 1)),
        ),
        rangeInput(
          1,
          ITERATION_SLIDER_MAX,
          1,
          (state) => state.plane.iterations,
          (state, value) => {
            state.plane.iterations = Math.round(value);
          },
          'Itérations',
        ),
      ),
      section(
        'Plan complexe',
        'plane',
        true,
        h('div', { className: 'grid2' }, bound('xMin', 'x min'), bound('xMax', 'x max'), bound('yMin', 'y min'), bound('yMax', 'y max')),
        h(
          'div',
          { className: 'grid2' },
          field(
            'Largeur (px)',
            numberInput(
              (state) => state.plane.width,
              (state, value) => {
                state.plane.width = value;
              },
              { integer: true, min: 1, title: 'Largeur de la grille de pixels du plan (SCREEN_WIDTH du programme d’origine)' },
            ),
          ),
          field(
            'Hauteur (px)',
            numberInput(
              (state) => state.plane.height,
              (state, value) => {
                state.plane.height = value;
              },
              { integer: true, min: 1, title: 'Hauteur de la grille de pixels du plan (SCREEN_HEIGHT du programme d’origine)' },
            ),
          ),
        ),
        h(
          'div',
          { className: 'row' },
          h('span', { className: 'label' }, 'Zoom'),
          button('−', `Zoom arrière ÷${BUTTON_ZOOM_FACTOR} autour du centre`, () => zoomPlane(1 / BUTTON_ZOOM_FACTOR)),
          button('+', `Zoom avant ×${BUTTON_ZOOM_FACTOR} autour du centre`, () => zoomPlane(BUTTON_ZOOM_FACTOR)),
        ),
        h(
          'div',
          { className: 'row' },
          h('span', { className: 'label' }, 'Déplacer'),
          button('←', 'Déplacer le plan vers la gauche', () => panPlane(-BUTTON_PAN_STEP, 0)),
          button('↑', 'Déplacer le plan vers le haut', () => panPlane(0, -BUTTON_PAN_STEP)),
          button('↓', 'Déplacer le plan vers le bas', () => panPlane(0, BUTTON_PAN_STEP)),
          button('→', 'Déplacer le plan vers la droite', () => panPlane(BUTTON_PAN_STEP, 0)),
        ),
      ),
      section(
        'Caméra',
        'camera',
        true,
        h('p', { className: 'hint' }, 'Sans effet en mode plat.'),
        sliderRow(
          'Lacet',
          'Rotation gauche / droite',
          rangeInput(
            -180,
            180,
            0.1,
            (state) => wrapAngle(state.camera.yaw) * DEG,
            (state, value) => {
              state.camera.yaw = value / DEG;
            },
            'Lacet',
          ),
          (state) => `${(wrapAngle(state.camera.yaw) * DEG).toFixed(1)}°`,
        ),
        sliderRow(
          'Tangage',
          'Regard vers le haut / le bas',
          rangeInput(
            -90,
            90,
            0.1,
            (state) => state.camera.pitch * DEG,
            (state, value) => {
              state.camera.pitch = clamp(value / DEG, -Math.PI / 2, Math.PI / 2);
            },
            'Tangage',
          ),
          (state) => `${(state.camera.pitch * DEG).toFixed(1)}°`,
        ),
        sliderRow(
          'Champ',
          'Champ de vision vertical',
          rangeInput(
            MIN_FOV * DEG,
            MAX_FOV * DEG,
            0.1,
            (state) => state.camera.fov * DEG,
            (state, value) => {
              state.camera.fov = clampFov(value / DEG);
            },
            'Champ de vision',
          ),
          (state) => `${(state.camera.fov * DEG).toFixed(1)}°`,
        ),
        eyeAxis(0, 'X'),
        eyeAxis(1, 'Y'),
        eyeAxis(2, 'Z'),
        h(
          'div',
          { className: 'row' },
          button('Recentrer la caméra', 'Œil au centre, regard droit devant, champ de départ', () =>
            store.update((state) => {
              state.camera = defaultState().camera;
            }),
          ),
        ),
      ),
      section(
        'Commandes',
        'help',
        false,
        h(
          'dl',
          { className: 'keys' },
          h('dt', {}, 'Glisser'),
          h('dd', {}, 'sphère : regarder autour · plat : déplacer le plan'),
          h('dt', {}, 'Molette'),
          h('dd', {}, 'sphère : champ de vision · plat : zoom sous le curseur'),
          keys('Maj', 'Ctrl'),
          h('dd', {}, '+ molette : zoom du plan sous le curseur (le recentre)'),
          h('dt', {}, 'Pincer'),
          h('dd', {}, 'sphère : champ de vision · plat : zoom du plan'),
          keys('Z', 'Q', 'S', 'D'),
          h('dd', {}, 'avancer, gauche, reculer, droite (W A S D en QWERTY)'),
          keys('Espace', 'Maj g.'),
          h('dd', {}, 'monter, descendre'),
          keys('←', '↑', '↓', '→'),
          h('dd', {}, 'déplacer le plan'),
          keys('+', '−'),
          h('dd', {}, `itérations ±${ITERATION_STEP}`),
          keys('R'),
          h('dd', {}, 'réinitialiser'),
          keys('M'),
          h('dd', {}, 'basculer sphère / plat'),
        ),
      ),
    ),
  );

  const sync = (): void => {
    const state = store.state;
    panel.dataset.mode = state.mode;
    for (const apply of syncs) apply(state);
  };
  let pendingSync = 0;
  const unsubscribe = store.subscribe(() => {
    if (pendingSync === 0) {
      pendingSync = requestAnimationFrame(() => {
        pendingSync = 0;
        sync();
      });
    }
  });
  sync();

  // Frame time and rate, written at most every PERF_INTERVAL_MS. The renderer draws only when
  // something changed, so the rate is measured over uninterrupted runs of frames.
  let idle = true;
  let windowStart = 0;
  let intervals = 0;
  let samples = 0;
  let msSum = 0;
  let idleTimer = 0;
  let lastMs = Number.NaN;
  const showPerf = (rate: string): void => {
    perf.textContent = `${lastMs < 10 ? lastMs.toFixed(2) : lastMs.toFixed(1)} ms · ${rate}`;
  };
  const goIdle = (): void => {
    if (samples > 0) lastMs = msSum / samples;
    if (!Number.isNaN(lastMs)) showPerf('au repos');
    idle = true;
  };
  renderer.onFrame = (ms) => {
    const now = performance.now();
    if (idle) {
      idle = false;
      windowStart = now;
      intervals = 0;
      samples = 0;
      msSum = 0;
    } else {
      intervals += 1;
    }
    samples += 1;
    msSum += ms;
    const elapsed = now - windowStart;
    if (elapsed >= PERF_INTERVAL_MS && intervals > 0) {
      lastMs = msSum / samples;
      showPerf(`${Math.round((intervals * 1000) / elapsed)} i/s`);
      windowStart = now;
      intervals = 0;
      samples = 0;
      msSum = 0;
    }
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(goIdle, PERF_IDLE_MS);
  };

  parent.append(panel);

  return () => {
    unsubscribe();
    cancelAnimationFrame(pendingSync);
    window.clearTimeout(idleTimer);
    renderer.onFrame = null;
    panel.remove();
  };
}
