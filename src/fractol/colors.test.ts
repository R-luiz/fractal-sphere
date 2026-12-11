import { describe, expect, it } from 'vitest';
import {
  buildPalette,
  buildPaletteInts,
  COLOR_PROGRAMS,
  describePalette,
  keypadColors,
  rebootColors,
  spaceColors,
} from './colors';
import type { ColorAlgo, ColorSegment, ColorVariant, FractolColors } from './colorTypes';
import { ORIGINAL_FORMULA } from './types';

const seg = (seed: number, scale: number, length: number): ColorSegment => ({ seed, scale, length });

/** FNV-1a 32 over the little-endian bytes of the ints: the hash the C harness output was reduced to. */
function fnv1a(ints: Int32Array): number {
  let h = 0x811c9dc5;
  for (const v of ints) {
    for (let s = 0; s < 32; s += 8) h = Math.imul(h ^ ((v >>> s) & 0xff), 0x01000193) >>> 0;
  }
  return h;
}

const colorsOf = (
  algo: ColorAlgo,
  variant: ColorVariant,
  colorint: number,
  segments: readonly ColorSegment[],
  builtIter: number,
): FractolColors => ({ algo, variant, colorint, segments, builtIter }) as FractolColors;

/**
 * Palettes printed by the C colors.c of each commit, compiled with gcc -O2 and driven like the
 * program: the arena versions on a zeroed 1 GB arena with the real arena_alloc, the malloc versions
 * (94930a7, 6afe367) with calloc. Label: harness and its arguments (colorint, max_iter or P, then
 * 57feb0f's n, then the number of entries read, then the list segments seed scale length). Entries
 * past P read beyond the palette array (builtIter = P, maxIter = entries - 1).
 * Columns: label, algo, variant, colorint, segments, builtIter, maxIter, FNV-1a of the ints.
 */
