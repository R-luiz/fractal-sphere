import type { ColorProgram } from './colorTypes';
import type { ViewBounds } from './navigation';
import { ORIGINAL_FORMULA, type AutoIterFormula, type Formula, type FractolNav, type IndexFormula, type KeyProfile } from './types';

type Source = `${'fractol' | 'fractol-V2' | 'simple_fractol' | 'fractolhome'}@${string}`;

export interface Preset {
  readonly id: string;
  readonly label: string;
  readonly source: Source;
  readonly formula: Readonly<Formula>;
  readonly view: Readonly<ViewBounds>;
  readonly width: number;
  readonly height: number;
  readonly maxIter: number;
  readonly colors: ColorProgram;
  readonly nav: Readonly<FractolNav>;
}

const MANDEL: ViewBounds = { xmin: -2, xmax: 1, ymin: -1, ymax: 1 };
const JULIA: ViewBounds = { xmin: -1, xmax: 1, ymin: -1.2, ymax: 1.2 };
const SHIP: ViewBounds = { xmin: -2, xmax: 1.5, ymin: -2, ymax: 0.5 };
const SIMPLE_JULIA: ViewBounds = { xmin: -2, xmax: 2, ymin: -2, ymax: 2 };
const V2_WIDE: ViewBounds = { xmin: -2.2, xmax: 1.2, ymin: -1.2, ymax: 1.2 };
const V2_SQUARE: ViewBounds = { xmin: -1.8, xmax: 1.2, ymin: -1.8, ymax: 1.2 };
const V2_JULIA: ViewBounds = { ...JULIA, xmax: 1.2 };
const KOCH: ViewBounds = { xmin: 0, xmax: 1100, ymin: 0, ymax: 1100 };

function preset(
  source: Source,
  mode: string,
  label: string,
  formula: Partial<Formula>,
  [view, width, height, maxIter]: readonly [ViewBounds, number, number, number],
  colors: ColorProgram,
  nav: FractolNav,
): Preset {
  return {
    id: `${source.toLowerCase().replace('@', '-')}-${mode}`,
    label, source, formula: { ...ORIGINAL_FORMULA, ...formula }, view, width, height, maxIter, colors, nav,
  };
}

function fractolNav(keys: KeyProfile, auto: AutoIterFormula = 'depth'): FractolNav {
  return { wheel: 'v1', pan: 'cosh', auto, keys };
}

// A Julia requiring argv has no C default; use the last of the hard-coded Julia pairs as the sample.
const CLI_JULIA = { c1: -0.7, c2: 0.27015 };
// 57feb0f .. 8a4a43e add these offsets to argv. The preset represents argv 0 0.
const OFFSET_JULIA = { c1: 0.285, c2: -0.01 };

function fractolJulia(index: IndexFormula, c: Pick<Formula, 'c1' | 'c2'>): Partial<Formula> {
  return { julia: true, testAfter: true, index, ...c };
}

function fractolShip(index: IndexFormula, burn = true): Partial<Formula> {
  return { burn, startAtC: true, index };
}

const EARLY_V2_NAV: FractolNav = { wheel: 'v1floor', pan: 'cosh', auto: 'depth', keys: 'v2-547400d' };
const EARLY_V2_LOGT = { bailout: 'sq4', index: 'logt', logtColorint: 1 } as const;
const FROZEN_V2_LOGT = { ...EARLY_V2_LOGT, cosColorint: 1 } as const;
const EARLY_V2_SIZE = [MANDEL, 1500, 1125, 20] as const;
const V2_MODF_NAV: FractolNav = { ...EARLY_V2_NAV, wheel: 'x2floor', keys: 'v2-cbe574f' };
const V2_NAV: FractolNav = { wheel: 'x2', pan: 'fixed', auto: 'depth', keys: 'v2' };
const V2_NEWTON = { kind: 'newton', c1: -2.88, c2: -2.88, cosColorint: 7 } as const;
const V2_NEWTON_LINEAR = { ...V2_NEWTON, newton: 'linear', power: 5, precision: 1e-26, burn: true } as const;
const V2_NEWTON_SIZE = [V2_SQUARE, 2850, 2850, 20] as const;
const LATE_V2_LOGT = { bailout: 'sq4', index: 'logt', cosColorint: 7 } as const;
const SIMPLE_NAV: FractolNav = { wheel: 'x2floor', pan: 'cosh', auto: 'depth', keys: 'simple' };
const SIMPLE_MANDEL = { op: 'product2', bailout: 'sq3' } as const;
const SIMPLE_MANDEL_SIZE = [MANDEL, 900, 900, 80] as const;

