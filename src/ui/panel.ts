// Control panel: every parameter of the state, bound both ways. Controls write only through
// `store.update`, and the panel re-reads the whole state after every change, whoever made it.
import { centerToDecimal, pan, setCenterFromDecimal, setZoomLog10, zoomLog10 } from '../math/deep';
import type { Vec3 } from '../render/camera';
import type { Renderer } from '../render/renderer';
import { defaultState, MAX_EYE_DISTANCE, MAX_FOV, MIN_FOV, PALETTES, type AppState, type DeepPlane, type Store, type ViewMode } from '../state';
import { clamp, clampFov, followZoom, ITERATION_STEP, MIN_ZOOM_LOG10, stepIterations, wrapAngle, zoomPlane } from './input';

const DEG = 180 / Math.PI;
const BUTTON_ZOOM_FACTOR = 2;
const BUTTON_PAN_STEP = 0.1;
const ITERATION_SLIDER_MAX = 5000;
/** Highest zoom the log10 field accepts: far beyond what any reference orbit can be computed for, below the BigInt size limit. */
const MAX_ZOOM_LOG10_FIELD = 1e6;
/** The cycle slider moves log2(cycle), from 8 to 1024 iterations. */
const CYCLE_LOG2_MIN = 3;
const CYCLE_LOG2_MAX = 10;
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

/** Manual iteration count: any edit of the count turns the automatic count off. */
function setIterations(state: AppState, value: number): void {
  state.autoIterations = false;
  state.plane.iterations = value;
}

