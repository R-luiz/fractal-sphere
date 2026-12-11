// Palettes of the fractol programs, ported from their colors.c files commit by commit. A palette maps
// the value m a calc function returned (0..max_iter) to the 32-bit int the C wrote into the image;
// the screen, the BMP and the PNG show its low 24 bits.
//
// Bit-exactness rules followed everywhere below:
// - double expressions keep the C operand order (a * b * c / d is ((a * b) * c) / d);
// - int arithmetic is 32-bit: Math.imul for products, `| 0` truncates quotients toward zero, `%`
//   keeps the sign of the dividend like C;
// - create_trgb(0, r, g, b) = r << 16 | g << 8 | b on int32, so out-of-range components spill into the
//   neighbouring bytes exactly as in C;
// - memory the C reads but never wrote is 0. The arena versions get it zeroed by arena_alloc and by the
//   fresh 2 GB malloc behind the arena; for the malloc versions (fractol 94930a7, 6afe367) 0 is what
//   the first frame read, later frames read recycled heap bytes that change from run to run.

import type {
  ColorAlgo,
  ColorProgram,
  ColorSegment,
  ColorVariant,
  FractolColors,
} from './colorTypes';
import type { Formula, KeyProfile } from './types';

/** C round(): halfway cases away from zero. */
function cRound(x: number): number {
  return x < 0 ? -Math.round(-x) : Math.round(x);
}

// ---------------------------------------------------------------------------------------------------
// trig: fractol c5c5c85 mandelbrot(), inline.

function trigColor(m: number, maxIter: number): number {
  if (m === maxIter) return (20 << 16) | 3;
  const below = m < maxIter ? 1 : 0;
  const r = (m * Math.cos(m) * 255 / maxIter + 50 * below) | 0;
  const b = ((((Math.imul(m, 255) / maxIter) | 0) * below + 20 * below) % 256);
  return (r << 16) | ((10 * below) << 8) | b;
}

// ---------------------------------------------------------------------------------------------------
// seven: fractol 14a76fd colors(). m in the last max_iter % 7 values below max_iter matches no band and
// reads the uninitialised malloc block: 0 here.

const SEVEN = new Int32Array([
  255, 0, 0, 0, 0, 255, 0, 255, 0, 255, 255, 0, 255, 0, 255, 0, 255, 255, 255, 255, 255,
]);

