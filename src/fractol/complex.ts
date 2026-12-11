// Literal ports of the complex helpers of the fractol programs, one function per distinct C version,
// with the C operation order so that every result is bit-identical to the C one (IEEE doubles, no FMA,
// no reassociation: the programs were built without -ffast-math). t_c / n_c are passed by value in C:
// every function here returns a new object and never mutates its arguments. These are the reference
// the inlined loops of ./calc.ts are tested against; they allocate, so they stay out of pixel loops.

/** t_c (n_c in fractol c5c5c85): `img` is the imaginary part. */
export interface Complex {
  re: number;
  img: number;
}

/** sum_i, identical in every repository and commit. */
export function sumI(a: Complex, b: Complex): Complex {
  return { re: a.re + b.re, img: a.img + b.img };
}

/** fractol mymath.c mult_c (all commits). */
export function multC(a: Complex, b: Complex): Complex {
  return { re: a.re * b.re - a.img * b.img, img: a.re * b.img + a.img * b.re };
}

/** fractol mymath.c pow_i (c5c5c85 to 4c565de): mult_c(c, c). */
export function powIFractol(c: Complex): Complex {
  return multC(c, c);
}

/** fractol mymath.c pow_c (4c565de): res = c, then res = mult_c(res, c) while n > 1, n--. */
export function powC(c: Complex, n: number): Complex {
  let re = c.re;
  let img = c.img;
  while (n > 1) {
    const r = re * c.re - img * c.img;
    img = re * c.img + img * c.re;
    re = r;
    n--;
  }
  return { re, img };
}

/**
 * fractol mymath.c pow_inti (57feb0f to 4c565de), never called: absolute values by sign test, then
 * c.re = re^2 - im^2 and c.img = 2 * c.re * c.img with the NEW c.re.
 */
export function powInti(c: Complex): Complex {
  let re = c.re;
  let img = c.img;
  if (re < 0) re = -re;
  if (img < 0) img = -img;
  re = re * re - img * img;
  img = 2 * re * img;
  return { re, img };
}

/**
 * fractol mymath.c module (all commits): sqrt(pow(re, 2) + pow(im, 2)). The C called glibc pow (gcc -O0
 * keeps the call, see the committed mymath.o); x * x stands for it here: pow(x, 2) is x * x correctly
 * rounded, which glibc's pow (0.52 ULP) returns except for a rare last-bit miss measured by the tests' harness.
 */
export function module(c: Complex): number {
  return Math.sqrt(c.re * c.re + c.img * c.img);
}

/** module_sq of fractol-V2, simple_fractol and fractolhome (all commits). */
export function moduleSq(z: Complex): number {
  return z.re * z.re + z.img * z.img;
}

/**
 * custom_fabs of fractol-V2 1b67bfc on and fractolhome: clears the sign bit through a uint64_t pointer.
 * That is IEEE abs, which Math.abs is (also on -0 and NaN).
 */
export function customFabs(x: number): number {
  return Math.abs(x);
}

/**
 * custom_fabs of simple_fractol calc.c, and the inline sign tests of fractol burningship_calc: x < 0 ? -x : x.
 * Differs from customFabs only on -0 (kept as -0) and NaN (sign kept), never on an escape count.
 */
export function customFabsSign(x: number): number {
  if (x < 0) return -x;
  return x;
}

/** pow_i of fractol-V2 ef3c1c5 and 547400d: while (power-- > 1) z = (re^2 - im^2, 2 re im). */
export function powISquarings(z: Complex, power: number): Complex {
  let re = z.re;
  let img = z.img;
  while (power-- > 1) {
    const r = re * re - img * img;
    img = 2 * re * img;
    re = r;
  }
  return { re, img };
}

/** pow_i of fractol-V2 29e33a5 and de579c8: z0 = z; while (power-- > 1) z = z * z0 (z0 on the right of each product of im). */
export function powIProduct(z: Complex, power: number): Complex {
  const re0 = z.re;
  const img0 = z.img;
  let re = re0;
  let img = img0;
  while (power-- > 1) {
    const r = re * re0 - img * img0;
    img = re0 * img + img0 * re;
    re = r;
  }
  return { re, img };
}

/** pow_i of fractol-V2 cbe574f on and fractolhome: custom_fabs (bit clear) on both parts when burn, then the product. */
export function powI(z: Complex, power: number, burn: boolean): Complex {
  return powIProduct(burn ? { re: customFabs(z.re), img: customFabs(z.img) } : z, power);
}

