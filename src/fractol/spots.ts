import { ORIGINAL_FORMULA, type Formula } from './types';

/**
 * A place to visit in the Burning Ship. The original programs only ever opened on the whole set, so
 * these are not historical: the deep ones are nuclei of mini-ships, solved for z_p(c) = 0 with a
 * multiprecision Newton iteration on the folded map. Each `re`/`im` carries more significant digits
 * than `zoom` needs, so the mini-ship stays at the centre of the view.
 */
export interface Spot {
  readonly id: string;
  readonly label: string;
  readonly re: string;
  readonly im: string;
  /** log10 of the magnification relative to the app's starting view (3.5 wide). */
  readonly zoom: number;
  readonly iterations: number;
  readonly formula: Readonly<Formula>;
}

const SHIP_FORMULA: Readonly<Formula> = { ...ORIGINAL_FORMULA, burn: true };

function spot(id: string, label: string, re: string, im: string, zoom: number, iterations: number): Spot {
  return { id: `ship-${id}`, label, re, im, zoom, iterations, formula: SHIP_FORMULA };
}

export const SHIP_SPOTS: readonly Spot[] = [
  spot('overview', 'Vue d’ensemble', '-0.4', '-0.6', -0.05, 200),
  spot('main', 'La nef (période 3)', '-1.762', '-0.028', 1.4, 500),
  spot('armada', 'L’armada de l’antenne', '-1.62', '-0.012', 1.34, 400),
  spot('antenna-5', 'Mini-navire de l’antenne (période 5)', '-1.8607825', '-0.0012', 2.77, 600),
  spot('antenna-4', 'Mini-navire au bout de l’antenne (période 4)', '-1.94065', '-0.001', 2.85, 600),
  spot('mast-12', 'Mini-navire dans les mâts (période 12), × 10⁶',
    '-1.769967756464078152903602106593335232691', '-0.04494205567354635906831200310336172058146', 6, 2000),
  spot('deep-23', 'Mini-navire profond (période 23), × 10¹¹',
    '-1.767426552563499422116791457704482202409', '-0.04501115575754050461404685860917453430459', 11, 4000),
  spot('deep-41', 'Mini-navire profond (période 41), × 10¹⁹',
    '-1.767426873254706532154600712361983634926', '-0.04500641219289746841139726659795345564879', 19, 4100),
  spot('deep-71', 'Mini-navire profond (période 71), × 10³²',
    '-1.76742687301845248138136810872862684053895282948071009197065009317606578515710092710565807',
    '-0.0450064124271657912642982076765236413375118029534389301022678857192144665118032291312448036', 32, 7100),
  spot('deep-98', 'Mini-navire profond (période 98), × 10⁴³',
    '-1.76742687301845258230709963514827505940216703863580372792795297675122042927322705395668431',
    '-0.0450064124271651874599050489009413808273751943785902774843862550721666402657331602618317333', 43, 9800),
  spot('deep-122', 'Mini-navire profond (période 122), × 10⁵⁵',
    '-1.7674268730184525823064638708524736457680004008560339749543638480334694267077738771055653',
    '-0.045006412427165187460269601723018192274173278038621161018927908083415306702860447613786652', 55, 12200),
];