/** Builds the panel into `parent`. Returns a function that removes it. */
export function mountPanel(parent: HTMLElement, store: Store, renderer: Renderer): () => void {
  const syncs: ((state: AppState) => void)[] = [];

  /** Number field committed on Enter or blur; full double precision, never rewritten while typed in. */
  const numberInput = (read: Read, write: Write, options: { integer?: boolean; min?: number; max?: number; title: string }) => {
    const input = h('input', { type: 'number', step: options.integer ? '1' : 'any', title: options.title });
    if (options.min !== undefined) input.min = String(options.min);
    if (options.max !== undefined) input.max = String(options.max);
    const show = (state: AppState): void => {
      const text = String(read(state));
      if (input.value !== text) input.value = text;
    };
    input.addEventListener('change', () => {
      const value = options.integer ? Math.trunc(input.valueAsNumber) : input.valueAsNumber;
      if (
        Number.isFinite(value) &&
        (options.min === undefined || value >= options.min) &&
        (options.max === undefined || value <= options.max)
      ) {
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

  const checkbox = (read: (state: AppState) => boolean, write: (state: AppState, value: boolean) => void) => {
    const input = h('input', { type: 'checkbox' });
    input.addEventListener('change', () => store.update((state) => write(state, input.checked)));
    syncs.push((state) => {
      input.checked = read(state);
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

  const field = (label: string, input: HTMLInputElement | HTMLSelectElement) =>
    h('label', { className: 'field' }, h('span', {}, label), input);

  const checkRow = (label: string, title: string, input: HTMLInputElement) =>
    h('label', { className: 'check', title }, input, h('span', {}, label));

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

  const panPlane = (dx: number, dy: number) => store.update((state) => pan(state.plane, dx, dy));

  // Center of the view as decimal text of any length. The conversion is redone only when the
  // center or the depth (which sets the number of digits) changed.
  let decimal = { re: '', im: '' };
  let decimalOf: { re: bigint; im: bigint; bits: number; spanExp: number } | null = null;
  const centerText = (plane: DeepPlane): { re: string; im: string } => {
    const { center, spanExp } = plane;
    if (
      decimalOf === null ||
      decimalOf.re !== center.re ||
      decimalOf.im !== center.im ||
      decimalOf.bits !== center.bits ||
      decimalOf.spanExp !== spanExp
    ) {
      decimal = centerToDecimal(plane);
      decimalOf = { re: center.re, im: center.im, bits: center.bits, spanExp };
    }
    return decimal;
  };

  const centerRe = h('input', {
    type: 'text',
    spellcheck: false,
    autocomplete: 'off',
    title: 'Partie réelle du centre de la vue, avec autant de chiffres que voulu (Entrée pour valider)',
  });
  const centerIm = h('input', {
    type: 'text',
    spellcheck: false,
    autocomplete: 'off',
    title: 'Partie imaginaire du centre de la vue, avec autant de chiffres que voulu (Entrée pour valider)',
  });
  const showCenter = (state: AppState, force: boolean): void => {
    const text = centerText(state.plane);
    if ((force || document.activeElement !== centerRe) && centerRe.value !== text.re) centerRe.value = text.re;
    if ((force || document.activeElement !== centerIm) && centerIm.value !== text.im) centerIm.value = text.im;
  };
  /** Only an edited part is parsed, so the other keeps the digits the display does not show. An invalid one reverts. */
  const commitCenter = (): void => {
    const shown = centerText(store.state.plane);
    const re = centerRe.value !== shown.re ? centerRe.value : null;
    const im = centerIm.value !== shown.im ? centerIm.value : null;
    if (re !== null || im !== null) {
      store.update((state) => {
        setCenterFromDecimal(state.plane, re, im);
      });
    }
    showCenter(store.state, true);
  };
  for (const input of [centerRe, centerIm]) {
    input.addEventListener('change', commitCenter);
    input.addEventListener('blur', () => showCenter(store.state, true));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') commitCenter();
      else if (event.key === 'Escape') showCenter(store.state, true);
    });
  }
  syncs.push((state) => showCenter(state, false));

  const zoomReadout = h('output', { className: 'readout', title: 'Grossissement par rapport à la vue de départ' });
  syncs.push((state) => {
    zoomReadout.replaceChildren('× 10', h('sup', {}, zoomLog10(state.plane).toFixed(1)));
  });

  const paletteSelect = h('select', { title: 'Palette de couleurs ; « Gris » est le rendu du programme d’origine' });
  for (const palette of PALETTES) paletteSelect.append(h('option', { value: palette.id, textContent: palette.label }));
  paletteSelect.addEventListener('change', () => {
    const palette = PALETTES.find((candidate) => candidate.id === paletteSelect.value);
    if (palette) {
      store.update((state) => {
        state.coloring.palette = palette.id;
      });
    }
  });
  syncs.push((state) => {
    if (paletteSelect.value !== state.coloring.palette) paletteSelect.value = state.coloring.palette;
  });

  const cycleInput = rangeInput(
    CYCLE_LOG2_MIN,
    CYCLE_LOG2_MAX,
    0.01,
    (state) => Math.log2(state.coloring.cycle),
    (state, value) => {
      state.coloring.cycle = Math.round(2 ** clamp(value, CYCLE_LOG2_MIN, CYCLE_LOG2_MAX));
    },
    'Cycle des couleurs',
  );
  const offsetInput = rangeInput(
    0,
    0.99,
    0.01,
    (state) => state.coloring.offset,
    (state, value) => {
      state.coloring.offset = clamp(value, 0, 0.99);
    },
    'Décalage des couleurs',
  );
  const smoothInput = checkbox(
    (state) => state.coloring.smooth,
    (state, value) => {
      state.coloring.smooth = value;
    },
  );
  // Gray is the original coloring: cycle, offset and smoothing do not apply to it.
  syncs.push((state) => {
    const gray = state.coloring.palette === 'gray';
    cycleInput.disabled = gray;
    offsetInput.disabled = gray;
    smoothInput.disabled = gray;
  });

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
  const deepBadge = h('span', {
    className: 'badge deep',
    textContent: 'précision étendue',
    title: 'Zoom au-delà des flottants 32 bits : orbite de référence en haute précision sur le processeur, écarts itérés sur le GPU',
    hidden: true,
  });
  const busyBadge = h('span', {
    className: 'badge busy',
    textContent: 'calcul…',
    title: 'Orbite de référence en cours de calcul ; l’image précédente reste affichée',
    hidden: true,
  });
  const status = h('span', { className: 'status', role: 'status' }, deepBadge, busyBadge);

  const panel = h(
    'details',
    { className: 'panel', open: !window.matchMedia(COMPACT_VIEWPORT).matches },
    h('summary', { className: 'panel-head' }, h('span', { className: 'panel-title' }, 'Fractale'), h('span', { className: 'head-meta' }, status, perf)),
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
        'Plan complexe',
        'plane',
        true,
        field('Centre — partie réelle', centerRe),
        field('Centre — partie imaginaire', centerIm),
        h('div', { className: 'row' }, h('span', { className: 'label' }, 'Zoom'), zoomReadout),
        h(
          'div',
          { className: 'row' },
          button('−', `Zoom arrière ÷${BUTTON_ZOOM_FACTOR} autour du centre`, () =>
            zoomPlane(store, 1 / BUTTON_ZOOM_FACTOR, store.state.plane.width / 2, store.state.plane.height / 2),
          ),
          numberInput(
            (state) => Math.round(zoomLog10(state.plane) * 100) / 100,
            (state, value) => {
              setZoomLog10(state.plane, value);
              followZoom(state);
            },
            {
              min: MIN_ZOOM_LOG10,
              max: MAX_ZOOM_LOG10_FIELD,
              title: 'Grossissement en puissance de 10 : 3 = × 1000 (Entrée pour valider)',
            },
          ),
          button('+', `Zoom avant ×${BUTTON_ZOOM_FACTOR} autour du centre`, () =>
            zoomPlane(store, BUTTON_ZOOM_FACTOR, store.state.plane.width / 2, store.state.plane.height / 2),
          ),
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
      ),
      section(
        'Itérations',
        'iterations',
        true,
        h(
          'div',
          { className: 'row' },
          button(`−${ITERATION_STEP}`, `Itérations −${ITERATION_STEP} (touche −)`, () => stepIterations(store, -1)),
          numberInput((state) => state.plane.iterations, setIterations, {
            integer: true,
            title: 'Nombre maximal d’itérations (Entrée pour valider)',
          }),
          button(`+${ITERATION_STEP}`, `Itérations +${ITERATION_STEP} (touche +)`, () => stepIterations(store, 1)),
        ),
        rangeInput(1, ITERATION_SLIDER_MAX, 1, (state) => state.plane.iterations, (state, value) => setIterations(state, Math.round(value)), 'Itérations'),
        checkRow(
          'Automatiques (selon le zoom)',
          'Le nombre d’itérations suit la profondeur du zoom ; modifier le nombre repasse en réglage manuel',
          checkbox(
            (state) => state.autoIterations,
            (state, value) => {
              state.autoIterations = value;
              followZoom(state);
            },
          ),
        ),
      ),
      section(
        'Couleurs',
        'colors',
        true,
        field('Palette', paletteSelect),
        h(
          'div',
          { className: 'palette-options' },
          sliderRow('Cycle', 'Nombre d’itérations sur lequel la palette se répète', cycleInput, (state) => String(state.coloring.cycle)),
          sliderRow('Décalage', 'Décalage de la palette le long du cycle', offsetInput, (state) => state.coloring.offset.toFixed(2)),
          checkRow('Lissage', 'Compte d’itérations fractionnaire : supprime les bandes de couleur', smoothInput),
          h('p', { className: 'hint' }, 'Le lissage s’écarte du calcul d’origine (rayon d’échappement plus grand).'),
        ),
      ),
      section(
        'Caméra',
        'camera',
        false,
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
          h('dt', {}, 'Molette'),
          h('dd', {}, 'zoom sous le curseur'),
          keys('Ctrl', 'Maj'),
          h('dd', {}, '+ molette : champ de vision (sphère), zoom (plat)'),
          h('dt', {}, 'Glisser'),
          h('dd', {}, 'sphère : regarder autour · plat : déplacer le plan'),
          h('dt', {}, 'Pincer'),
          h('dd', {}, 'zoom entre les doigts'),
          h('dt', {}, 'Double-clic'),
          h('dd', {}, 'zoom ×2 sur le point (double appui au doigt)'),
          keys('Z', 'S'),
          h('dd', {}, 'maintenues : zoom avant, arrière au centre de l’écran, ×4 plus vite avec Maj (W S en QWERTY)'),
          keys('Q', 'D'),
          h('dd', {}, 'déplacer le plan à gauche, à droite (A D en QWERTY)'),
          keys('←', '↑', '↓', '→'),
          h('dd', {}, 'déplacer le plan'),
          keys('+', '−'),
          h('dd', {}, `itérations ±${ITERATION_STEP} (passe en réglage manuel)`),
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
    panel.dataset.palette = state.coloring.palette;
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

  renderer.onStatus = (renderStatus) => {
    deepBadge.hidden = renderStatus.path !== 'deep';
    busyBadge.hidden = !renderStatus.computing;
  };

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
    renderer.onStatus = null;
    panel.remove();
  };
}