/** pow_i of simple_fractol calc.c: the same with simple_fractol's custom_fabs (sign test). */
export function powISimple(z: Complex, power: number, burn: boolean): Complex {
  return powIProduct(burn ? { re: customFabsSign(z.re), img: customFabsSign(z.img) } : z, power);
}

/** mandelbrot_op of fractol-V2 1b67bfc (commented out from c36cd2b on): (re*re + im*im + c.re, 2*re*im + c.img). */
export function mandelbrotOpPlus(z: Complex, c: Complex): Complex {
  return { re: z.re * z.re + z.img * z.img + c.re, img: 2 * z.re * z.img + c.img };
}

/** mandelbrot_op of fractol-V2 c36cd2b: sum_i(pow_i(z, 2, burn), c). */
export function mandelbrotOp2(z: Complex, c: Complex, burn: boolean): Complex {
  return sumI(powI(z, 2, burn), c);
}

/** simple_fractol's mandelbrot_op takes the same step, using the sign-test abs in its pow_i. */
export function mandelbrotOp2Simple(z: Complex, c: Complex, burn: boolean): Complex {
  return sumI(powISimple(z, 2, burn), c);
}

/** mandelbrot_op of fractol-V2 baa4736 and e69ee8c: sum_i(pow_i(z, img.power, img.burning_ship), c). */
export function mandelbrotOpPower(z: Complex, c: Complex, power: number, burn: boolean): Complex {
  return sumI(powI(z, power, burn), c);
}

/** The inline step of fractol-V2 de579c8 julia_calc and fractolhome mandelbrot_calc: (re*re - im*im + c.re, 2*re*im + c.img). */
export function squareStep(z: Complex, c: Complex): Complex {
  return { re: z.re * z.re - z.img * z.img + c.re, img: 2 * z.re * z.img + c.img };
}

/** division_i of fractol-V2 1b67bfc on and fractolhome. */
export function divisionI(a: Complex, b: Complex): Complex {
  const denom = b.re * b.re + b.img * b.img;
  return { re: (a.re * b.re + a.img * b.img) / denom, img: (a.img * b.re - a.re * b.img) / denom };
}

/** multiplication(int a, t_c b) of fractol-V2 1b67bfc on and fractolhome: (a * re, a * im), a converted to double. */
export function multiplication(a: number, b: Complex): Complex {
  return { re: a * b.re, img: a * b.img };
}

/** The img fields custom_op / dcustom_op read. */
export interface NewtonParams {
  power: number;
  burn: boolean;
  c1: number;
  c2: number;
}

/** custom_op of fractol-V2 1b67bfc to c36cd2b and fractolhome: sum_i(pow_i(z, p, burn), (c1 * re, c2 * im)), z itself unsigned. */
export function customOpLinear(z: Complex, p: NewtonParams): Complex {
  return sumI(powI(z, p.power, p.burn), { re: p.c1 * z.re, img: p.c2 * z.img });
}

/** dcustom_op of the same: sum_i(multiplication(p, pow_i(z, p - 1, burn)), (c2, 0)); the `+ 0` turns -0 into +0. */
export function dcustomOpLinear(z: Complex, p: NewtonParams): Complex {
  return sumI(multiplication(p.power, powI(z, p.power - 1, p.burn)), { re: p.c2, img: 0 });
}

/** custom_op of fractol-V2 baa4736 and e69ee8c: sum_i(pow_i(z, p, burn), (c1, c2)). */
export function customOpConst(z: Complex, p: NewtonParams): Complex {
  return sumI(powI(z, p.power, p.burn), { re: p.c1, img: p.c2 });
}

/** dcustom_op of the same: multiplication(p, pow_i(z, p - 1, burn)). */
export function dcustomOpConst(z: Complex, p: NewtonParams): Complex {
  return multiplication(p.power, powI(z, p.power - 1, p.burn));
}

/** custom_op of the file `rht` (fractol-V2 1b67bfc, fractolhome): sum_i(pow_i(z, p, 1), sum_i(pow_i(z, 2, 0), (c1 * re, c2 * im))). */
export function customOpRht(z: Complex, p: NewtonParams): Complex {
  return sumI(powI(z, p.power, true), sumI(powI(z, 2, false), { re: p.c1 * z.re, img: p.c2 * z.img }));
}

/** dcustom_op of `rht`: sum_i(multiplication(p, pow_i(z, p - 1, 1)), (c1, c2)). */
export function dcustomOpRht(z: Complex, p: NewtonParams): Complex {
  return sumI(multiplication(p.power, powI(z, p.power - 1, true)), { re: p.c1, img: p.c2 });
}
