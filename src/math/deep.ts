// The original ComplexPlane operations (src/math/fractal.ts: pixelToComplex, zoom, pan) carried out on
// a DeepPlane: the center in BigInt fixed point, the span as a double mantissa and a binary exponent,
// so zooming has no precision limit. Pure functions, no DOM.
import { defaultState, type DeepPlane } from '../state';
import { doubleToFixed, roundShift } from './bigfixed';

const START = defaultState().plane;
const LOG10_2 = Math.log10(2);
/** Center bits kept below the span: the center resolution is 2^-64 of the span or finer. */
const CENTER_GUARD_BITS = 64;
/** Decimal digits of centerToDecimal below the span (1e-6 of the span). */
const DECIMAL_GUARD_DIGITS = 6;

/** Restores the invariants: spanX and spanY in [0.5, 8), center bits >= max(64, CENTER_GUARD_BITS - spanExp). */
function normalize(plane: DeepPlane): void {
  let { spanX, spanY, spanExp } = plane;
  while (Math.max(spanX, spanY) >= 8) {
    spanX /= 2;
    spanY /= 2;
    spanExp++;
  }
  while (Math.min(spanX, spanY) < 0.5 && Math.max(spanX, spanY) < 4) {
    spanX *= 2;
    spanY *= 2;
    spanExp--;
  }
  plane.spanX = spanX;
  plane.spanY = spanY;
  plane.spanExp = spanExp;
  const bits = Math.max(64, CENTER_GUARD_BITS - spanExp);
  const { center } = plane;
  if (center.bits < bits) {
    const shift = BigInt(bits - center.bits);
    center.re <<= shift;
    center.im <<= shift;
    center.bits = bits;
  }
}

/** Moves the center by (dx, dy) * 2^spanExp, rounded to the center's last bit (2^-64 of the span or finer). */
function moveCenter(plane: DeepPlane, dx: number, dy: number): void {
  const { center } = plane;
  center.re += doubleToFixed(dx, plane.spanExp + center.bits);
  center.im += doubleToFixed(dy, plane.spanExp + center.bits);
}

/** zoomOn; returns false (plane untouched) for a factor that is not finite and positive. */
function zoomPlane(plane: DeepPlane, factor: number, px: number, py: number): boolean {
  const spanX = plane.spanX / factor;
  const spanY = plane.spanY / factor;
  if (!(factor > 0 && spanX > 0 && spanY > 0 && Number.isFinite(spanX) && Number.isFinite(spanY))) return false;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return false;
  // pixelToComplex(px, py) - center = xMin + (xMax - xMin) * px / width - center, with xMin = center - range / 2.
  moveCenter(plane, (plane.spanX * px) / plane.width - plane.spanX / 2, (plane.spanY * py) / plane.height - plane.spanY / 2);
  plane.spanX = spanX;
  plane.spanY = spanY;
  normalize(plane);
  return true;
}

/** Original ComplexPlane::zoom: divides both ranges by `factor` and RECENTERS the plane on the complex point at plane pixel (px, py). */
export function zoomOn(plane: DeepPlane, factor: number, px: number, py: number): void {
  zoomPlane(plane, factor, px, py);
}

/** Zoom by `factor` keeping the complex point at plane pixel (px, py) under that same pixel: the original zoom followed by the original pan that brings the point back. This is what wheel/keys use. */
export function zoomAt(plane: DeepPlane, factor: number, px: number, py: number): void {
  if (zoomPlane(plane, factor, px, py)) pan(plane, 0.5 - px / plane.width, 0.5 - py / plane.height);
}

/** Original ComplexPlane::pan: dx, dy are fractions of the current range. */
export function pan(plane: DeepPlane, dx: number, dy: number): void {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
  moveCenter(plane, dx * plane.spanX, dy * plane.spanY);
}

/** log10 of the magnification relative to the starting view (0 at start, 3 means x1000). */
export function zoomLog10(plane: DeepPlane): number {
  return Math.log10(START.spanX / plane.spanX) + (START.spanExp - plane.spanExp) * LOG10_2;
}

/** Sets the magnification from its log10 (keeps the center and the spanX:spanY ratio). */
export function setZoomLog10(plane: DeepPlane, log10: number): void {
  if (!Number.isFinite(log10)) return;
  const log2Span = Math.log2(START.spanX) + START.spanExp - log10 / LOG10_2;
  const exponent = Math.floor(log2Span) - 1;
  const ratio = plane.spanY / plane.spanX;
  plane.spanX = 2 ** (log2Span - exponent);
  plane.spanY = plane.spanX * ratio;
  plane.spanExp = exponent;
  normalize(plane);
}

