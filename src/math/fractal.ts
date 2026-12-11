// Line-for-line port of the math of R-luiz/c-_fractal_display (fractal.hpp, fractal_calc.cpp).
// These functions are the reference: the GLSL shader must compute the same thing, and nothing
// here may change formula, escape test, iteration order or coloring.

export interface ComplexPlane {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  width: number;
  height: number;
  iterations: number;
}

/** ComplexPlane::pixelToComplex. Returns [real, imag]. */
export function pixelToComplex(plane: ComplexPlane, px: number, py: number): [number, number] {
  const real = plane.xMin + ((plane.xMax - plane.xMin) * px) / plane.width;
  const imag = plane.yMin + ((plane.yMax - plane.yMin) * py) / plane.height;
  return [real, imag];
}

/** ComplexPlane::zoom. */
export function zoom(plane: ComplexPlane, factor: number, centerX: number, centerY: number): void {
  const xRange = (plane.xMax - plane.xMin) / factor;
  const yRange = (plane.yMax - plane.yMin) / factor;
  plane.xMin = centerX - xRange / 2;
  plane.xMax = centerX + xRange / 2;
  plane.yMin = centerY - yRange / 2;
  plane.yMax = centerY + yRange / 2;
}

/** ComplexPlane::pan. dx, dy are fractions of the current range. */
export function pan(plane: ComplexPlane, dx: number, dy: number): void {
  const xRange = plane.xMax - plane.xMin;
  const yRange = plane.yMax - plane.yMin;
  plane.xMin += dx * xRange;
  plane.xMax += dx * xRange;
  plane.yMin += dy * yRange;
  plane.yMax += dy * yRange;
}

/** calculateFractalColor. Returns the gray level t in [0, 1] used for r, g and b (0 inside the set). */
export function calculateFractalColor(cRe: number, cIm: number, maxIterations: number): number {
  let zRe = 0;
  let zIm = 0;
  let iterations = 0;

  while (Math.hypot(zRe, zIm) < 2 && iterations < maxIterations) {
    const re = zRe * zRe - zIm * zIm + cRe;
    zIm = 2 * zRe * zIm + cIm;
    zRe = re;
    ++iterations;
  }

  if (iterations === maxIterations) return 0;
  return iterations / maxIterations;
}