const GOLDEN: readonly (readonly [
  string,
  ColorAlgo,
  ColorVariant,
  number,
  readonly ColorSegment[],
  number,
  number,
  number,
])[] = [
  ['trig 50 51', 'trig', 'c5c5c85', 1, [], 0, 50, 0xd271475a],
  ['trig 77 78', 'trig', 'c5c5c85', 1, [], 0, 77, 0x3fa648ac],
  ['trig 200 201', 'trig', 'c5c5c85', 1, [], 0, 200, 0x9069827a],
  ['trig 51 52', 'trig', 'c5c5c85', 1, [], 0, 51, 0x272cf1c6],
  ['trig 1 2', 'trig', 'c5c5c85', 1, [], 0, 1, 0x00752776],
  ['seven 1 50 51', 'seven', '14a76fd', 1, [], 0, 50, 0xe270b328],
  ['seven 1 95 96', 'seven', '14a76fd', 1, [], 0, 95, 0xd1416568],
  ['seven 1 13 14', 'seven', '14a76fd', 1, [], 0, 13, 0x03809d20],
  ['seven 1 7 8', 'seven', '14a76fd', 1, [], 0, 7, 0x715e3640],
  ['seven 1 200 201', 'seven', '14a76fd', 1, [], 0, 200, 0xbade4ab1],
  ['seven 1 6 7', 'seven', '14a76fd', 1, [], 0, 6, 0x5bff4bf0],
  ['c22_94930a7 1 50 51', 'chaos22', '94930a7', 1, [], 0, 50, 0x9040957b],
  ['c22_94930a7 2 130 131', 'chaos22', '94930a7', 2, [], 0, 130, 0x442e7d6f],
  ['c22_94930a7 5 300 301', 'chaos22', '94930a7', 5, [], 0, 300, 0x922cf8e2],
  ['c22_94930a7 3 22 23', 'chaos22', '94930a7', 3, [], 0, 22, 0x6473b24d],
  ['c22_94930a7 1 21 22', 'chaos22', '94930a7', 1, [], 0, 21, 0xe92f8c7c],
  ['c22_94930a7 9 101 102', 'chaos22', '94930a7', 9, [], 0, 101, 0x9b735c40],
  ['c22_6afe367 1 50 51', 'chaos22', '6afe367', 1, [], 0, 50, 0x8327ae1b],
  ['c22_6afe367 2 130 131', 'chaos22', '6afe367', 2, [], 0, 130, 0x8b134c93],
  ['c22_6afe367 5 300 301', 'chaos22', '6afe367', 5, [], 0, 300, 0xebe9ae8b],
  ['c22_6afe367 3 22 23', 'chaos22', '6afe367', 3, [], 0, 22, 0x3e7137e4],
  ['c22_6afe367 1 21 22', 'chaos22', '6afe367', 1, [], 0, 21, 0xe92f8c7c],
  ['c22_6afe367 9 101 102', 'chaos22', '6afe367', 9, [], 0, 101, 0x2605a740],
  ['c22_e39aa82 1 50 51', 'chaos22', '6afe367', 1, [], 0, 50, 0x8327ae1b],
  ['c22_e39aa82 2 130 131', 'chaos22', '6afe367', 2, [], 0, 130, 0x8b134c93],
  ['c22_e39aa82 5 300 301', 'chaos22', '6afe367', 5, [], 0, 300, 0xebe9ae8b],
  ['c22_e39aa82 3 22 23', 'chaos22', '6afe367', 3, [], 0, 22, 0x3e7137e4],
  ['c22_e39aa82 1 21 22', 'chaos22', '6afe367', 1, [], 0, 21, 0xe92f8c7c],
  ['c22_e39aa82 9 101 102', 'chaos22', '6afe367', 9, [], 0, 101, 0x2605a740],
  ['c22_8b40def 1 50 51', 'chaos22', '8b40def', 1, [], 0, 50, 0xe49978f2],
  ['c22_8b40def 2 130 131', 'chaos22', '8b40def', 2, [], 0, 130, 0x3ae70d82],
  ['c22_8b40def 5 300 301', 'chaos22', '8b40def', 5, [], 0, 300, 0xad02fb40],
  ['c22_8b40def 3 22 23', 'chaos22', '8b40def', 3, [], 0, 22, 0x8e9d76f5],
  ['c22_8b40def 1 21 22', 'chaos22', '8b40def', 1, [], 0, 21, 0x87bdc1a5],
  ['c22_8b40def 9 101 102', 'chaos22', '8b40def', 9, [], 0, 101, 0xa3d30dd6],
  ['b57 1 20 200 21', 'chaosBands', '57feb0f-mandelbrot', 1, [], 0, 20, 0x89ecce25],
  ['b57 5 47 1000 48', 'chaosBands', '57feb0f-mandelbrot', 5, [], 0, 47, 0xd937178f],
  ['b57 3 100 600 101', 'chaosBands', '57feb0f-mandelbrot', 3, [], 0, 100, 0xa02f580e],
  ['b57 30 200 6000 201', 'chaosBands', '57feb0f-mandelbrot', 30, [], 0, 200, 0x8192afd0],
  ['b57 9 95 300 96', 'chaosBands', '57feb0f-julia', 9, [], 0, 95, 0xb36044d2],
  ['b57 75 95 300 96', 'chaosBands', '57feb0f-julia', 75, [], 0, 95, 0x25e26bc5],
  ['b57 60 200 300 201', 'chaosBands', '57feb0f-julia', 60, [], 0, 200, 0x472aee23],
  ['b57 1 20 300 21', 'chaosBands', '57feb0f-julia', 1, [], 0, 20, 0xf8198ebb],
  ['b57 3 10 10 11', 'chaosBands', '57feb0f-burningship', 3, [], 0, 10, 0xb6eeb615],
  ['b57 7 40 40 41', 'chaosBands', '57feb0f-burningship', 7, [], 0, 40, 0x9182a495],
  ['b57 2 30 30 31', 'chaosBands', '57feb0f-burningship', 2, [], 0, 30, 0xb31dc235],
  ['b57 10 41 41 42', 'chaosBands', '57feb0f-burningship', 10, [], 0, 41, 0x98293d3f],
  ['f428 1 20 21', 'chaosBands', 'f428fce', 1, [], 0, 20, 0x89ecce25],
  ['f428 3 20 21', 'chaosBands', 'f428fce', 3, [], 0, 20, 0xaf0506b3],
  ['f428 12 20 21', 'chaosBands', 'f428fce', 12, [], 0, 20, 0x4771c155],
  ['f428 1 20 100', 'chaosBands', 'f428fce', 1, [], 20, 99, 0x52e0dba5],
  ['f428 2 7 60', 'chaosBands', 'f428fce', 2, [], 7, 59, 0x26b01569],
  ['f428 5 13 80', 'chaosBands', 'f428fce', 5, [], 13, 79, 0x875d1b7f],
  ['f428 1 1 10', 'chaosBands', 'f428fce', 1, [], 1, 9, 0xea6207e5],
  ['f428 10 300 301', 'chaosBands', 'f428fce', 10, [], 0, 300, 0x91757546],
  ['f428 40 1000 1001', 'chaosBands', 'f428fce', 40, [], 0, 1000, 0xf2ed0f01],
  ['f428 9 20 21', 'chaosBands', 'f428fce', 9, [], 0, 20, 0x68f5a388],
  ['f428 10 20 21', 'chaosBands', 'f428fce', 10, [], 0, 20, 0xd7adbd75],
  ['f428 4 10 11', 'chaosBands', 'f428fce', 4, [], 0, 10, 0x2259af41],
  ['list_547400d 1 20 21 1 1 10000', 'chaosList', '547400d', 1, [seg(1, 1, 10000)], 0, 20, 0xbf5c16c3],
  [
    'list_547400d 3 20 100 1 1 10000 2 2 50 3 3 50',
    'chaosList',
    '547400d',
    3,
    [seg(1, 1, 10000), seg(2, 2, 50), seg(3, 3, 50)],
    20,
    99,
    0x1454f271,
  ],
  ['list_547400d 2 7 40 1 1 30 2 2 50', 'chaosList', '547400d', 2, [seg(1, 1, 30), seg(2, 2, 50)], 7, 39, 0x4bdf2755],
  [
    'list_547400d 2 200 201 1 1 30 2 2 50 3 3 50',
    'chaosList',
    '547400d',
    2,
    [seg(1, 1, 30), seg(2, 2, 50), seg(3, 3, 50)],
    0,
    200,
    0x0575358c,
  ],
  ['list_547400d 2 20 21 1 1 10000 2 2 50', 'chaosList', '547400d', 2, [seg(1, 1, 10000), seg(2, 2, 50)], 0, 20, 0x3adcc49b],
  ['list_29e33a5 1 20 21 1 1 10000', 'chaosList', '29e33a5', 1, [seg(1, 1, 10000)], 0, 20, 0xd5250164],
  ['list_29e33a5 5 20 21 1 1 10000', 'chaosList', '29e33a5', 5, [seg(1, 1, 10000)], 0, 20, 0x754f049d],
  ['list_29e33a5 0 20 21 1 1 10000', 'chaosList', '29e33a5', 0, [seg(1, 1, 10000)], 0, 20, 0x4771c155],
  ['list_29e33a5 12 20 60 1 1 10000', 'chaosList', '29e33a5', 12, [seg(1, 1, 10000)], 20, 59, 0x8261a685],
  ['list_29e33a5 2 20 21 1 1 10000 2 2 1', 'chaosList', '29e33a5', 2, [seg(1, 1, 10000), seg(2, 2, 1)], 0, 20, 0x373d694d],
  ['list_1b67bfc 7 20 21 7 7 10000000', 'chaosList', '1b67bfc', 7, [seg(7, 7, 10000000)], 0, 20, 0xa7280e74],
  ['list_1b67bfc 7 98 99 7 7 10000000', 'chaosList', '1b67bfc', 7, [seg(7, 7, 10000000)], 0, 98, 0x434f4f09],
  ['list_1b67bfc 11 20 21 7 7 10000000', 'chaosList', '1b67bfc', 11, [seg(7, 7, 10000000)], 0, 20, 0xba112aad],
  ['list_1b67bfc 14 32 33 7 7 10000000', 'chaosList', '1b67bfc', 14, [seg(7, 7, 10000000)], 0, 32, 0xe898e5ab],
  ['list_1b67bfc 32 98 99 7 7 10000000', 'chaosList', '1b67bfc', 32, [seg(7, 7, 10000000)], 0, 98, 0xd7e8af0f],
  ['list_1b67bfc 7 100000 100001 7 7 10000000', 'chaosList', '1b67bfc', 7, [seg(7, 7, 10000000)], 0, 100000, 0xfc03ef55],
  [
    'list_1b67bfc 8 20 21 7 7 10000000 8 8 1',
    'chaosList',
    '1b67bfc',
    8,
    [seg(7, 7, 10000000), seg(8, 8, 1)],
    0,
    20,
    0xc0827e4b,
  ],
  ['list_1b67bfc 7 80 81 7 7 1000', 'chaosList', '1b67bfc', 7, [seg(7, 7, 1000)], 0, 80, 0xcc372f80],
  ['list_1b67bfc 7 300 400 7 7 1000 8 8 1', 'chaosList', '1b67bfc', 7, [seg(7, 7, 1000), seg(8, 8, 1)], 300, 399, 0xbb15806d],
  ['list_1b67bfc 7 20 21 7 7 10000', 'chaosList', '1b67bfc', 7, [seg(7, 7, 10000)], 0, 20, 0xa26c5cb5],
  ['list_1b67bfc 8 20 21 7 7 10000 8 8 1', 'chaosList', '1b67bfc', 8, [seg(7, 7, 10000), seg(8, 8, 1)], 0, 20, 0x13926790],
  ['list_1b67bfc 1 20 21 8 7 70000', 'chaosList', '1b67bfc', 1, [seg(8, 7, 70000)], 0, 20, 0xa1a1dd5f],
  ['list_1b67bfc 7 1 10 7 7 10000', 'chaosList', '1b67bfc', 7, [seg(7, 7, 10000)], 1, 9, 0xea6207e5],
  ['list_1b67bfc 7 5 10 7 7 10000', 'chaosList', '1b67bfc', 7, [seg(7, 7, 10000)], 5, 9, 0xea6207e5],
  ['list_1b67bfc 7 2 10 7 7 10000', 'chaosList', '1b67bfc', 7, [seg(7, 7, 10000)], 2, 9, 0xea6207e5],
  [
    'list_1b67bfc 3 50 51 7 7 10 8 8 1 9 9 3 3 3 9',
    'chaosList',
    '1b67bfc',
    3,
    [seg(7, 7, 10), seg(8, 8, 1), seg(9, 9, 3), seg(3, 3, 9)],
    0,
    50,
    0x13e84656,
  ],
  ['list_1b67bfc 50 5000 5001 7 7 10000', 'chaosList', '1b67bfc', 50, [seg(7, 7, 10000)], 0, 5000, 0x0ada71f5],
];

