// Control panel: every parameter of the state, bound both ways. Controls write only through
// `store.update`, and the panel re-reads the whole state after every change, whoever made it.
import { COLOR_PROGRAMS, describePalette, PALETTE_ALGOS, rebootColors, spaceColors } from '../fractol/colors';
import { formatCDouble } from '../fractol/export';
import { KEY_PROFILES, type KeyEffect } from '../fractol/navigation';
import { PRESETS } from '../fractol/presets';
import { SHIP_SPOTS } from '../fractol/spots';
import type { Formula, KeyProfile } from '../fractol/types';
import { centerToDecimal, pan, setCenterFromDecimal, setZoomLog10, zoomLog10 } from '../math/deep';
import type { Vec3 } from '../render/camera';
import type { Renderer } from '../render/renderer';
import { defaultState, MAX_EYE_DISTANCE, MAX_FOV, MIN_FOV, PALETTES, type AppState, type DeepPlane, type Store, type ViewMode } from '../state';
import type { ExportKind, ExportReply, ExportRequest } from './export.worker';
import { applyPreset, applySpot, followZoom, MAX_KOCH_DEPTH, withFormulaType, type FormulaType } from './fractolState';
import { clamp, clampFov, ITERATION_STEP, MIN_ZOOM_LOG10, stepIterations, wrapAngle, zoomPlane } from './input';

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
const APP_PRESET = 'app';
const MAX_EXPORT_SIDE = 4096;
const DEFAULT_EXPORT_WIDTH = 900;
const DEFAULT_EXPORT_HEIGHT = 600;
const SMOOTH_TITLE = 'Compte d’itérations fractionnaire : supprime les bandes de couleur';

const PROFILE_LABELS: Record<KeyProfile, string> = {
  app: 'Application — zoom continu, itérations ±100',
  'fractol-c5c5c85': 'fractol — premières versions (c5c5c85 à d9c71d4, 7b1c7e4)',
  'fractol-94930a7': 'fractol 94930a7 — couleurs sur Espace',
  'fractol-6afe367': 'fractol 6afe367 à 25ed2e8 — constantes 1–4',
  'fractol-57feb0f': 'fractol 57feb0f et 5b7685d — itérations ±10',
  'fractol-f428fce': 'fractol f428fce — pas de dix, minimum de 1',
  'fractol-8a4a43e': 'fractol 8a4a43e à 97c2a38 — pas de cinq, palette recalculée',
  'fractol-22e6199': 'fractol 22e6199 à 89fe87b — palette Mandelbrot sur Espace',
  'fractol-8eb83e2': 'fractol 8eb83e2 — toutes les palettes sur Espace',
  fractol: 'fractol 4c565de et fractol-V2 ef3c1c5 — puissance réglable',
  simple: 'simple_fractol — navire ardent et itérations +20 / −5',
  'v2-547400d': 'fractol-V2 547400d — première table logarithmique',
  'v2-29e33a5': 'fractol-V2 29e33a5 et de579c8 — Julia sur J',
  'v2-cbe574f': 'fractol-V2 cbe574f — seuil réglable et image.bmp',
  'v2-d016cb1': 'fractol-V2 d016cb1 — constantes fines et impression des paramètres',
  'v2-1b67bfc': 'fractol-V2 1b67bfc et 7c55ebc — Newton linéaire et BMP',
  'v2-c36cd2b': 'fractol-V2 c36cd2b — FdF dérivé des couleurs',
  v2: 'fractol-V2 baa4736 à e69ee8c — Newton, FdF et impression des couleurs',
  home: 'fractolhome — S demande de redimensionner la fenêtre',
};

const PATH_LABELS: Partial<Record<string, readonly [string, string]>> = {
  direct: ['GPU direct', 'Calcul direct sur la carte graphique'],
  deep: ['précision étendue', 'Orbite de référence en haute précision sur le processeur, écarts itérés sur le GPU'],
  family: ['GPU · famille fractol', 'Orbite de référence en haute précision pour cette formule fractol'],
  cpu: ['processeur', 'Calcul progressif sur le processeur'],
};

type Read = (state: AppState) => number;
type Write = (state: AppState, value: number) => void;