/**
 * Iteration count the app uses when AppState.autoIterations is on: 100 at the starting view (the
 * original's value), growing with depth. Integer.
 */
export function autoIterations(plane: DeepPlane): number {
  const depth = Math.max(0, zoomLog10(plane));
  return Math.round(START.iterations * (1 + depth / 2) ** 1.25);
}

/** Decimal strings of the center with enough digits for the current depth (about zoomLog10 + 6 significant decimals). */
export function centerToDecimal(plane: DeepPlane): { re: string; im: string } {
  const minSpanLog10 = Math.log10(Math.min(plane.spanX, plane.spanY)) + plane.spanExp * LOG10_2;
  const digits = Math.max(DECIMAL_GUARD_DIGITS, Math.ceil(-minSpanLog10) + DECIMAL_GUARD_DIGITS);
  const { re, im, bits } = plane.center;
  return { re: fixedToDecimal(re, bits, digits), im: fixedToDecimal(im, bits, digits) };
}

/**
 * Parses decimal strings (plain or scientific notation, '.' or ',' as separator); `null` keeps that part as it is.
 * Every typed digit is kept, whatever the current depth: the center gains the bits it needs.
 * Returns false and leaves the plane untouched if a string is invalid.
 */
export function setCenterFromDecimal(plane: DeepPlane, re: string | null, im: string | null): boolean {
  const { center } = plane;
  const places = Math.max(decimalPlaces(re), decimalPlaces(im));
  if (places > MAX_DECIMAL_PLACES) return false;
  const bits = Math.max(center.bits, Math.ceil(places / LOG10_2) + 32);
  const shift = BigInt(bits - center.bits);
  const fixedRe = re === null ? center.re << shift : decimalToFixed(re, bits);
  const fixedIm = im === null ? center.im << shift : decimalToFixed(im, bits);
  if (fixedRe === null || fixedIm === null) return false;
  center.re = fixedRe;
  center.im = fixedIm;
  center.bits = bits;
  return true;
}

/** x / 2^bits rounded to `digits` decimals, trailing zeros dropped. */
function fixedToDecimal(x: bigint, bits: number, digits: number): string {
  const negative = x < 0n;
  const scaled = roundShift((negative ? -x : x) * 10n ** BigInt(digits), bits);
  if (scaled === 0n) return '0';
  const text = scaled.toString().padStart(digits + 1, '0');
  const integer = text.slice(0, text.length - digits);
  const fraction = text.slice(text.length - digits).replace(/0+$/, '');
  return `${negative ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}`;
}

/** Beyond this many decimals a center is refused rather than allocating gigantic integers. */
const MAX_DECIMAL_PLACES = 1e6;

/** Decimals after the point once the exponent is applied ('1.5e-100' has 101); 0 for null or invalid text. */
function decimalPlaces(text: string | null): number {
  const match = text === null ? null : DECIMAL.exec(text.trim().replace(/^\u2212/, '-'));
  if (!match) return 0;
  return Math.max(0, (match[3]?.length ?? 0) - Number(match[4] ?? '0'));
}

const DECIMAL = /^([+-]?)(\d*)(?:[.,](\d*))?(?:[eE]([+-]?\d+))?$/;

/** A decimal string as the nearest fixed point with `bits` fractional bits; null if it is not a number or exceeds the double range. */
function decimalToFixed(text: string, bits: number): bigint | null {
  const match = DECIMAL.exec(text.trim().replace(/^\u2212/, '-'));
  if (!match) return null;
  const [, sign, integer = '', fraction = '', exponent = '0'] = match;
  if (integer.length + fraction.length === 0) return null;
  const e10 = Number(exponent) - fraction.length;
  const digits = (integer + fraction).replace(/^0+/, '');
  if (digits === '') return 0n;
  if (!Number.isSafeInteger(e10)) return null;
  // value < 10^magnitude
  const magnitude = digits.length + e10;
  if (magnitude > 309) return null;
  let value: bigint;
  if (e10 >= 0) {
    value = (BigInt(digits) * 10n ** BigInt(e10)) << BigInt(bits);
  } else if (magnitude < -bits * LOG10_2 - 1) {
    value = 0n;
  } else {
    const denominator = 10n ** BigInt(-e10);
    value = ((BigInt(digits) << BigInt(bits + 1)) + denominator) / (2n * denominator);
  }
  return sign === '-' ? -value : value;
}