/**
 * Startup views of the original programs (main.c / fractol.c), plus named historical variants.
 * Only the early fractol presets have historical auto max_iter on: `nav.auto === 'depth'` here
 * selects the app's auto rule if enabled later, but starts manual. A cold `j` preset represents the
 * post-reboot formula and view, with the closest startup ColorProgram (not the transient colour list).
 */
export const PRESETS: readonly Preset[] = [
  preset('fractol@c5c5c85', 'mandelbrot', 'Mandelbrot — toute première version', { index: 'log1125' },
    [MANDEL, 600, 400, 50], 'fractol-first', fractolNav('fractol-c5c5c85', 'm50')),
  preset('fractol@14a76fd', 'mandelbrot', 'Mandelbrot — sept couleurs', { index: 'log1125' },
    [MANDEL, 900, 600, 50], 'fractol-seven', fractolNav('fractol-c5c5c85', 'm50')),
  preset('fractol@14a76fd', 'julia', 'Julia — 0,285 + 0,01i', fractolJulia('log13', { c1: 0.285, c2: 0.01 }),
    [JULIA, 500, 500, 95], 'fractol-seven', fractolNav('fractol-c5c5c85', 'j95a')),
  preset('fractol@d9c71d4', 'mandelbrot', 'Mandelbrot — lissage à 1,3', { index: 'log13' },
    [MANDEL, 900, 600, 50], 'fractol-seven', fractolNav('fractol-c5c5c85', 'm50')),
  preset('fractol@d9c71d4', 'julia', 'Julia — −0,8 + 0,156i', fractolJulia('log13', { c1: -0.8, c2: 0.156 }),
    [JULIA, 500, 500, 95], 'fractol-seven', fractolNav('fractol-c5c5c85', 'j95a')),
  preset('fractol@94930a7', 'mandelbrot', 'Mandelbrot — vingt-deux bandes', { index: 'log13' },
    [MANDEL, 900, 600, 50], 'fractol-chaos22', fractolNav('fractol-94930a7', 'm50b')),
  preset('fractol@94930a7', 'julia', 'Julia — −0,7 + 0,27015i', fractolJulia('log13', CLI_JULIA),
    [JULIA, 600, 600, 95], 'fractol-chaos22', fractolNav('fractol-94930a7', 'j95b')),
  preset('fractol@6afe367', 'mandelbrot', 'Mandelbrot — lissage au cosinus', { index: 'logCosInt' },
    [MANDEL, 900, 600, 47], 'fractol-chaos22-6afe367', fractolNav('fractol-6afe367', 'm47')),
  preset('fractol@6afe367', 'julia', 'Julia — constante réglable', fractolJulia('logCosInt', CLI_JULIA),
    [JULIA, 600, 600, 95], 'fractol-chaos22-6afe367', fractolNav('fractol-6afe367', 'j95b')),
  preset('fractol@ab2bb17', 'mandelbrot', 'Mandelbrot — petite fenêtre, premières bandes', { index: 'logCosInt' },
    [MANDEL, 600, 400, 47], 'fractol-chaos22-6afe367', fractolNav('fractol-6afe367', 'm47')),
  preset('fractol@ab2bb17', 'julia', 'Julia — petite fenêtre, premières bandes', fractolJulia('logCosInt', CLI_JULIA),
    [JULIA, 500, 500, 95], 'fractol-chaos22-6afe367', fractolNav('fractol-6afe367', 'j95b')),
  preset('fractol@8b40def', 'mandelbrot', 'Mandelbrot — bandes chaotiques, intérieur inclus', { index: 'logCosInt' },
    [MANDEL, 600, 400, 47], 'fractol-chaos22-8b40def', fractolNav('fractol-6afe367', 'm47')),
  preset('fractol@8b40def', 'julia', 'Julia — bandes chaotiques, intérieur inclus', fractolJulia('logCosInt', CLI_JULIA),
    [JULIA, 500, 500, 95], 'fractol-chaos22-8b40def', fractolNav('fractol-6afe367', 'j95b')),
  // 57feb0f passes an uninitialized max_iter in all three modes. Represent it as zero until a key sets it.
  preset('fractol@57feb0f', 'mandelbrot', 'Mandelbrot — lissage par le nombre d’itérations', { index: 'logLogI' },
    [MANDEL, 600, 400, 0], 'fractol-57feb0f', fractolNav('fractol-57feb0f')),
  preset('fractol@57feb0f', 'julia', 'Julia — constante décalée, couleurs par pixel', fractolJulia('logCosInt', OFFSET_JULIA),
    [JULIA, 500, 500, 0], 'fractol-57feb0f-julia', fractolNav('fractol-57feb0f')),
  preset('fractol@57feb0f', 'burningship', 'Navire ardent — premier essai', fractolShip('iter'),
    [SHIP, 600, 600, 0], 'fractol-57feb0f-burningship', fractolNav('fractol-57feb0f')),
  preset('fractol@f428fce', 'mandelbrot', 'Mandelbrot — palette précalculée', { index: 'logCosInt' },
    [MANDEL, 900, 600, 20], 'fractol', fractolNav('fractol-f428fce')),
  preset('fractol@f428fce', 'julia', 'Julia — constante décalée, palette précalculée', fractolJulia('logCosInt', OFFSET_JULIA),
    [JULIA, 900, 900, 20], 'fractol', fractolNav('fractol-f428fce')),
  preset('fractol@f428fce', 'burningship', 'Navire ardent — lissage au cosinus', fractolShip('logCosInt'),
    [SHIP, 900, 900, 0], 'fractol', fractolNav('fractol-f428fce')),
  preset('fractol@8a4a43e', 'mandelbrot', 'Mandelbrot — pas de cinq itérations', { index: 'logCosInt' },
    [MANDEL, 900, 600, 20], 'fractol', fractolNav('fractol-8a4a43e')),
  preset('fractol@8a4a43e', 'julia', 'Julia — pas de cinq itérations', fractolJulia('logCosInt', OFFSET_JULIA),
    [JULIA, 900, 900, 20], 'fractol', fractolNav('fractol-8a4a43e')),
  preset('fractol@8a4a43e', 'burningship', 'Navire ardent — pas de cinq itérations', fractolShip('logCosInt'),
    [SHIP, 900, 900, 0], 'fractol', fractolNav('fractol-8a4a43e')),
  preset('fractol@22e6199', 'mandelbrot', 'Mandelbrot — palette recalculée par Espace', { index: 'logCosInt' },
    [MANDEL, 700, 466, 20], 'fractol', fractolNav('fractol-22e6199')),
  preset('fractol@22e6199', 'julia', 'Julia — constante sans décalage', fractolJulia('logCosInt', CLI_JULIA),
    [JULIA, 700, 700, 20], 'fractol', fractolNav('fractol-22e6199')),
  preset('fractol@22e6199', 'burningship', 'Navire ardent — dix itérations', fractolShip('logCosInt'),
    [SHIP, 700, 700, 10], 'fractol', fractolNav('fractol-22e6199')),
  preset('fractol@8eb83e2', 'mandelbrot', 'Mandelbrot — 700 × 466', { index: 'logCosInt' },
    [MANDEL, 700, 466, 20], 'fractol', fractolNav('fractol-8eb83e2')),
  preset('fractol@8eb83e2', 'julia', 'Julia — palette recalculée par Espace', fractolJulia('logCosInt', CLI_JULIA),
    [JULIA, 700, 700, 20], 'fractol', fractolNav('fractol-8eb83e2')),
  preset('fractol@8eb83e2', 'burningship', 'Navire ardent — palette recalculée par Espace', fractolShip('logCosInt'),
    [SHIP, 700, 700, 10], 'fractol', fractolNav('fractol-8eb83e2')),
  preset('fractol@4c565de', 'mandelbrot', 'Mandelbrot — puissance réglable (fractol)', { index: 'logCosInt' },
    [MANDEL, 900, 600, 20], 'fractol', fractolNav('fractol')),
  preset('fractol@4c565de', 'julia', 'Julia — puissance réglable (fractol)', fractolJulia('logCosInt', CLI_JULIA),
    [JULIA, 700, 700, 20], 'fractol', fractolNav('fractol')),
  preset('fractol@4c565de', 'burningship', 'Navire ardent — sans valeur absolue (fractol)', fractolShip('logCosInt', false),
    [SHIP, 700, 700, 10], 'fractol', fractolNav('fractol')),

  preset('fractol-V2@ef3c1c5', 'mandelbrot', 'Mandelbrot — carrés successifs (V2)',
    { op: 'squarings', bailout: 'sq4', index: 'logCos' }, [MANDEL, 900, 600, 20], 'fractol', fractolNav('fractol')),
  preset('fractol-V2@547400d', 'mandelbrot', 'Mandelbrot — première table logarithmique (V2)',
    { ...EARLY_V2_LOGT, op: 'squarings' }, EARLY_V2_SIZE, 'v2-547400d', EARLY_V2_NAV),
  preset('fractol-V2@29e33a5', 'mandelbrot', 'Mandelbrot — produit de puissances (V2)', EARLY_V2_LOGT,
    EARLY_V2_SIZE, 'v2-29e33a5', { ...EARLY_V2_NAV, keys: 'v2-29e33a5' }),
  preset('fractol-V2@de579c8', 'julia', 'Julia — carré sans puissance réglable (V2)',
    { ...FROZEN_V2_LOGT, julia: true, op: 'square' }, [JULIA, 1500, 1500, 20], 'v2-29e33a5',
    { ...EARLY_V2_NAV, keys: 'v2-29e33a5' }),
  preset('fractol-V2@cbe574f', 'mandelbrot', 'Mandelbrot — seuil réglable (V2)', { ...FROZEN_V2_LOGT, bailout: 'modf' },
    EARLY_V2_SIZE, 'v2-29e33a5', V2_MODF_NAV),
  preset('fractol-V2@cbe574f', 'burningship', 'Navire ardent — seuil modf à 40 (V2)',
    { ...FROZEN_V2_LOGT, bailout: 'modf', burn: true, modf: 40 }, EARLY_V2_SIZE, 'v2-29e33a5', V2_MODF_NAV),
  preset('fractol-V2@cbe574f', 'julia', 'Julia — puissance et valeur absolue réglables (V2)',
    { ...FROZEN_V2_LOGT, julia: true }, [JULIA, 1500, 1500, 20], 'v2-29e33a5', V2_MODF_NAV),
  preset('fractol-V2@d016cb1', 'mandelbrot', 'Mandelbrot — retour au seuil fixe (V2)', FROZEN_V2_LOGT,
    EARLY_V2_SIZE, 'v2-29e33a5', { ...V2_MODF_NAV, keys: 'v2-d016cb1' }),
  preset('fractol-V2@d016cb1', 'julia', 'Julia — fenêtre de 1 350 pixels (V2)',
    { ...FROZEN_V2_LOGT, julia: true }, [JULIA, 1350, 1350, 20], 'v2-29e33a5',
    { ...V2_MODF_NAV, keys: 'v2-d016cb1' }),
  preset('fractol-V2@1b67bfc', 'newton', 'Newton — termes linéaires séparés (V2)', V2_NEWTON_LINEAR,
    V2_NEWTON_SIZE, 'v2-1b67bfc', { ...V2_NAV, keys: 'v2-1b67bfc' }),
  preset('fractol-V2@1b67bfc', 'mandelbrot-plus', 'Mandelbrot — somme des carrés (variante inutilisée)',
    { ...LATE_V2_LOGT, op: 'plus', c1: -2.88, c2: -2.88, power: 5, burn: true, precision: 1e-26 },
    V2_NEWTON_SIZE, 'v2-1b67bfc', { ...V2_NAV, keys: 'v2-1b67bfc' }),
  preset('fractol-V2@1b67bfc', 'rht', 'Newton — polynôme du fichier rht', { ...V2_NEWTON_LINEAR, newton: 'rht' },
    V2_NEWTON_SIZE, 'v2-1b67bfc', { ...V2_NAV, keys: 'v2-1b67bfc' }),
  preset('fractol-V2@1b67bfc', 'julia', 'Julia — fenêtre de 2 850 pixels (V2)',
    { ...LATE_V2_LOGT, julia: true, burn: true, precision: 1e-26 }, [V2_JULIA, 2850, 2850, 20], 'v2-1b67bfc',
    { ...V2_NAV, keys: 'v2-1b67bfc' }),
  preset('fractol-V2@c36cd2b', 'mandelbrot', 'Mandelbrot — carré, seuil 3 (V2)',
    { ...SIMPLE_MANDEL, c1: -2.88, c2: -2.88, cosColorint: 7 }, [V2_WIDE, 600, 450, 20], 'v2',
    { ...V2_NAV, keys: 'v2-c36cd2b' }),
  preset('fractol-V2@c36cd2b', 'newton', 'Newton — termes linéaires, variante non affichée à 600 pixels',
    { ...V2_NEWTON, newton: 'linear' }, [V2_WIDE, 600, 450, 20], 'v2',
    { ...V2_NAV, keys: 'v2-c36cd2b' }),
  preset('fractol-V2@c36cd2b', 'julia', 'Julia — fenêtre de 600 pixels (V2)',
    { ...LATE_V2_LOGT, julia: true }, [V2_JULIA, 600, 600, 20], 'v2',
    { ...V2_NAV, keys: 'v2-c36cd2b' }),
  preset('fractol-V2@baa4736', 'newton', 'Newton — puissance plus une constante (V2)', V2_NEWTON,
    [V2_WIDE, 800, 600, 20], 'v2', V2_NAV),
  preset('fractol-V2@baa4736', 'mandelbrot', 'Mandelbrot — puissance réglable, seuil 3 (variante inutilisée)',
    { bailout: 'sq3', c1: -2.88, c2: -2.88, cosColorint: 7 }, [V2_WIDE, 800, 600, 20], 'v2', V2_NAV),
  preset('fractol-V2@e69ee8c', 'julia', 'Julia — version finale de fractol-V2', { ...LATE_V2_LOGT, julia: true },
    [V2_JULIA, 800, 800, 20], 'v2', V2_NAV),

  preset('simple_fractol@86d4a73', 'mandelbrot', 'Mandelbrot — simple_fractol', SIMPLE_MANDEL,
    SIMPLE_MANDEL_SIZE, 'simple', SIMPLE_NAV),
  preset('simple_fractol@86d4a73', 'julia', 'Julia — simple_fractol', { julia: true, bailout: 'sq3', ...CLI_JULIA },
    [SIMPLE_JULIA, 1200, 1200, 40], 'simple-julia', SIMPLE_NAV),
  preset('simple_fractol@86d4a73', 'burningship', 'Navire ardent — simple_fractol', { ...SIMPLE_MANDEL, burn: true },
    SIMPLE_MANDEL_SIZE, 'simple', SIMPLE_NAV),
  preset('simple_fractol@3705ef2', 'burningship', 'Navire ardent — valeur absolue désactivée par erreur', SIMPLE_MANDEL,
    SIMPLE_MANDEL_SIZE, 'simple', SIMPLE_NAV),
  preset('fractolhome@6fdcab5', 'mandelbrot', 'Mandelbrot — fractolhome',
    { ...LATE_V2_LOGT, op: 'square', power: 5, burn: true, c1: -2.88, c2: -2.88, precision: 1e-26 },
    [V2_SQUARE, 500, 375, 20], 'home', { ...V2_NAV, keys: 'home' }),
  preset('fractolhome@6fdcab5', 'newton', 'Newton — termes linéaires, variante non affichée (fractolhome)',
    V2_NEWTON_LINEAR, [V2_SQUARE, 500, 375, 20], 'home', { ...V2_NAV, keys: 'home' }),
  preset('fractolhome@6fdcab5', 'julia', 'Julia — fractolhome', { ...LATE_V2_LOGT, julia: true, burn: true, precision: 1e-26 },
    [V2_JULIA, 2850, 2850, 20], 'home', { ...V2_NAV, keys: 'home' }),
  preset('fractol-V2@e69ee8c', 'koch', 'Courbe de Koch — flocon inversé', { kind: 'koch', kochDepth: 5 },
    [KOCH, 1100, 1100, 1], 'fractol-first', { wheel: 'smooth', pan: 'view', auto: 'depth', keys: 'app' }),
];