const readFormula = <K extends keyof Formula>(key: K) => (state: AppState): Formula[K] => state.formula[key];
const writeFormula = <K extends keyof Formula>(key: K) => (state: AppState, value: Formula[K]): void => {
  if (state.formula[key] !== value) state.formula = { ...state.formula, [key]: value };
};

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

/** Builds the panel and the effects shared by its buttons and the scene shortcuts. */
export function mountPanel(parent: HTMLElement, store: Store, renderer: Renderer) {
  const syncs: ((state: AppState) => void)[] = [];

  /** Full double precision, never rewritten while being typed. */
  const numberInput = (
    read: Read, write: Write, options: { integer?: boolean; step?: number; live?: boolean; min?: number; max?: number; title: string },
  ) => {
    const input = h('input', { type: 'number', step: String(options.step ?? (options.integer ? 1 : 'any')), title: options.title });
    if (options.min !== undefined) input.min = String(options.min);
    if (options.max !== undefined) input.max = String(options.max);
    const show = (state: AppState): void => {
      const text = String(read(state));
      if (input.value !== text) input.value = text;
    };
    const change = (): void => {
      const value = options.integer ? Math.trunc(input.valueAsNumber) : input.valueAsNumber;
      if (
        Number.isFinite(value) &&
        (options.min === undefined || value >= options.min) &&
        (options.max === undefined || value <= options.max) &&
        (!options.live || value !== read(store.state))
      ) {
        store.update((state) => write(state, value));
      }
    };
    if (options.live) input.addEventListener('input', change);
    input.addEventListener('change', () => {
      change();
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
      const value = clamp(read(state), min, max);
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

  const selectInput = <T extends string>(
    options: readonly (readonly [T, string])[], read: (state: AppState) => T, write: (state: AppState, value: T) => void,
  ) => {
    const input = h('select', {}, ...options.map(([value, textContent]) => h('option', { value, textContent })));
    input.addEventListener('change', () => {
      const choice = options.find(([value]) => value === input.value);
      if (choice) store.update((state) => write(state, choice[0]));
    });
    syncs.push((state) => {
      const value = read(state);
      if (input.value !== value) input.value = value;
    });
    return input;
  };

  const when = (visible: (state: AppState) => boolean, ...children: Node[]) => {
    const group = h('div', { className: 'control-group' }, ...children);
    syncs.push((state) => {
      const hide = !visible(state);
      if (group.hidden !== hide) group.hidden = hide;
    });
    return group;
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

  const presetInput = h('select', {}, h('option', { value: APP_PRESET, textContent: 'Application (z² + c d’origine)' }));
  const spots = h('optgroup', { label: 'Navire ardent — lieux à explorer' });
  for (const spot of SHIP_SPOTS) spots.append(h('option', { value: spot.id, textContent: spot.label }));
  presetInput.append(spots);
  const repositories = new Map<string, HTMLOptGroupElement>();
  for (const preset of PRESETS) {
    const repo = preset.source.slice(0, preset.source.indexOf('@'));
    let group = repositories.get(repo);
    if (!group) {
      group = h('optgroup', { label: repo });
      repositories.set(repo, group);
      presetInput.append(group);
    }
    group.append(h('option', { value: preset.id, textContent: preset.label, title: preset.source }));
  }
  const selectPreset = (): void => {
    const spot = SHIP_SPOTS.find(({ id }) => id === presetInput.value);
    const preset = PRESETS.find(({ id }) => id === presetInput.value);
    store.update((state) => Object.assign(state, spot ? applySpot(state, spot) : applyPreset(state, preset)));
    exportWidth.value = String(preset?.width ?? DEFAULT_EXPORT_WIDTH);
    exportHeight.value = String(preset?.height ?? DEFAULT_EXPORT_HEIGHT);
  };
  presetInput.addEventListener('change', selectPreset);
  const presetsSection = section('Préréglages', 'presets', true,
    field('Vue de départ', presetInput),
    h('div', { className: 'row' }, button('Réappliquer', 'Rétablir les réglages du préréglage sélectionné', selectPreset)),
  );

  const escape = (state: AppState) => state.formula.kind === 'escape';
  const newton = (state: AppState) => state.formula.kind === 'newton';
  const usesPower = (state: AppState) => state.formula.op === 'product' || state.formula.op === 'squarings';
  const usesCos = (state: AppState) => state.formula.index === 'logCos' || state.formula.index === 'logCosInt' || state.formula.index === 'logt';
  const constant = (key: 'c1' | 'c2', label: string) => h('div', { className: 'control-group' },
    field(label, numberInput(readFormula(key), writeFormula(key), { min: -4, max: 4, step: 0.005, live: true, title: label })),
    rangeInput(-4, 4, 0.005, readFormula(key), writeFormula(key), `${label} (curseur)`),
  );
  const formulaSection = section('Formule', 'formula', true,
    field('Type', selectInput<FormulaType>(
      [['mandelbrot', 'Mandelbrot'], ['julia', 'Julia'], ['newton', 'Newton'], ['koch', 'Koch']],
      ({ formula }) => formula.kind === 'escape' ? (formula.julia ? 'julia' : 'mandelbrot') : formula.kind,
      (state, type) => Object.assign(state, withFormulaType(state, type)),
    )),
    when((state) => newton(state) || (escape(state) && usesPower(state)),
      field('Puissance p (entier)', numberInput(readFormula('power'), writeFormula('power'), {
        integer: true, live: true, title: 'Exposant entier p, ou nombre de carrés successifs + 1',
      })),
    ),
    when((state) => newton(state) || (escape(state) && state.formula.julia),
      h('div', { className: 'grid2' }, constant('c1', 'c1 — Partie réelle'), constant('c2', 'c2 — Partie imaginaire')),
    ),
    when((state) => newton(state) ? state.formula.newton !== 'rht' :
      escape(state) && (usesPower(state) || state.formula.op === 'product2'),
      checkRow('Navire ardent (Burning Ship)', 'Prend |re(z)| et |im(z)| avant la puissance', checkbox(readFormula('burn'), writeFormula('burn'))),
    ),
    when(escape,
      field('Opération — z ← op(z) + c', selectInput<Formula['op']>([
        ['product', 'Produit : z^p'], ['squarings', 'Carrés successifs : z^(2^(p − 1))'],
        ['square', 'Carré en ligne : z²'], ['inti', 'pow_inti : réutilise le nouveau réel'],
        ['plus', 'Somme re² + im²'], ['product2', 'Produit : puissance fixée à 2'],
      ], readFormula('op'), writeFormula('op'))),
      field('Condition pour continuer', selectInput<Formula['bailout']>([
        ['abs2', '|z| < 2'], ['sq4', '|z|² < 4'], ['sq3', '|z|² < 3'], ['modf', '|z|² < 2,6 + modf × 0,05'],
      ], readFormula('bailout'), writeFormula('bailout'))),
      when((state) => state.formula.bailout === 'modf', sliderRow(
        'modf', 'Décale le seuil d’échappement', rangeInput(-12, 200, 1, readFormula('modf'), writeFormula('modf'), 'modf'),
        (state) => String(state.formula.modf),
      )),
      when((state) => !state.formula.julia,
        checkRow('Départ z₀ = c', 'Commence au point c au lieu de zéro', checkbox(readFormula('startAtC'), writeFormula('startAtC'))),
      ),
      checkRow('Tester après l’itération', 'N’incrémente pas le compteur pour le pas qui s’échappe',
        checkbox(readFormula('testAfter'), writeFormula('testAfter'))),
      field('Indice de couleur / lissage', selectInput<Formula['index']>([
        ['iter', 'Itérations : i'], ['log1125', 'Double log de |z|, base 1,125'], ['log13', 'Double log de |z|, base 1,3'],
        ['logCosInt', 'Double log de |z|, cosinus (colorint / 10 entier)'], ['logLogI', 'Double log de i, base 1,75'],
        ['logCos', 'Double log de |z|², cosinus'], ['logt', 'Table logt de |z|², divisée par le cosinus'],
      ], readFormula('index'), writeFormula('index'))),
      when((state) => state.formula.index === 'logt', field('colorint de la table logt',
        numberInput(readFormula('logtColorint'), writeFormula('logtColorint'), { integer: true, live: true, title: 'Valeur de colorint employée pour construire la table logt' }),
      )),
      when(usesCos,
        checkRow('Cosinus lié à colorint', 'Recalcule le diviseur lorsque colorint change', checkbox(
          (state) => state.formula.cosColorint === 'live',
          (state, live) => writeFormula('cosColorint')(state, live ? 'live' : state.fractol.colorint),
        )),
        when((state) => state.formula.cosColorint !== 'live', field('colorint du cosinus',
          numberInput(
            (state) => state.formula.cosColorint === 'live' ? state.fractol.colorint : state.formula.cosColorint,
            writeFormula('cosColorint'),
            { integer: true, live: true, title: 'Valeur de colorint fixée pour le diviseur' },
          ),
        )),
      ),
    ),
    when(newton,
      field('Polynôme f(z) — z ← z − f(z) / f′(z)', selectInput<Formula['newton']>([
        ['linear', 'z^p + (c1·re(z) + i·c2·im(z))'], ['const', 'z^p + c1 + i·c2'],
        ['rht', 'rht : puissance repliée + z² + terme linéaire'],
      ], readFormula('newton'), writeFormula('newton'))),
      sliderRow('Précision', 'Arrêt quand |f(z)|² est inférieur à cette précision', rangeInput(
        -30, -2, 1, (state) => Math.log10(state.formula.precision),
        (state, value) => writeFormula('precision')(state, 10 ** value), 'Précision de Newton (échelle logarithmique)',
      ), (state) => state.formula.precision.toExponential(0)),
    ),
    when((state) => state.formula.kind === 'koch',
      sliderRow('Profondeur', 'Subdivisions par côté du triangle (également à la molette)', rangeInput(
        0, MAX_KOCH_DEPTH, 1, readFormula('kochDepth'), writeFormula('kochDepth'), 'Profondeur de Koch',
      ), (state) => String(state.formula.kochDepth)),
    ),
  );

  const paletteSelect = selectInput(
    PALETTES.map(({ id, label }) => [id, label]),
    (state) => state.coloring.palette,
    (state, id) => { state.coloring.palette = id; },
  );
  const algoSelect = selectInput(
    PALETTE_ALGOS.map(({ algo, label }) => [algo, label]),
    (state) => state.fractol.algo,
    (state, algo) => {
      const choices = PALETTE_ALGOS.find((candidate) => candidate.algo === algo)!;
      state.fractol = { ...COLOR_PROGRAMS[choices.variants[0]!.program] };
    },
  );
  const variantSelect = h('select');
  variantSelect.addEventListener('change', () => {
    store.update((state) => {
      const variant = PALETTE_ALGOS.find(({ algo }) => algo === state.fractol.algo)?.variants.find(({ variant }) => variant === variantSelect.value);
      if (variant) state.fractol = { ...COLOR_PROGRAMS[variant.program] };
    });
  });
  let variantsOf: AppState['fractol']['algo'] | undefined;
  syncs.push(({ fractol }) => {
    if (variantsOf !== fractol.algo) {
      const variants = PALETTE_ALGOS.find(({ algo }) => algo === fractol.algo)!.variants;
      variantSelect.replaceChildren(...variants.map(({ variant, label }) => h('option', { value: variant, textContent: label })));
      variantsOf = fractol.algo;
    }
    if (variantSelect.value !== fractol.variant) variantSelect.value = fractol.variant;
  });
  const palettePreview = h('pre', { className: 'console-output', hidden: true });
  const paletteDetails = (): string => describePalette(store.state.fractol, store.state.plane.iterations);
  let describedColors: AppState['fractol'] | undefined;
  let describedIterations: number | undefined;
  const syncPalettePreview = ({ fractol, plane }: AppState): void => {
    if (palettePreview.hidden || (describedColors === fractol && describedIterations === plane.iterations)) return;
    palettePreview.textContent = paletteDetails();
    describedColors = fractol;
    describedIterations = plane.iterations;
  };
  syncs.push(syncPalettePreview);
  const fractolOptions = when((state) => state.coloring.palette === 'fractol',
    field('Algorithme', algoSelect),
    field('Variante historique', variantSelect),
    field('colorint', numberInput((state) => state.fractol.colorint, (state, colorint) => {
      state.fractol = { ...state.fractol, colorint, builtIter: 0 };
    }, { integer: true, live: true, title: 'Paramètre de couleurs des programmes fractol' })),
    h('div', { className: 'row' },
      button('Espace', 'Appliquer la touche Espace du profil de couleurs', () => store.update((state) => {
        state.fractol = spaceColors(state.fractol, state.nav.keys, state.formula, state.plane.iterations);
      })),
      button('Reboot couleurs', 'Relancer la palette quand la version historique le permet', () => store.update((state) => {
        state.fractol = rebootColors(state.fractol, state.nav.keys);
      })),
    ),
    h('div', { className: 'row' }, button('Voir les 9 premières couleurs', 'Valeurs RVB affichées par la touche V', () => {
      palettePreview.hidden = !palettePreview.hidden;
      syncPalettePreview(store.state);
    })),
    palettePreview,
  );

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
  const smoothRow = checkRow('Lissage', SMOOTH_TITLE, smoothInput);
  let smoothApplies = true;
  const syncSmoothing = (state: AppState): void => {
    const appPalette = state.coloring.palette !== 'gray' && state.coloring.palette !== 'fractol';
    smoothInput.disabled = !appPalette || !smoothApplies;
    smoothRow.title = !appPalette
      ? 'Ce lissage ne s’applique pas aux palettes Gris et fractol.'
      : smoothApplies ? SMOOTH_TITLE
        : 'Le calcul sur processeur utilise directement l’indice de la formule, sans ce lissage supplémentaire.';
  };
  syncs.push((state) => {
    cycleInput.disabled = offsetInput.disabled = state.coloring.palette === 'gray';
    syncSmoothing(state);
  });

  const notchCount = h('output', { className: 'readout' });
  syncs.push((state) => {
    const text = String(state.fractolZoom);
    if (notchCount.textContent !== text) notchCount.textContent = text;
  });
  const navigationSection = section('Navigation', 'navigation', false,
    field('Molette', selectInput<AppState['nav']['wheel']>([
      ['smooth', 'Application : zoom progressif'], ['v1', 'fractol : déplacement successif des bords'],
      ['v1floor', 'fractol : bords successifs, plancher hors Julia'], ['x2', 'fractol-V2 : ×2 par cran'],
      ['x2floor', 'fractol-V2 : ×2 par cran avec plancher'],
    ], (state) => state.nav.wheel, (state, value) => { state.nav.wheel = value; })),
    field('Déplacement par flèche', selectInput<AppState['nav']['pan']>([
      ['view', 'Application : 5 % de la vue'], ['cosh', 'fractol : 0,1 / cosh(zoom^0,75)'], ['fixed', 'fractol-V2 : 0,1'],
    ], (state) => state.nav.pan, (state, value) => { state.nav.pan = value; })),
    field('Formule des itérations automatiques', selectInput<AppState['nav']['auto']>([
      ['depth', 'Application : profondeur réelle du zoom'], ['m50', '50 + tronc(zoom × 1,3)'],
      ['m50b', 'tronc(50 + zoom × 1,3)'], ['m47', 'tronc(47 + zoom × 2,2)'],
      ['j95a', '95 + tronc(zoom × 1,2)'], ['j95b', 'tronc(95 + zoom × 1,4)'],
    ], (state) => state.nav.auto, (state, value) => { state.nav.auto = value; followZoom(state); })),
    field('Profil clavier', selectInput(
      (Object.keys(KEY_PROFILES) as KeyProfile[]).map((id) => [id, PROFILE_LABELS[id]]),
      (state) => state.nav.keys, (state, id) => { state.nav.keys = id; },
    )),
    h('div', { className: 'row' }, h('span', { className: 'label' }, 'Crans de zoom'), notchCount),
  );

  const toastText = h('pre', { className: 'console-output', role: 'status' });
  const toast = h('div', { className: 'toast', hidden: true }, toastText,
    button('Fermer', 'Fermer le message', () => { toast.hidden = true; }),
  );
  let toastTimer = 0;
  function showToast(message: string, duration = 8000): void {
    window.clearTimeout(toastTimer);
    toastText.textContent = message;
    toast.hidden = false;
    if (duration > 0) toastTimer = window.setTimeout(() => { toast.hidden = true; }, duration);
  }

  const sizeInput = (value: number) => h('input', {
    type: 'number', value: String(value), min: '1', max: String(MAX_EXPORT_SIDE), step: '1', required: true,
  });
  const exportWidth = sizeInput(DEFAULT_EXPORT_WIDTH);
  const exportHeight = sizeInput(DEFAULT_EXPORT_HEIGHT);
  const fdfMode = h('select', {},
    h('option', { value: 'fdf-calc', textContent: 'FdF : valeurs de calcul (baa4736 à HEAD)' }),
    h('option', { value: 'fdf-color', textContent: 'FdF : valeurs dérivées des couleurs (c36cd2b)' }),
  );
  let profileOfExport: KeyProfile | undefined;
  syncs.push((state) => {
    const profile = state.nav.keys;
    if (profile !== profileOfExport) {
      fdfMode.value = KEY_PROFILES[profile].save === 'fdf-color' ? 'fdf-color' : 'fdf-calc';
      profileOfExport = profile;
    }
  });
  let exportWorker: Worker | null = null;
  let exporting = false;
  const bmpButton = button('Enregistrer BMP', 'Télécharger la vue avec la palette fractol', () => runEffect('bmp'));
  const fdfButton = button('Exporter FDF', 'Télécharger la grille du plan en format FdF',
    () => runEffect(fdfMode.value === 'fdf-color' ? 'fdf-color' : 'fdf-calc'));
  const exportSection = section('Export', 'export', false,
    h('div', { className: 'grid2' }, field('Largeur (px)', exportWidth), field('Hauteur (px)', exportHeight)),
    field('Variante FdF', fdfMode),
    h('div', { className: 'row' }, bmpButton, fdfButton),
    h('p', { className: 'hint' }, 'Recalcul en précision double. Le BMP utilise la palette fractol ; le FdF exporte la grille du plan à plat.'),
  );
  const finishExport = (): void => { exporting = bmpButton.disabled = fdfButton.disabled = false; };
  function startExport(kind: ExportKind): void {
    if (exporting) return;
    if (!exportWidth.reportValidity() || !exportHeight.reportValidity()) {
      showToast(`Dimensions d’export : choisissez des entiers de 1 à ${MAX_EXPORT_SIDE} pixels.`);
      return;
    }
    if (exportWorker === null) {
      exportWorker = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' });
      exportWorker.onmessage = ({ data }: MessageEvent<ExportReply>) => {
        finishExport();
        if ('error' in data) {
          showToast(`Échec de l’export : ${data.error}`);
          return;
        }
        const url = URL.createObjectURL(new Blob([data.bytes], { type: data.mime }));
        const link = h('a', { href: url, download: data.name });
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
        showToast(`Téléchargement : ${data.name}`);
      };
      exportWorker.onerror = () => {
        exportWorker?.terminate();
        exportWorker = null;
        finishExport();
        showToast('Le calcul de l’export a échoué.');
      };
    }
    const { formula, fractol, plane, nav, mode, camera } = store.state;
    exportWorker.postMessage({
      kind, legacyBmpName: nav.keys === 'v2-cbe574f', formula, colors: fractol, plane,
      camera: kind === 'bmp' && mode === 'sphere' ? camera : null,
      width: exportWidth.valueAsNumber, height: exportHeight.valueAsNumber,
    } satisfies ExportRequest);
    exporting = bmpButton.disabled = fdfButton.disabled = true;
    showToast('Calcul de l’export…', 0);
  }

  function runEffect(effect: KeyEffect): void {
    switch (effect) {
      case 'escape':
        presetInput.value = APP_PRESET;
        exportWidth.value = String(DEFAULT_EXPORT_WIDTH);
        exportHeight.value = String(DEFAULT_EXPORT_HEIGHT);
        toast.hidden = true;
        store.reset();
        break;
      case 'print': {
        const { formula, plane, fractol, fractolZoom } = store.state;
        const { power, modf, c1, c2, burn, julia } = formula;
        showToast(
          `zoom: ${fractolZoom}, max_iter: ${plane.iterations}, power: ${power}, colorint: ${fractol.colorint}, ` +
          `modf: ${modf}, c1: ${formatCDouble(c1)}, c2: ${formatCDouble(c2)}, burn: ${Number(burn)}, julia: ${Number(julia)}`,
        );
        break;
      }
      case 'print-palette': showToast(paletteDetails(), 12_000); break;
      case 'resize': showToast('La fenêtre n’est pas redimensionnée dans le navigateur. Vous pouvez choisir les dimensions dans Export.'); break;
      default: startExport(effect);
    }
  }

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
  const pathBadge = h('span', { className: 'badge path', hidden: true });
  const precisionBadge = h('span', {
    className: 'badge warning', textContent: 'précision limitée',
    title: 'À ce zoom, le calcul sur processeur ne distingue plus certains pixels en précision double.',
    hidden: true,
  });
  const busyBadge = h('span', {
    className: 'badge busy',
    textContent: 'calcul…',
    title: 'Calcul de l’image ou de l’orbite de référence en cours',
    hidden: true,
  });
  const status = h('span', { className: 'status', role: 'status' }, pathBadge, precisionBadge, busyBadge);

  const panel = h(
    'details',
    { className: 'panel', open: !window.matchMedia(COMPACT_VIEWPORT).matches },
    h('summary', { className: 'panel-head' }, h('span', { className: 'panel-title' }, 'Fractale'), h('span', { className: 'head-meta' }, status, perf)),
    h(
      'div',
      { className: 'panel-body' },
      presetsSection,
      formulaSection,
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
        h('div', { className: 'row' }, button('Réinitialiser', 'Revenir à l’état de départ de l’application', () => runEffect('escape'))),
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
        fractolOptions,
        when((state) => state.coloring.palette !== 'fractol',
          h('div', { className: 'palette-options' },
            sliderRow('Cycle', 'Nombre d’itérations sur lequel la palette se répète', cycleInput, (state) => String(state.coloring.cycle)),
            sliderRow('Décalage', 'Décalage de la palette le long du cycle', offsetInput, (state) => state.coloring.offset.toFixed(2)),
            smoothRow,
            h('p', { className: 'hint' }, 'Le lissage s’écarte du calcul d’origine (rayon d’échappement plus grand).'),
          ),
        ),
      ),
      navigationSection,
      exportSection,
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
          keys('H', 'V'),
          h('dd', {}, 'afficher les paramètres ou les neuf premières couleurs'),
        ),
        h('p', { className: 'hint' },
          'Selon le profil historique : 1–4, Z, Q, W, A, E et Tab modifient c1 et c2 ; P / O la puissance ; ' +
          'B le navire ardent ; X / W le seuil ; J le type de fractale ; Espace la palette ; S enregistre. ' +
          'Au pavé numérique : + / − pour les itérations, 4 / 5 pour la précision (Verr. Num. désactivé). ' +
          'Cliquez sur l’image pour quitter un champ avant d’utiliser un raccourci.',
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
    const path = PATH_LABELS[renderStatus.path];
    pathBadge.hidden = path === undefined;
    if (path) {
      [pathBadge.textContent, pathBadge.title] = path;
    }
    precisionBadge.hidden = !('precisionLimited' in renderStatus && renderStatus.precisionLimited === true);
    smoothApplies = !('smoothApplies' in renderStatus && renderStatus.smoothApplies === false);
    syncSmoothing(store.state);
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

  parent.append(panel, toast);

  return {
    runEffect,
    dispose() {
      unsubscribe();
      cancelAnimationFrame(pendingSync);
      window.clearTimeout(idleTimer);
      window.clearTimeout(toastTimer);
      exportWorker?.terminate();
      renderer.onFrame = null;
      renderer.onStatus = null;
      panel.remove();
      toast.remove();
    },
  };
}
