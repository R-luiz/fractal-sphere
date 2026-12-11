// File exports of fractol-V2 and fractolhome: save_image_to_bmp (24-bit BMP of the window), save_fdf
// (a height map for the 42 FdF project), their file names, and fractolhome's `s` key window growth.

/** The fields the C file names print. */
export interface ExportParams {
  maxIter: number;
  power: number;
  colorint: number;
  c1: number;
  c2: number;
  /** img.burning_ship, printed as %d. */
  burn: boolean;
  /** img.current_fractal == &julia. */
  julia: boolean;
}

/**
 * printf("%f"): six decimals of the exact binary value, halfway cases to even (glibc rounds in the
 * current mode; toFixed rounds them away from zero), sign kept on -0 and on values that round to 0.
 * The values printed are finite (c1, c2).
 */
export function formatCDouble(x: number): string {
  const sign = x < 0 || Object.is(x, -0) ? '-' : '';
  const a = Math.abs(x);
  // Every double >= 2^53 is an integer, and toFixed switches to exponent notation at 1e21.
  if (a >= 2 ** 53) return `${sign}${BigInt(a)}.000000`;
  let text = a.toFixed(6);
  // A tie has exactly seven decimals ending in 5 (a = p / 128, p odd); toFixed(100) shows a double
  // this small exactly to the last needed digit.
  const exact = a.toFixed(100);
  const point = exact.indexOf('.');
  if (exact[point + 7] === '5' && /^0*$/.test(exact.slice(point + 8))) {
    const truncated = exact.slice(0, point + 7);
    if (Number(truncated[truncated.length - 1]) % 2 === 0) text = truncated;
  }
  return sign + text;
}

// ---------------------------------------------------------------------------------------------------
// BMP: fractol-V2 cbe574f .. HEAD and fractolhome Mandelbrot.c save_image_to_bmp.

/** Which save_image_to_bmp names the file. */
export type BmpVersion =
  /** fractol-V2 cbe574f: "image.bmp". */
  | 'cbe574f'
  /** fractol-V2 d016cb1 .. HEAD, fractolhome: "img_%d-%d-%d-%f-%f-%d-%d.bmp". */
  | 'd016cb1';

export function bmpFileName(version: BmpVersion, p: ExportParams): string {
  if (version === 'cbe574f') return 'image.bmp';
  return `img_${p.maxIter}-${p.power}-${p.colorint}-${formatCDouble(p.c1)}-${formatCDouble(p.c2)}-${
    p.burn ? 1 : 0
  }-${p.julia ? 1 : 0}.bmp`;
}

/**
 * save_image_to_bmp: 54-byte header (file size = 54 + padded row * height, pixel data at 54, info
 * header 40 bytes, positive height, 1 plane, 24 bpp, all else 0), then rows from y = height - 1 up to
 * 0, each pixel the low three bytes of the image int (B, G, R), rows padded with zeros to 4 bytes.
 * `rgba` holds the image top row first (y = 0 at the top, as the mlx image and ImageData).
 */
export function encodeBmp(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Uint8Array {
  const padded = (Math.imul(width, 3) + 3) & ~3;
  const fileSize = 54 + Math.imul(padded, height);
  const out = new Uint8Array(54 + padded * Math.max(height, 0));
  out[0] = 0x42;
  out[1] = 0x4d;
  out[2] = fileSize;
  out[3] = fileSize >> 8;
  out[4] = fileSize >> 16;
  out[5] = fileSize >> 24;
  out[10] = 54;
  out[14] = 40;
  out[18] = width;
  out[19] = width >> 8;
  out[20] = width >> 16;
  out[21] = width >> 24;
  out[22] = height;
  out[23] = height >> 8;
  out[24] = height >> 16;
  out[25] = height >> 24;
  out[26] = 1;
  out[28] = 24;
  let pos = 54;
  for (let y = height - 1; y >= 0; y--) {
    let src = 4 * width * y;
    for (let x = 0; x < width; x++, src += 4) {
      out[pos++] = rgba[src + 2]!;
      out[pos++] = rgba[src + 1]!;
      out[pos++] = rgba[src]!;
    }
    pos += padded - 3 * width;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// FDF: fractol-V2 Mandelbrot.c save_fdf.

export type FdfVersion =
  /**
   * c36cd2b, save_fdf(t_data *img): rows y = height - 1 .. 0 of the image ints, "%d " of
   * pixel / 733600 (100 for a 0 pixel), "\n" per row. Name "img_%d-%d-%d-%f-%f-%d-%d.fdf".
   */
  | 'c36cd2b'
  /**
   * baa4736 .. HEAD, save_fdf(t_data img): one line per column x = 0 .. width - 1 holding "%d " of the
   * calc value of each y = 0 .. height - 1 (the file is the transposed image). Name
   * "img_%d-%d-%f-%f.fdf" (max_iter, power, c1, c2).
   */
  | 'baa4736';

export function fdfFileName(version: FdfVersion, p: ExportParams): string {
  if (version === 'baa4736') {
    return `img_${p.maxIter}-${p.power}-${formatCDouble(p.c1)}-${formatCDouble(p.c2)}.fdf`;
  }
  return `img_${p.maxIter}-${p.power}-${p.colorint}-${formatCDouble(p.c1)}-${formatCDouble(p.c2)}-${
    p.burn ? 1 : 0
  }-${p.julia ? 1 : 0}.fdf`;
}

/** Decimal length of an int32 as %d prints it. */
function intLength(v: number): number {
  let length = v < 0 ? 2 : 1;
  for (let a = Math.abs(v); a >= 10; a = Math.floor(a / 10)) length++;
  return length;
}

/** Writes v as %d at pos, returns the position after it. */
function writeInt(out: Uint8Array, pos: number, v: number): number {
  if (v < 0) out[pos++] = 0x2d;
  let a = Math.abs(v);
  const end = pos + intLength(a);
  for (let i = end - 1; i >= pos; i--) {
    out[i] = 0x30 + (a % 10);
    a = Math.floor(a / 10);
  }
  return end;
}

/**
 * The FDF file. `grid` holds one int per pixel, top row first (index y * width + x): for 'c36cd2b' the
 * image ints (buildPaletteInts of the pixel's m), for 'baa4736' the calc values.
 */
export function encodeFdf(version: FdfVersion, grid: Int32Array, width: number, height: number): Uint8Array {
  const v1 = version === 'c36cd2b';
  let size = 0;
  for (let i = 0; i < width * height; i++) {
    const v = grid[i]!;
    size += intLength(v1 ? (v === 0 ? 100 : (v / 733600) | 0) : v) + 1;
  }
  size += v1 ? height : width;
  const out = new Uint8Array(size);
  let pos = 0;
  if (v1) {
    for (let y = height - 1; y >= 0; y--) {
      for (let x = 0; x < width; x++) {
        const v = grid[y * width + x]!;
        pos = writeInt(out, pos, v === 0 ? 100 : (v / 733600) | 0);
        out[pos++] = 0x20;
      }
      out[pos++] = 0x0a;
    }
  } else {
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        pos = writeInt(out, pos, grid[y * width + x]!);
        out[pos++] = 0x20;
      }
      out[pos++] = 0x0a;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------

/**
 * fractolhome `s`: resize_window(img, img->width * 1.2, img->height * 1.2), the doubles truncated to
 * the int parameters. The window and the image take the new size.
 */
export function resizeWindowSize(width: number, height: number): { width: number; height: number } {
  return { width: Math.trunc(width * 1.2), height: Math.trunc(height * 1.2) };
}
