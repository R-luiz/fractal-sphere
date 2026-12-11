import { makeCalc, type Calc } from '../fractol/calc';
import { buildPalette, buildPaletteInts } from '../fractol/colors';
import type { FractolColors } from '../fractol/colorTypes';
import { bmpFileName, encodeBmp, encodeFdf, fdfFileName, type ExportParams } from '../fractol/export';
import type { Formula } from '../fractol/types';
import { fixedToDouble, ldexp } from '../math/bigfixed';
import { TileCalc, type TileTask } from '../render/cpu/tiles';
import type { Camera, DeepPlane } from '../state';

export type ExportKind = 'bmp' | 'fdf-color' | 'fdf-calc';

export interface ExportRequest {
  kind: ExportKind;
  legacyBmpName: boolean;
  formula: Formula;
  colors: FractolColors;
  plane: DeepPlane;
  /** Only a spherical BMP projects the plane through the camera. FdF describes the unwrapped grid. */
  camera: Camera | null;
  width: number;
  height: number;
}

export type ExportReply = { name: string; mime: string; bytes: Uint8Array<ArrayBuffer> } | { error: string };

function sample(job: ExportRequest, calc: Calc, write: (i: number, m: number) => void): void {
  const { width, height, camera, plane } = job;
  const { center, spanX, spanY, spanExp } = plane;
  const centerRe = fixedToDouble(center.re, -center.bits);
  const centerIm = fixedToDouble(center.im, -center.bits);
  const rangeX = ldexp(spanX, spanExp);
  const rangeY = ldexp(spanY, spanExp);
  if (camera) {
    const tiles = new TileCalc({
      mode: 'sphere', camera, width, height, plane: { centerRe, centerIm, rangeX, rangeY, width, height },
    }, calc);
    const task: TileTask = { step: 1, skip: -1, width, y0: 0, rows: 1 };
    const row = new Float32Array(width);
    for (let y = 0, i = 0; y < height; y++) {
      task.y0 = height - 1 - y;
      tiles.compute(task, row, 0, Infinity);
      for (let x = 0; x < width; x++, i++) write(i, row[x]!);
    }
    return;
  }
  // The original MLX pixel grid samples x / width and y / height, with the top row first.
  const xmin = centerRe - rangeX / 2;
  const ymin = centerIm - rangeY / 2;
  const pixel = Math.max(rangeX / width, rangeY / height);
  for (let y = 0, i = 0; y < height; y++) {
    const im = ymin + (y / height) * rangeY;
    for (let x = 0; x < width; x++, i++) write(i, calc(xmin + (x / width) * rangeX, im, pixel));
  }
}

function render(job: ExportRequest): Exclude<ExportReply, { error: string }> {
  const { formula, colors, width, height, kind } = job;
  const { power, c1, c2, burn } = formula;
  const maxIter = job.plane.iterations;
  const koch = formula.kind === 'koch';
  const params: ExportParams = { maxIter, power, colorint: colors.colorint, c1, c2, burn, julia: formula.kind === 'escape' && formula.julia };
  const paletteMax = Math.max(0, maxIter);
  const calc = makeCalc(formula, koch ? 1 : maxIter, colors.colorint);
  if (kind === 'bmp') {
    const palette = koch ? null : buildPalette(colors, paletteMax);
    const rgba = new Uint8Array(width * height * 4);
    sample(job, calc, (i, m) => {
      const to = 4 * i;
      if (palette) {
        const from = 4 * m;
        rgba[to] = palette[from]!;
        rgba[to + 1] = palette[from + 1]!;
        rgba[to + 2] = palette[from + 2]!;
      } else {
        rgba[to] = rgba[to + 1] = rgba[to + 2] = m === 1 ? 255 : 0;
      }
    });
    return {
      name: bmpFileName(job.legacyBmpName ? 'cbe574f' : 'd016cb1', params),
      mime: 'image/bmp',
      bytes: encodeBmp(rgba, width, height) as Uint8Array<ArrayBuffer>,
    };
  }
  const grid = new Int32Array(width * height);
  if (kind === 'fdf-color') {
    const palette = koch ? null : buildPaletteInts(colors, paletteMax);
    sample(job, calc, (i, m) => { grid[i] = palette ? palette[m]! : m === 1 ? 0xffffff : 0; });
  } else {
    sample(job, calc, (i, m) => { grid[i] = m; });
  }
  const version = kind === 'fdf-color' ? 'c36cd2b' : 'baa4736';
  return {
    name: fdfFileName(version, params),
    mime: 'text/plain;charset=utf-8',
    bytes: encodeFdf(version, grid, width, height) as Uint8Array<ArrayBuffer>,
  };
}

onmessage = (event: MessageEvent<ExportRequest>) => {
  try {
    const reply = render(event.data);
    postMessage(reply, { transfer: [reply.bytes.buffer] });
  } catch (error) {
    postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies ExportReply);
  }
};
