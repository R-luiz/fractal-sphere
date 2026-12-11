import { describe, expect, it } from 'vitest';
import {
  customFabs, customFabsSign, customOpConst, customOpLinear, customOpRht, dcustomOpConst, dcustomOpLinear,
  dcustomOpRht, divisionI, mandelbrotOp2, mandelbrotOp2Simple, mandelbrotOpPlus, mandelbrotOpPower, module,
  moduleSq, multC, multiplication, powC, powI, powIFractol, powInti, powIProduct, powISimple, powISquarings,
  squareStep, sumI,
} from './complex';

// GCC/glibc results of the original helper bodies, printed with %.17g. These coordinates are chosen
// to distinguish an actual cube/product from repeated squaring and make coefficient order visible.
const Z = { re: 0.5821936, img: -1.0743742 };
const C = { re: -0.289103214, img: 0.222031742 };
const P = { power: 4, burn: true, c1: 0.325, c2: -0.433 };

describe('complex arithmetic from the C programs', () => {
  it('preserves the independent fractol mymath.c helpers', () => {
    expect(sumI(Z, C)).toEqual({ re: 0.29309038599999998, img: -0.85234245800000008 });
    expect(multC(Z, C)).toEqual({ re: 0.070231134255626021, img: 0.43987049344793 });
    expect(powIFractol(Z)).toEqual({ re: -0.81533053374468012, img: -1.2509875664902401 });
    expect(powC(Z, 4)).toEqual({ re: -0.90020601225678776, img: 2.0399367205888921 });
    expect(powInti(Z)).toEqual({ re: -0.81533053374468012, img: -1.7519401798550276 });
    expect(module(Z)).toBe(1.2219776223428154);
    expect(moduleSq(Z)).toBe(1.4932293095066);
  });

  it('uses the base value below power two without a reciprocal or changing the input', () => {
    const z = { ...Z };
    const result = powC(z, -3);
    expect(result).toEqual(Z);
    result.img = 1;
    expect(z.img).toBe(Z.img);
    expect(powI(z, 0, true)).toEqual({ re: 0.5821936, img: 1.0743742 });
  });

  it('distinguishes the V2 repeated squaring, repeated product and burn variants', () => {
    expect(powISquarings(Z, 4)).toEqual({ re: -3.3509709595036949, img: -3.6727266009950323 });
    expect(powIProduct(Z, 4)).toEqual({ re: -0.90020601225678776, img: 2.0399367205888921 });
    expect(powI(Z, 4, true)).toEqual({ re: -0.90020601225678776, img: -2.0399367205888921 });
    expect(powISimple(Z, 4, true)).toEqual({ re: -0.90020601225678776, img: -2.0399367205888921 });
    expect(customFabs(-0)).toBe(0);
    expect(customFabsSign(-0)).toBe(-0);
    const z = { re: 2, img: -0 };
    const c = { re: 0, img: -0 };
    expect(mandelbrotOp2Simple(z, c, true)).toEqual({ re: 4, img: -0 });
    expect(mandelbrotOp2(z, c, true)).toEqual({ re: 4, img: 0 });
  });

  it('selects the inline square, the plus sign, fixed power or variable power', () => {
    expect(squareStep(Z, C)).toEqual({ re: -1.1044337477446802, img: -1.0289558244902401 });
    expect(mandelbrotOpPlus(Z, C)).toEqual({ re: 1.2041260955066, img: -1.0289558244902401 });
    expect(mandelbrotOp2(Z, C, true)).toEqual({ re: -1.1044337477446802, img: 1.4730193084902401 });
    expect(mandelbrotOpPower(Z, C, 4, true)).toEqual({ re: -1.1893092262567877, img: -1.8179049785888921 });
  });

  it('preserves Newton quotients and the exact polynomial/derivative pair for each version', () => {
    expect(divisionI(Z, C)).toEqual({ re: -3.0618829340424241, img: 1.3646994542042323 });
    expect(multiplication(-7, C)).toEqual({ re: 2.0237224980000001, img: -1.5542221940000001 });
    expect(divisionI(Z, { re: 0, img: 0 })).toEqual({ re: NaN, img: NaN });
    expect(customOpLinear(Z, P)).toEqual({ re: -0.71099309225678775, img: -1.574732691988892 });
    expect(dcustomOpLinear(Z, P)).toEqual({ re: -7.7078359383545418, img: -0.59061254014928632 });
    expect(customOpConst(Z, P)).toEqual({ re: -0.57520601225678769, img: -2.4729367205888919 });
    expect(dcustomOpConst(Z, P)).toEqual({ re: -7.274835938354542, img: -0.59061254014928632 });
    expect(customOpRht(Z, P)).toEqual({ re: -1.5263236260014679, img: -2.8257202584791319 });
    expect(dcustomOpRht(Z, P)).toEqual({ re: -6.9498359383545418, img: -1.0236125401492864 });
  });
});