describe('buildPaletteInts', () => {
  it.each(GOLDEN)('%s', (_label, algo, variant, colorint, segments, builtIter, maxIter, hash) => {
    const ints = buildPaletteInts(colorsOf(algo, variant, colorint, segments, builtIter), maxIter);
    expect(ints.length).toBe(maxIter + 1);
    expect(fnv1a(ints).toString(16)).toBe(hash.toString(16));
  });

  it('matches the C values at fractolhome startup', () => {
    expect(Array.from(buildPaletteInts(COLOR_PROGRAMS.home, 20))).toEqual([
      0, 4328310, 0, 1859448, 0, 3408459, 0, 8217926, 0, 5799184, 0, 289828, 0, 4537709, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });

  it('reads the colour blocks after an odd-sized stale palette array (fractol f428fce, P = 7)', () => {
    const ints = buildPaletteInts(colorsOf('chaosBands', 'f428fce', 2, [], 7), 59);
    expect(Array.from(ints.subarray(0, 32))).toEqual([
      0, 11537, 23074, 0, 3155714, 6376964, 0, 0, 0, 0, 0, 0, 0, 45, 17, 0, 0, 90, 34, 0, 0, 0, 0, 0, 48, 39, 2, 0, 97,
      78, 4, 0,
    ]);
    expect(ints.subarray(32).every((v) => v === 0)).toBe(true);
  });

  it('draws black past the colour set of 57feb0f (the C dereferences NULL there)', () => {
    // Burning ship, n = max_iter = 10: three colours; colorint 3 uses them all.
    expect(Array.from(buildPaletteInts(colorsOf('chaosBands', '57feb0f-burningship', 3, [], 0), 10))).toEqual([
      0, 19532, 39064, 0, 5000268, 10000536, 0, 4980736, 9961472, 0, 0,
    ]);
    // colorint 5 has bands 3 and 4 beyond the three colours.
    const ints = buildPaletteInts(colorsOf('chaosBands', '57feb0f-burningship', 5, [], 0), 10);
    expect(Array.from(ints.subarray(6))).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('buildPalette', () => {
  it('displays opaque RGB from the low bytes of the signed C palette', () => {
    // fractol c5c5c85 (max_iter = 6); entries 3 and 4 have negative packed ints.
    expect(buildPalette(COLOR_PROGRAMS['fractol-first'], 6)).toEqual(new Uint8Array([
      50, 10, 20, 255, 72, 10, 62, 255, 14, 10, 105, 255, 180, 10, 147, 255,
      195, 10, 190, 255, 110, 10, 232, 255, 20, 0, 3, 255,
    ]));
  });
});

/**
 * BMPs the user saved with fractol-V2 1b67bfc (2850 x 2850, max_iter and colorint from the file name):
 * every colour they contain is in the palette of the list reboot() left, getlist(old + 1, img,
 * old * 10000) with scale old. The 13 files of the commit all pass with old = 14 or 27; three are kept.
 */
const SAVED_BMPS: readonly (readonly [string, number, number, number, readonly number[]])[] = [
  [
    'img_20-5-7--3.080000--3.080000-1-0.bmp',
    14,
    7,
    20,
    [0x000000, 0x0b0714, 0x214c13, 0x334a31, 0x336f1b, 0x354e1c, 0x656823],
  ],
  [
    'img_20-5-8--3.080000--3.080000-1-0.bmp',
    27,
    8,
    20,
    [0x000000, 0x027166, 0x0e1062, 0x264955, 0x305c2c, 0x411c79, 0x495141, 0x4a634b, 0x535e6c],
  ],
  [
    'img_32-5-14--3.080000--3.080000-1-0.bmp',
    27,
    14,
    32,
    [
      0x000000, 0x027166, 0x0e1062, 0x264955, 0x305c2c, 0x3c2177, 0x411c79, 0x495141, 0x4a634b, 0x521b76, 0x535e6c,
      0x62332b, 0x6b0816, 0x775c4f, 0x7c0645,
    ],
  ],
];

describe('saved images', () => {
  it.each(SAVED_BMPS)('%s uses only palette colours', (_file, old, colorint, maxIter, seen) => {
    const rgba = buildPalette(
      colorsOf('chaosList', '1b67bfc', colorint, [seg(old + 1, old, old * 10000)], 0),
      maxIter,
    );
    const palette = new Set<number>();
    for (let i = 0; i < rgba.length; i += 4) {
      palette.add((rgba[i]! << 16) | (rgba[i + 1]! << 8) | rgba[i + 2]!);
    }
    expect(seen.filter((c) => !palette.has(c))).toEqual([]);
  });
});

describe('describePalette', () => {
  it('prints entries 1 to 9 like the v key, reading past a short palette array', () => {
    // C palette for P = 5: [0, 397581, 2756400, 6425648, 4408332, then the bytes after the array].
    expect(describePalette(colorsOf('chaosList', '29e33a5', 1, [seg(1, 1, 10000)], 0), 5)).toBe(
      '1 r : 6, g : 17, b : 13\n2 r : 42, g : 15, b : 48\n3 r : 98, g : 12, b : 48\n4 r : 67, g : 68, b : 12\n' +
        '5 r : 0, g : 0, b : 0\n6 r : 0, g : 0, b : 0\n7 r : 0, g : 0, b : 0\n8 r : 0, g : 0, b : 0\n' +
        '9 r : 0, g : 0, b : 0\n\n',
    );
  });
});

const MANDELBROT = ORIGINAL_FORMULA;
const JULIA = { ...ORIGINAL_FORMULA, julia: true };

describe('colour keys', () => {
  it('fractol-V2: Space appends getlist(colorint, img, 1), giving the C palette', () => {
    const next = spaceColors(COLOR_PROGRAMS.v2, 'v2', MANDELBROT, 20);
    expect(next.colorint).toBe(8);
    expect(next.segments).toEqual([seg(7, 7, 10000), seg(8, 8, 1)]);
    expect(fnv1a(buildPaletteInts(next, 20)).toString(16)).toBe('13926790');
  });

  it('Space stops at max_iter where the C bounds it, not in fractol 57feb0f', () => {
    const at = { ...COLOR_PROGRAMS.fractol, colorint: 20 } as FractolColors;
    expect(spaceColors(at, 'fractol', MANDELBROT, 20).colorint).toBe(20);
    const old = { ...COLOR_PROGRAMS['fractol-57feb0f'], colorint: 20 } as FractolColors;
    expect(spaceColors(old, 'fractol-57feb0f', MANDELBROT, 20).colorint).toBe(21);
    expect(spaceColors(old, 'app', MANDELBROT, 20).colorint).toBe(20);
  });

  it('Space in fractol HEAD replaces the colour set and rebuilds the palette for the current max_iter', () => {
    const next = spaceColors(COLOR_PROGRAMS.fractol, 'fractol', MANDELBROT, 25);
    expect(next.colorint).toBe(2);
    expect(next.builtIter).toBe(25);
  });

  it('reboot: getlist(colorint + 1, img, colorint * 10000) then colorint % 7, 0 kept at 1', () => {
    const next = rebootColors(COLOR_PROGRAMS.v2, 'v2');
    expect(next.segments).toEqual([seg(8, 7, 70000)]);
    expect(next.colorint).toBe(1);
    expect(fnv1a(buildPaletteInts(next, 20)).toString(16)).toBe('a1a1dd5f');
    expect(rebootColors({ ...COLOR_PROGRAMS.v2, colorint: 9 } as FractolColors, 'v2').colorint).toBe(2);
    // 547400d has no modulo.
    const plain = rebootColors({ ...COLOR_PROGRAMS['v2-547400d'], colorint: 9 } as FractolColors, 'v2-547400d');
    expect(plain.colorint).toBe(9);
    expect(plain.segments).toEqual([seg(10, 9, 90000)]);
    expect(rebootColors(COLOR_PROGRAMS.fractol, 'fractol')).toBe(COLOR_PROGRAMS.fractol);
  });

  it('keypad minus lowers colorint from fractol-V2 cbe574f on, never below 1', () => {
    const eight = { ...COLOR_PROGRAMS.v2, colorint: 8 } as FractolColors;
    expect(keypadColors(eight, 'v2', MANDELBROT, -1, 20).colorint).toBe(7);
    expect(keypadColors(eight, 'v2-29e33a5', MANDELBROT, -1, 20)).toBe(eight);
    expect(keypadColors(eight, 'v2', MANDELBROT, 1, 20)).toBe(eight);
    const one = { ...COLOR_PROGRAMS.v2, colorint: 1 } as FractolColors;
    expect(keypadColors(one, 'v2', MANDELBROT, -1, 20)).toBe(one);
  });

  it('fractol HEAD keeps the palette array of max_iter 20 after keypad plus', () => {
    const next = keypadColors(COLOR_PROGRAMS.fractol, 'fractol', MANDELBROT, 1, 20);
    expect(next.builtIter).toBe(20);
    expect(keypadColors(next, 'fractol', MANDELBROT, 1, 25)).toBe(next);
    // The C palette array of P = 20 read up to m = 99.
    expect(fnv1a(buildPaletteInts(next, 99)).toString(16)).toBe('52e0dba5');
  });

  it('fractol 22e6199 .. 89fe87b: only the Mandelbrot palette goes stale', () => {
    expect(keypadColors(COLOR_PROGRAMS.fractol, 'fractol-22e6199', MANDELBROT, 1, 20).builtIter).toBe(20);
    expect(keypadColors(COLOR_PROGRAMS.fractol, 'fractol-22e6199', JULIA, 1, 20)).toBe(COLOR_PROGRAMS.fractol);
    expect(spaceColors(COLOR_PROGRAMS.fractol, 'fractol-22e6199', JULIA, 30).builtIter).toBe(0);
  });

  it('versions without a colour key return the same state', () => {
    expect(spaceColors(COLOR_PROGRAMS.simple, 'simple', MANDELBROT, 20)).toBe(COLOR_PROGRAMS.simple);
    expect(rebootColors(COLOR_PROGRAMS.simple, 'simple')).toBe(COLOR_PROGRAMS.simple);
    expect(spaceColors(COLOR_PROGRAMS['fractol-first'], 'app', MANDELBROT, 20)).toBe(COLOR_PROGRAMS['fractol-first']);
  });
});