function sevenColor(m: number, maxIter: number): number {
  if (m === maxIter) return (15 << 16) | 2;
  const w = (maxIter / 7) | 0;
  for (let i = 0; i < 7; i++) {
    if (m < w * (i + 1)) {
      const t = m - w * i;
      const r = (2 * Math.cos((m / 100) | 0) * SEVEN[3 * i]! * t / w) | 0;
      const g = (Math.imul(SEVEN[3 * i + 1]!, t) / w) | 0;
      const b = (Math.imul(SEVEN[3 * i + 2]!, t) / w) | 0;
      return (r << 16) | (g << 8) | b;
    }
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------------
// chaos22: fractol 94930a7 .. 25ed2e8, getlist(b) and colors(m, max_iter, img), rebuilt every frame.

/** The 22 colours colors() reads of getlist(b) (it builds 50; X[0..88] feed the first 22). */
function chaos22Set(variant: '94930a7' | '6afe367' | '8b40def', b: number): Int32Array {
  const step = (3.985 - 3.98) / 200;
  const x = new Float64Array(200);
  x[0] = 0.5 + b * 0.0001;
  for (let n = 1; n < 200; n++) {
    const p = x[n - 1]!;
    x[n] = (3.98 + step * n) * p * (1 - p);
  }
  // u[i] = x[i + 95]. 94930a7 writes X[0] = round(u[0] 255); from 6afe367 the loop `while (j++ < 200)`
  // starts at x[1] and x[0] is never written.
  const xs = new Int32Array(89);
  for (let j = variant === '94930a7' ? 0 : 1; j < 89; j++) xs[j] = cRound(x[j + 95]! * 255);
  const set = new Int32Array(66);
  for (let k = 0; k < 22; k++) {
    const j = 4 * k;
    const d = xs[j + 4]!;
    set[3 * k] = Math.imul(xs[j]!, d) % 256;
    set[3 * k + 1] = Math.imul(xs[j + 1]!, d) % 256;
    set[3 * k + 2] = Math.imul(xs[j + 2]!, d) % 256;
  }
  return set;
}

/**
 * colors(m, max_iter, img) with c = 22 bands. Inside: (colorset[0] / 100) up to e39aa82..ab2bb17;
 * 8b40def dropped that case and the inside falls through the bands to the zeroed block.
 */
function chaos22Color(m: number, maxIter: number, set: Int32Array, insideFromSet: boolean): number {
  if (m === maxIter && insideFromSet) {
    return (((set[0]! / 100) | 0) << 16) | (((set[1]! / 100) | 0) << 8) | ((set[2]! / 100) | 0);
  }
  const w = (maxIter / 22) | 0;
  for (let i = 0; i < 22; i++) {
    if (m < w * (i + 1)) {
      const t = m - w * i;
      const r = (2 * Math.cos((Math.imul(m, 2) / 100) | 0) * set[3 * i]! * t / w) | 0;
      const g = (Math.imul(set[3 * i + 1]!, t) / w) | 0;
      const b = (Math.imul(set[3 * i + 2]!, t) / w) | 0;
      return (r << 16) | (g << 8) | b;
    }
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------------
// chaosBands: fractol 57feb0f .. HEAD. getlist(b, img, n) runs the logistic map over n steps
// (rs[i] = 3.98 + 0.005 / n * i, x[0] = 0.5 + b * 0.0001) and keeps u[i] = x[i + K], K = (int)(0.95 n).

/** x[K..n-1] of getlist_helper(b, n). */
function orbitTail(b: number, n: number, k: number): Float64Array {
  const tail = new Float64Array(n - k);
  const step = (3.985 - 3.98) / n;
  let x = 0.5 + b * 0.0001;
  if (k === 0) tail[0] = x;
  for (let i = 1; i < n; i++) {
    x = (3.98 + step * i) * x * (1 - x);
    if (i >= k) tail[i - k] = x;
  }
  return tail;
}

/** A colour set: `count` colours r, g, b of which the first `nodes.length / 3` are computed. */
interface ColorSet {
  readonly nodes: Int32Array;
  readonly count: number;
}

/**
 * 57feb0f, 5b7685d. rs, x and u are consecutive arena blocks of n doubles, so the helper's
 * u[i] = x[i + K] for i + K >= n reads u[i + K - n], already written: u[j] = x[K + j % (n - K)] for
 * j < K. u[K..n-1] stays 0. getlist then takes x[j] = round(u[j] 255) for j = 1..n-1 (x[0] = 0) and
 * the ceil(n / 4) colours (x[j] x[j+4] % 256, x[j+1] x[j+4] % 256, x[j+2] x[j+4] % 256), indices mod n.
 * Only the first `need` colours are computed.
 */
function bands57Set(b: number, n: number, need: number): ColorSet {
  if (n <= 0) return { nodes: new Int32Array(0), count: 0 };
  const count = Math.ceil(n / 4);
  const k = Math.trunc(0.95 * n);
  const tail = orbitTail(b, n, k);
  const span = n - k;
  const take = Math.min(Math.max(need, 0), count);
  const nodes = new Int32Array(3 * take);
  for (let q = 0; q < take; q++) {
    const j = 4 * q;
    const d = bands57X((j + 4) % n, k, span, tail);
    nodes[3 * q] = Math.imul(bands57X(j, k, span, tail), d) % 256;
    nodes[3 * q + 1] = Math.imul(bands57X((j + 1) % n, k, span, tail), d) % 256;
    nodes[3 * q + 2] = Math.imul(bands57X((j + 2) % n, k, span, tail), d) % 256;
  }
  return { nodes, count };
}

function bands57X(j: number, k: number, span: number, tail: Float64Array): number {
  return j === 0 || j >= k ? 0 : cRound(tail[j % span]! * 255);
}

/**
 * f428fce onwards (also fractol-V2 ef3c1c5): getlist keeps the last 5 % of the orbit, n' = n - K:
 * x[j] = round(u[j % n'] 255) for j = 1..n' (x[0] = 0), ceil(n' / 4) colours with indices mod n'.
 * The callers pass n = 200 colorint.
 */
function bandsF428Set(b: number, n: number, need: number): ColorSet {
  if (n <= 0) return { nodes: new Int32Array(0), count: 0 };
  const k = Math.trunc(0.95 * n);
  const span = n - k;
  const count = Math.ceil(span / 4);
  const tail = orbitTail(b, n, k);
  const take = Math.min(Math.max(need, 0), count);
  const nodes = new Int32Array(3 * take);
  for (let q = 0; q < take; q++) {
    const j = 4 * q;
    const d = f428X((j + 4) % span, tail);
    nodes[3 * q] = Math.imul(f428X(j, tail), d) % 256;
    nodes[3 * q + 1] = Math.imul(f428X((j + 1) % span, tail), d) % 256;
    nodes[3 * q + 2] = Math.imul(f428X((j + 2) % span, tail), d) % 256;
  }
  return { nodes, count };
}

function f428X(j: number, tail: Float64Array): number {
  return j === 0 ? 0 : cRound(tail[j]! * 255);
}

// ---------------------------------------------------------------------------------------------------
// chaosList: fractol-V2 547400d .. HEAD, simple_fractol, fractolhome. getlist(b, img, n) runs
// getlist_helper(b, 4 n): rs[0] = 0.5 + b * step, rs[i] = (3.98 + 0.003 / (4 n) * i) rs[i-1] (1 - rs[i-1]);
// x[j] = round(rs[j] * mult) for j = 1..n-1 (x[0] = 0) and ceil(n / 4) nodes as in chaosBands, indices
// mod n. A segment is generated lazily, as far as a palette reads it, and cached.

const NO_NODES = new Int32Array();

class ListSegment {
  readonly count: number;
  rgb = NO_NODES;
  private done = 0;
  private readonly n: number;
  private readonly rate: number;
  private readonly mult255: boolean;
  private readonly scale: number;
  private readonly head = new Int32Array(4);
  private rs: number;
  private carried = 0;

  constructor(variant: '547400d' | '29e33a5' | '1b67bfc', segment: ColorSegment) {
    this.n = segment.length;
    this.count = Math.ceil(segment.length / 4);
    this.rate = (3.983 - 3.98) / Math.imul(segment.length, 4);
    this.rs = 0.5 + segment.seed * (variant === '1b67bfc' ? 0.001 : 0.0001);
    this.mult255 = variant === '547400d';
    this.scale = segment.scale;
  }

  /** Computes the first `upTo` nodes (at most count). */
  ensure(upTo: number): void {
    const end = Math.min(upTo, this.count);
    if (end <= this.done) return;
    if (3 * end > this.rgb.length) {
      const grown = new Int32Array(3 * Math.min(this.count, Math.max(end, 2 * (this.rgb.length / 3))));
      if (this.done > 0) grown.set(this.rgb.subarray(0, 3 * this.done));
      this.rgb = grown;
    }
    const { n, rate, mult255, scale, head, rgb } = this;
    let rs = this.rs;
    let a = this.carried, b = 0, c = 0;
    let pos = 3 * this.done;
    // At j = 4q + 4 we can emit node q. x[4q + 3] only advances the orbit unless
    // it is the first such sample: at the end of the list a node can wrap to x[3].
    for (let j = 4 * this.done + 1; j <= 4 * end; j++) {
      const slot = j & 3;
      let x: number;
      if (j < n) {
        rs = (3.98 + rate * j) * rs * (1 - rs);
        if (slot === 3 && j > 3) continue;
        x = cRound(mult255 ? rs * 255 : rs * 21 * scale);
        if (j < 4) head[j] = x;
      } else {
        if (slot === 3) continue;
        x = head[j % n]!;
      }
      if (slot === 0) {
        rgb[pos++] = Math.imul(a, x) % 256;
        rgb[pos++] = Math.imul(b, x) % 256;
        rgb[pos++] = Math.imul(c, x) % 256;
        a = x;
      } else if (slot === 1) {
        b = x;
      } else if (slot === 2) {
        c = x;
      }
    }
    this.rs = rs;
    this.carried = a;
    this.done = end;
  }
}

const SEGMENT_CACHE_SIZE = 64;
const segmentCache = new Map<string, ListSegment>();

function listSegment(variant: '547400d' | '29e33a5' | '1b67bfc', segment: ColorSegment): ListSegment {
  // 547400d ignores the scale: x = round(u * 255).
  const scale = variant === '547400d' ? 0 : segment.scale;
  const key = `${variant}:${segment.seed}:${scale}:${segment.length}`;
  let cached = segmentCache.get(key);
  if (cached) {
    segmentCache.delete(key);
  } else {
    cached = new ListSegment(variant, segment);
    if (segmentCache.size >= SEGMENT_CACHE_SIZE) {
      segmentCache.delete(segmentCache.keys().next().value!);
    }
  }
  segmentCache.set(key, cached);
  return cached;
}

/** The first min(need, list length) nodes of the list made of `segments`, and the list length. */
function listNodes(
  variant: '547400d' | '29e33a5' | '1b67bfc',
  segments: readonly ColorSegment[],
  need: number,
): ColorSet {
  let count = 0;
  for (const s of segments) if (s.length > 0) count += Math.ceil(s.length / 4);
  const take = Math.min(Math.max(need, 0), count);
  const first = segments[0];
  if (first && first.length > 0 && Math.ceil(first.length / 4) >= take) {
    const seg = listSegment(variant, first);
    seg.ensure(take);
    return { nodes: seg.rgb.subarray(0, 3 * take), count };
  }
  const nodes = new Int32Array(3 * take);
  let filled = 0;
  for (const s of segments) {
    if (filled === take) break;
    if (s.length <= 0) continue;
    const seg = listSegment(variant, s);
    const part = Math.min(seg.count, take - filled);
    seg.ensure(part);
    nodes.set(seg.rgb.subarray(0, 3 * part), 3 * filled);
    filled += part;
  }
  return { nodes, count };
}

// ---------------------------------------------------------------------------------------------------
// Bands shared by chaosBands and chaosList: colors_helper(m, max_iter, img) with c bands of width
// w = max_iter / c. Band k = m / w (the first i < c with m < w (i + 1)) takes colour set[k] for
// chaosBands and node m + k for chaosList, whose colors() hands colors_helper the m-th node and walks
// on; a walk that leaves the list leaves the block at 0.

function fillBands(
  out: Int32Array,
  end: number,
  nodes: Int32Array,
  c: number,
  w: number,
  walk: boolean,
): void {
  const stride = walk ? 3 : 0;
  for (let k = 0, start = 0; k < c && start < end; k++, start += w) {
    const first = 3 * (walk ? start + k : k);
    // Leaving the list, or (57feb0f) reaching a NULL colorset entry, gives black.
    if (first >= nodes.length) break;
    const limit = Math.min(end - start, w, walk ? (nodes.length - first) / 3 : w);
    // The first entry in each band has zero remainder and is already black.
    for (let f = 1, i = first + stride; f < limit; f++, i += stride) {
      const r = (Math.imul(nodes[i]!, f) / w) | 0;
      const g = (Math.imul(nodes[i + 1]!, f) / w) | 0;
      const b = (Math.imul(nodes[i + 2]!, f) / w) | 0;
      out[start + f] = (r << 16) | (g << 8) | b;
    }
  }
}

/** f428fce onwards: colors_helper decrements its copy of colorint when colorint > max_iter / 2 - 1. */
function bandCount(colorint: number, builtIter: number): number {
  return colorint > ((builtIter / 2) | 0) - 1 ? colorint - 1 : colorint;
}

/**
 * Palette array of f428fce onwards: colors(P, img) allocates P ints, then one 12-byte colour block per
 * entry it computes (`blocks` of them), each padded to 16 bytes by the 8-byte arena alignment. m >= P
 * reads past the array: 4 bytes of padding when P is odd, then block i's r, g, b, padding, then
 * untouched zeroed memory.
 */
function fillPaletteArray(
  out: Int32Array,
  built: number,
  blocks: number,
  nodes: Int32Array,
  c: number,
  w: number,
  walk: boolean,
): void {
  fillBands(out, Math.min(out.length, blocks), nodes, c, w, walk);
  const start = built + (built & 1);
  const end = Math.min(out.length - start, 4 * blocks);
  for (let t = 0; t < end; t++) {
    const field = t & 3;
    if (field === 3) continue;
    const m = t >> 2;
    const k = (m / w) | 0;
    const i = 3 * (walk ? m + k : k) + field;
    if (k < c && i < nodes.length) out[start + t] = (Math.imul(nodes[i]!, m % w) / w) | 0;
  }
}

// ---------------------------------------------------------------------------------------------------
// Chaos sets of the fractol repository are a function of colorint (and max_iter): cache the last ones.

const SET_CACHE_SIZE = 16;
const setCache = new Map<string, ColorSet>();

function cachedSet(key: string, make: () => ColorSet): ColorSet {
  let set = setCache.get(key);
  if (set) {
    setCache.delete(key);
  } else {
    set = make();
    if (setCache.size >= SET_CACHE_SIZE) setCache.delete(setCache.keys().next().value!);
  }
  setCache.set(key, set);
  return set;
}

// ---------------------------------------------------------------------------------------------------

/** Palette values 0..count-1 as the C held them in memory (full int, before the 24-bit display). */
function paletteInts(colors: FractolColors, maxIter: number, count: number): Int32Array {
  const out = new Int32Array(count);
  switch (colors.algo) {
    case 'trig':
      for (let m = 0; m < count; m++) out[m] = trigColor(m, maxIter);
      return out;
    case 'seven':
      for (let m = 0; m < count; m++) out[m] = sevenColor(m, maxIter);
      return out;
    case 'chaos22': {
      const variant = colors.variant;
      const b = colors.colorint;
      const set = cachedSet(`${variant}:${b}`, () => ({ nodes: chaos22Set(variant, b), count: 22 })).nodes;
      const insideFromSet = colors.variant !== '8b40def';
      for (let m = 0; m < count; m++) out[m] = chaos22Color(m, maxIter, set, insideFromSet);
      return out;
    }
    case 'chaosBands': {
      const colorint = colors.colorint;
      if (colors.variant === 'f428fce') {
        // getlist(colorint, img, colorint * 200), then colors(P, img).
        const built = colors.builtIter > 0 ? colors.builtIter : maxIter;
        const c = bandCount(colorint, built);
        const w = (built / c) | 0;
        if (w < 2) return out;
        const n = Math.imul(colorint, 200);
        const set = cachedSet(`f428fce:${colorint}`, () => bandsF428Set(colorint, n, colorint));
        fillPaletteArray(out, built, built, set.nodes, c, w, false);
        return out;
      }
      // 57feb0f: colors(m, max_iter, img) per pixel, no inside case, c = colorint.
      const w = (maxIter / colorint) | 0;
      if (w < 2) return out;
      const n =
        colors.variant === '57feb0f-mandelbrot'
          ? Math.imul(colorint, 200)
          : colors.variant === '57feb0f-julia'
            ? 300
            : maxIter;
      const set = cachedSet(`57feb0f:${colorint}:${n}`, () => bands57Set(colorint, n, colorint));
      fillBands(out, count, set.nodes, colorint, w, false);
      return out;
    }
    case 'chaosList': {
      const built = colors.builtIter > 0 ? colors.builtIter : maxIter;
      const c = bandCount(colors.colorint, built);
      const w = (built / c) | 0;
      if (w < 2) return out;
      // The helper reads node m + floor(m / w). No nonzero bands after c * w, even when
      // max_iter is not a multiple of c; the arena tail only reuses earlier blocks.
      const shown = Math.min(count, built, c * w);
      const set = listNodes(colors.variant, colors.segments, shown + (((shown - 1) / w) | 0));
      fillPaletteArray(out, built, Math.min(built, set.count), set.nodes, c, w, true);
      return out;
    }
  }
}

/**
 * Palette of maxIter + 1 entries, index m = value of the calc function: the full C int, top byte
 * included (FDF v1 and the `v` key print it). Entry maxIter is what the C drew for m = max_iter.
 */
export function buildPaletteInts(colors: FractolColors, maxIter: number): Int32Array {
  return paletteInts(colors, maxIter, maxIter + 1);
}

/** RGBA palette of maxIter + 1 entries: the low 24 bits of buildPaletteInts, alpha 255. */
export function buildPalette(colors: FractolColors, maxIter: number): Uint8Array {
  const ints = paletteInts(colors, maxIter, maxIter + 1);
  // Read each int before overwriting its four bytes, so both views use the same allocation.
  const rgba = new Uint8Array(ints.buffer);
  for (let m = 0; m < ints.length; m++) {
    const v = ints[m]!;
    rgba[4 * m] = (v >> 16) & 0xff;
    rgba[4 * m + 1] = (v >> 8) & 0xff;
    rgba[4 * m + 2] = v & 0xff;
    rgba[4 * m + 3] = 255;
  }
  return rgba;
}

/**
 * Output of the `v` key of fractol-V2 baa4736 .. HEAD: colorpalette[1..9] as
 * "%d r : %d, g : %d, b : %d\n" with p >> 16 unmasked, then "\n". Entries past max_iter - 1 are read
 * past the palette array (see fillPaletteArray).
 */
export function describePalette(colors: FractolColors, maxIter: number): string {
  const p = paletteInts(colors, maxIter, 10);
  let text = '';
  for (let k = 1; k <= 9; k++) {
    const v = p[k]!;
    text += `${k} r : ${v >> 16}, g : ${(v >> 8) & 0xff}, b : ${v & 0xff}\n`;
  }
  return `${text}\n`;
}

// ---------------------------------------------------------------------------------------------------
// Start states and keys.

const NO_SEGMENTS: readonly ColorSegment[] = [];

/** The colour state each program starts with (main(), main_mandelbrot(), ...). */
export const COLOR_PROGRAMS: Readonly<Record<ColorProgram, Readonly<FractolColors>>> = {
  'fractol-first': { algo: 'trig', variant: 'c5c5c85', colorint: 1, segments: NO_SEGMENTS, builtIter: 0 },
  'fractol-seven': { algo: 'seven', variant: '14a76fd', colorint: 1, segments: NO_SEGMENTS, builtIter: 0 },
  'fractol-chaos22': { algo: 'chaos22', variant: '94930a7', colorint: 1, segments: NO_SEGMENTS, builtIter: 0 },
  'fractol-chaos22-6afe367': {
    algo: 'chaos22',
    variant: '6afe367',
    colorint: 1,
    segments: NO_SEGMENTS,
    builtIter: 0,
  },
  'fractol-chaos22-8b40def': {
    algo: 'chaos22',
    variant: '8b40def',
    colorint: 1,
    segments: NO_SEGMENTS,
    builtIter: 0,
  },
  'fractol-57feb0f': {
    algo: 'chaosBands',
    variant: '57feb0f-mandelbrot',
    colorint: 1,
    segments: NO_SEGMENTS,
    builtIter: 0,
  },
  'fractol-57feb0f-julia': {
    algo: 'chaosBands',
    variant: '57feb0f-julia',
    colorint: 1,
    segments: NO_SEGMENTS,
    builtIter: 0,
  },
  'fractol-57feb0f-burningship': {
    algo: 'chaosBands',
    variant: '57feb0f-burningship',
    colorint: 1,
    segments: NO_SEGMENTS,
    builtIter: 0,
  },
  // main() builds the palette for max_iter 20 (10 for the burning ship): builtIter 0 until the keypad
  // moves max_iter away from it.
  fractol: { algo: 'chaosBands', variant: 'f428fce', colorint: 1, segments: NO_SEGMENTS, builtIter: 0 },
  simple: { algo: 'chaosList', variant: '1b67bfc', colorint: 7, segments: [{ seed: 7, scale: 7, length: 1000 }], builtIter: 0 },
  'simple-julia': {
    algo: 'chaosList',
    variant: '1b67bfc',
    colorint: 7,
    segments: [{ seed: 7, scale: 7, length: 10000000 }],
    builtIter: 0,
  },
  'v2-547400d': {
    algo: 'chaosList',
    variant: '547400d',
    colorint: 1,
    segments: [{ seed: 1, scale: 1, length: 10000 }],
    builtIter: 0,
  },
  'v2-29e33a5': {
    algo: 'chaosList',
    variant: '29e33a5',
    colorint: 1,
    segments: [{ seed: 1, scale: 1, length: 10000 }],
    builtIter: 0,
  },
  'v2-1b67bfc': {
    algo: 'chaosList',
    variant: '1b67bfc',
    colorint: 7,
    segments: [{ seed: 7, scale: 7, length: 10000000 }],
    builtIter: 0,
  },
  v2: { algo: 'chaosList', variant: '1b67bfc', colorint: 7, segments: [{ seed: 7, scale: 7, length: 10000 }], builtIter: 0 },
  home: {
    algo: 'chaosList',
    variant: '1b67bfc',
    colorint: 7,
    segments: [{ seed: 7, scale: 7, length: 10000000 }],
    builtIter: 0,
  },
};

export interface PaletteVariantInfo {
  readonly variant: ColorVariant;
  readonly label: string;
  /** The program start state that uses this variant. */
  readonly program: ColorProgram;
}

export interface PaletteAlgoInfo {
  readonly algo: ColorAlgo;
  readonly label: string;
  readonly variants: readonly PaletteVariantInfo[];
}

export const PALETTE_ALGOS: readonly PaletteAlgoInfo[] = [
  {
    algo: 'trig',
    label: 'Trigonométrique',
    variants: [{ variant: 'c5c5c85', label: 'fractol c5c5c85', program: 'fractol-first' }],
  },
  {
    algo: 'seven',
    label: 'Sept couleurs fixes',
    variants: [{ variant: '14a76fd', label: 'fractol 14a76fd', program: 'fractol-seven' }],
  },
  {
    algo: 'chaos22',
    label: 'Chaos logistique, 22 bandes',
    variants: [
      { variant: '94930a7', label: 'fractol 94930a7', program: 'fractol-chaos22' },
      { variant: '6afe367', label: 'fractol 6afe367 à ab2bb17', program: 'fractol-chaos22-6afe367' },
      {
        variant: '8b40def',
        label: 'fractol 8b40def à 25ed2e8, intérieur noir',
        program: 'fractol-chaos22-8b40def',
      },
    ],
  },
  {
    algo: 'chaosBands',
    label: 'Chaos logistique, colorint bandes',
    variants: [
      { variant: '57feb0f-mandelbrot', label: 'fractol 57feb0f, Mandelbrot', program: 'fractol-57feb0f' },
      { variant: '57feb0f-julia', label: 'fractol 57feb0f, Julia', program: 'fractol-57feb0f-julia' },
      {
        variant: '57feb0f-burningship',
        label: 'fractol 57feb0f, burning ship',
        program: 'fractol-57feb0f-burningship',
      },
      { variant: 'f428fce', label: 'fractol f428fce à HEAD, fractol-V2 ef3c1c5', program: 'fractol' },
    ],
  },
  {
    algo: 'chaosList',
    label: 'Chaos logistique en liste chaînée',
    variants: [
      { variant: '547400d', label: 'fractol-V2 547400d', program: 'v2-547400d' },
      { variant: '29e33a5', label: 'fractol-V2 29e33a5 à d016cb1', program: 'v2-29e33a5' },
      {
        variant: '1b67bfc',
        label: 'fractol-V2 1b67bfc à HEAD, simple_fractol, fractolhome',
        program: 'home',
      },
    ],
  },
];

/** What the colour keys do in one program version. */
interface ColorKeys {
  /** Space: no handler, colorint++, or colorint += (max_iter > colorint). */
  readonly space: 'none' | 'inc' | 'bounded';
  /**
   * Space on a colour list: 0 = getlist(colorint, img, colorint * 200) replaces it (fractol),
   * n > 0 = expend_colorset(n) appends getlist(colorint, img, n) (fractol-V2).
   */
  readonly append: number;
  /** Keypad minus also decrements colorint. */
  readonly minus: boolean;
  /** r: reboot() replaces the list by getlist(colorint + 1, img, colorint * 10000); 'mod7' then colorint %= 7. */
  readonly reboot: 'none' | 'plain' | 'mod7';
  /**
   * The keypad changes max_iter and leaves the palette array as it was: never (rebuilt by every draw),
   * for the Mandelbrot set only (22e6199 .. 89fe87b: julia.c and burningship.c still rebuild it in their
   * draw), always.
   */
  readonly stale: 'never' | 'mandelbrot' | 'always';
}

// fractol c5c5c85 .. d9c71d4, 7b1c7e4 and simple_fractol: no colour key.
const NO_KEYS: ColorKeys = { space: 'none', append: 0, minus: false, reboot: 'none', stale: 'never' };
// fractol 94930a7 .. 5b7685d: Space is colorint++, the colours are computed per pixel.
const INC_KEYS: ColorKeys = { space: 'inc', append: 0, minus: false, reboot: 'none', stale: 'never' };
// fractol f428fce .. 97c2a38: every draw runs getlist and colors(max_iter), the palette follows.
const DRAW_KEYS: ColorKeys = { space: 'bounded', append: 0, minus: false, reboot: 'none', stale: 'never' };
// fractol 22e6199 .. 89fe87b: Mandelbrot.c no longer rebuilds the palette, Space does.
const MANDELBROT_STALE_KEYS: ColorKeys = {
  space: 'bounded',
  append: 0,
  minus: false,
  reboot: 'none',
  stale: 'mandelbrot',
};
// fractol 8eb83e2, 4c565de, fractol-V2 ef3c1c5 .. 759718d: only main() and Space build the palette.
const STALE_KEYS: ColorKeys = { space: 'bounded', append: 0, minus: false, reboot: 'none', stale: 'always' };
// fractol-V2 547400d: expend_colorset(50), reboot without modulo.
const KEYS_547400D: ColorKeys = { space: 'bounded', append: 50, minus: false, reboot: 'plain', stale: 'never' };
// fractol-V2 29e33a5, de579c8.
const KEYS_29E33A5: ColorKeys = { space: 'bounded', append: 1, minus: false, reboot: 'mod7', stale: 'never' };
// fractol-V2 cbe574f .. HEAD and fractolhome: keypad minus also does colorint--.
const V2_KEYS: ColorKeys = { space: 'bounded', append: 1, minus: true, reboot: 'mod7', stale: 'never' };

const PROFILE_KEYS: Readonly<Record<Exclude<KeyProfile, 'app'>, ColorKeys>> = {
  'fractol-c5c5c85': NO_KEYS,
  'fractol-94930a7': INC_KEYS,
  'fractol-6afe367': INC_KEYS,
  'fractol-57feb0f': INC_KEYS,
  'fractol-f428fce': DRAW_KEYS,
  'fractol-8a4a43e': DRAW_KEYS,
  'fractol-22e6199': MANDELBROT_STALE_KEYS,
  'fractol-8eb83e2': STALE_KEYS,
  fractol: STALE_KEYS,
  simple: NO_KEYS,
  'v2-547400d': KEYS_547400D,
  'v2-29e33a5': KEYS_29E33A5,
  'v2-cbe574f': V2_KEYS,
  'v2-d016cb1': V2_KEYS,
  'v2-1b67bfc': V2_KEYS,
  'v2-c36cd2b': V2_KEYS,
  v2: V2_KEYS,
  home: V2_KEYS,
};

/**
 * Profile 'app': the keys of the last commit that used the variant, with the palette kept in step
 * with max_iter. 57feb0f is bounded like f428fce: its unbounded colorint++ ends on a black palette
 * (max_iter / colorint = 0) with no key to come back.
 */
const VARIANT_KEYS: Readonly<Record<ColorVariant, ColorKeys>> = {
  c5c5c85: NO_KEYS,
  '14a76fd': NO_KEYS,
  '94930a7': INC_KEYS,
  '6afe367': INC_KEYS,
  '8b40def': INC_KEYS,
  '57feb0f-mandelbrot': DRAW_KEYS,
  '57feb0f-julia': DRAW_KEYS,
  '57feb0f-burningship': DRAW_KEYS,
  f428fce: DRAW_KEYS,
  '547400d': KEYS_547400D,
  '29e33a5': V2_KEYS,
  '1b67bfc': V2_KEYS,
};

function colorKeys(colors: FractolColors, profile: KeyProfile): ColorKeys {
  return profile === 'app' ? VARIANT_KEYS[colors.variant] : PROFILE_KEYS[profile];
}

/** The palette array is the one main() or Space built, the draw does not rebuild it. */
function isStale(keys: ColorKeys, formula: Formula): boolean {
  return keys.stale === 'always' || (keys.stale === 'mandelbrot' && !formula.julia && !formula.burn);
}

/** Space, with the max_iter in effect when it is pressed. */
export function spaceColors(
  colors: FractolColors,
  profile: KeyProfile,
  formula: Formula,
  maxIter: number,
): FractolColors {
  const keys = colorKeys(colors, profile);
  if (keys.space === 'none') return colors;
  const colorint = colors.colorint + (keys.space === 'inc' || maxIter > colors.colorint ? 1 : 0);
  let segments = colors.segments;
  if (colors.algo === 'chaosList') {
    segments =
      keys.append === 0
        ? [{ seed: colorint, scale: colorint, length: Math.imul(colorint, 200) }]
        : [...segments, { seed: colorint, scale: colorint, length: keys.append }];
  }
  // Where the draw does not rebuild the palette, Space builds it for the current max_iter.
  const builtIter = isStale(keys, formula) ? maxIter : 0;
  if (colorint === colors.colorint && segments === colors.segments && builtIter === colors.builtIter) return colors;
  return { ...colors, colorint, segments, builtIter };
}

/**
 * Keypad plus (sign 1) or minus (sign -1), with the max_iter in effect before the key. The C lets
 * colorint reach 0 (black palette) and below (reboot then Space crash); it stops at 1 here.
 */
export function keypadColors(
  colors: FractolColors,
  profile: KeyProfile,
  formula: Formula,
  sign: 1 | -1,
  maxIterBefore: number,
): FractolColors {
  const keys = colorKeys(colors, profile);
  const colorint = sign < 0 && keys.minus && colors.colorint > 1 ? colors.colorint - 1 : colors.colorint;
  let builtIter = 0;
  if (isStale(keys, formula)) builtIter = colors.builtIter === 0 ? maxIterBefore : colors.builtIter;
  if (colorint === colors.colorint && builtIter === colors.builtIter) return colors;
  return { ...colors, colorint, builtIter };
}

/**
 * r (and fractol-V2's j, which calls reboot()): getlist(colorint + 1, img, colorint * 10000) with the
 * old colorint, then colorint %= 7. A result of 0, the C's all-black palette (7 % 7 at startup), is
 * 1 here: what the C reached with the next Space.
 */
export function rebootColors(colors: FractolColors, profile: KeyProfile): FractolColors {
  const keys = colorKeys(colors, profile);
  if (keys.reboot === 'none') return colors;
  const old = colors.colorint;
  const segments =
    colors.algo === 'chaosList'
      ? [{ seed: old + 1, scale: old, length: Math.imul(old, 10000) }]
      : colors.segments;
  let colorint = old;
  if (keys.reboot === 'mod7') {
    colorint = old % 7;
    if (colorint === 0) colorint = 1;
  }
  return { ...colors, colorint, segments, builtIter: 0 };
}
