// Colours of the fractol programs (colors.c): the value m a calc function returns indexes a palette of
// 24-bit colours built from `colorint` and a chaotic colour set. See ./colors.ts.

/** One id per colouring algorithm found in the history of the fractol repositories. */
export type ColorAlgo =
  /** fractol c5c5c85, inline in mandelbrot(): r = m cos(m) 255 / max_iter + 50, g = 10, b = (m 255 / max_iter + 20) % 256; inside (20, 0, 3). */
  | 'trig'
  /** fractol 14a76fd colors(): seven fixed colours, max_iter / 7 bands; inside (15, 0, 2). */
  | 'seven'
  /** fractol 94930a7 .. 25ed2e8 colors(): logistic-map colour set of 50 entries, 22 bands. */
  | 'chaos22'
  /** fractol 57feb0f .. HEAD and fractol-V2 ef3c1c5 .. 759718d: logistic-map colour set, `colorint` bands. */
  | 'chaosBands'
  /** fractol-V2 547400d .. HEAD, simple_fractol, fractolhome: the colour set is a linked list. */
  | 'chaosList';

/**
 * Commit versions of each algorithm: what differs between them (constants, loop bounds, the size of
 * the colour set, memory behaviour) is documented on the code in ./colors.ts.
 */
export interface ColorVariants {
  trig: 'c5c5c85';
  seven: '14a76fd';
  /** 94930a7 (malloc, X[0] written); 6afe367 .. ab2bb17 (x[0] never written); 8b40def .. 25ed2e8 (inside drawn through the bands). */
  chaos22: '94930a7' | '6afe367' | '8b40def';
  /**
   * 57feb0f and 5b7685d: colour per pixel, getlist(colorint, img, n) with n = 200 colorint (Mandelbrot),
   * 300 (Julia), max_iter (burning ship). f428fce onwards: palette array, last 5 % of the orbit.
   */
  chaosBands: '57feb0f-mandelbrot' | '57feb0f-julia' | '57feb0f-burningship' | 'f428fce';
  /** 547400d: seed step 0.0001, x = round(u 255); 29e33a5: x = round(u 21 colorint); 1b67bfc: seed step 0.001. */
  chaosList: '547400d' | '29e33a5' | '1b67bfc';
}

export type ColorVariant = ColorVariants[ColorAlgo];

/** One getlist(b, img, n) call of the linked-list version; the list is the concatenation of its segments. */
export interface ColorSegment {
  /** b: the logistic map starts at 0.5 + b * step. */
  readonly seed: number;
  /** img.colorint when getlist ran: x = round(u * 21 * scale). Unused by 547400d (x = round(u * 255)). */
  readonly scale: number;
  /** n: the segment holds ceil(n / 4) colours (none when n <= 0). */
  readonly length: number;
}

interface ColorState {
  /** img.colorint. */
  colorint: number;
  /** chaosList only: img.colorset. The other algorithms derive their colour set from colorint (and max_iter). */
  segments: readonly ColorSegment[];
  /**
   * max_iter of the palette array the program holds in memory, 0 when it is rebuilt for every max_iter.
   * fractol 22e6199 .. HEAD (Mandelbrot only up to 89fe87b) and fractol-V2 ef3c1c5 .. 759718d build it
   * in main() and on Space only: after the keypad changed max_iter, m indexes a palette built for
   * builtIter and reads past its end.
   */
  builtIter: number;
}

export type FractolColors = {
  [A in ColorAlgo]: ColorState & { algo: A; variant: ColorVariants[A] };
}[ColorAlgo];

/** fractolhome at startup: colorint 7, getlist(7, img, 10000000). */
export const DEFAULT_FRACTOL_COLORS: Readonly<FractolColors> = {
  algo: 'chaosList',
  variant: '1b67bfc',
  colorint: 7,
  segments: [{ seed: 7, scale: 7, length: 10000000 }],
  builtIter: 0,
};

/** The colour state each program (or notable commit) starts with; see COLOR_PROGRAMS in ./colors.ts. */
export type ColorProgram =
  /** fractol c5c5c85 (and branch 7b1c7e4) */
  | 'fractol-first'
  /** fractol 14a76fd, d9c71d4 */
  | 'fractol-seven'
  /** fractol 94930a7 */
  | 'fractol-chaos22'
  /** fractol 6afe367 .. ab2bb17 */
  | 'fractol-chaos22-6afe367'
  /** fractol 8b40def .. 25ed2e8 */
  | 'fractol-chaos22-8b40def'
  /** fractol 57feb0f, 5b7685d: Mandelbrot */
  | 'fractol-57feb0f'
  /** fractol 57feb0f, 5b7685d: Julia */
  | 'fractol-57feb0f-julia'
  /** fractol 57feb0f, 5b7685d: burning ship */
  | 'fractol-57feb0f-burningship'
  /** fractol f428fce .. HEAD (4c565de) and fractol-V2 ef3c1c5 .. 759718d */
  | 'fractol'
  /** simple_fractol HEAD: Mandelbrot and burning ship, getlist(7, img, 1000) */
  | 'simple'
  /** simple_fractol HEAD: Julia, getlist(7, img, 10000000) */
  | 'simple-julia'
  /** fractol-V2 547400d */
  | 'v2-547400d'
  /** fractol-V2 29e33a5 .. d016cb1 */
  | 'v2-29e33a5'
  /** fractol-V2 1b67bfc */
  | 'v2-1b67bfc'
  /** fractol-V2 c36cd2b .. HEAD */
  | 'v2'
  /** fractolhome HEAD */
  | 'home';
