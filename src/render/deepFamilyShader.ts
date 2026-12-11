// The deep fragment shader of the formula family z -> fold(z)^P + c (src/math/deepFormula.ts), one
// program per power, fold, Mandelbrot / Julia type and escape test, so no step branches on them.
// src/math/deepFamily.testkit.ts mirrors its arithmetic in float32; keep the two in step.
import { fastStepThreshold, type DeepConfig } from '../math/deepFormula';
import { LOG_1125, LOG_13, LOG_175, cosDivisor, cosDivisorInt, logtTable } from '../fractol/calc';
import type { Formula } from '../fractol/types';
import { COMMON, PALETTE_INDEX, VALUE_COLORS } from './shader';

/** Programs are shared by the configurations this key does not tell apart (they differ in uniforms only). */
export function deepFamilyProgramKey(config: DeepConfig): string {
  return `${config.power}${config.burn ? 'b' : ''}${config.julia ? 'j' : ''}${config.bailout === null ? 'a' : ''}`;
}

export const FAMILY_INDEX = { iter: 0, abs: 1, absSq: 2, logLogI: 3, logt: 4 } as const;

export interface FamilyIndex {
  mode: number;
  divisor: number;
  logtOffsets: Int32Array;
}

/** Uniforms of the C index formula. Cosines and the frozen logt table are computed in doubles. */
export function writeFamilyIndex(out: FamilyIndex, formula: Formula, colorint: number): void {
  const cosColorint = formula.cosColorint === 'live' ? colorint : formula.cosColorint;
  switch (formula.index) {
    case 'iter':
      out.mode = FAMILY_INDEX.iter;
      break;
    case 'log1125':
    case 'log13':
    case 'logCosInt':
      out.mode = FAMILY_INDEX.abs;
      out.divisor = formula.index === 'log1125' ? LOG_1125 : formula.index === 'log13' ? LOG_13 : cosDivisorInt(cosColorint);
      break;
    case 'logCos':
      out.mode = FAMILY_INDEX.absSq;
      out.divisor = cosDivisor(cosColorint);
      break;
    case 'logLogI':
      out.mode = FAMILY_INDEX.logLogI;
      out.divisor = LOG_175;
      break;
    case 'logt': {
      out.mode = FAMILY_INDEX.logt;
      out.divisor = cosDivisor(cosColorint);
      const table = logtTable(cosDivisor(formula.logtColorint));
      // For bucket j=2..6, floor(i + table[j]/div) = i + floor(table[j]/div) for integer i.
      // j=0 and j=1 give index 0 (NaN/infinite); k outside the table gives i.
      for (let j = 2; j < table.length; j++) {
        const offset = Math.floor(table[j]! / out.divisor);
        out.logtOffsets[j - 2] = Number.isFinite(offset) ? offset : -2147483648;
      }
      break;
    }
  }
}

/**
 * Perturbation as in the deep program of ./shader.ts (delta = w * 2^k with an exponent per pixel,
 * fast steps in plain float32, general steps with every term as float * 2^int, Zhuoran rebasing),
 * for delta' = F(Z + delta) - F(Z) + delta_c:
 *
 * - With A = fold(Z) and a = fold(Z + delta) - fold(Z): (A + a)^P - A^P = a * S, S the quotient
 *   sum_j (A + a)^j A^(P-1-j), free of the cancellation of the difference. Without fold, a = delta.
 * - fold: a is computed per component in units of 2^k by cases (foldDiff), which needs each reference
 *   component in those units even where float32 has no range for it: orbit entries carry an exponent
 *   per component (src/math/orbit.ts FamilyOrbit).
 * - Mandelbrot type: delta_c = the pixel's offset from the reference point. Start at Z_0 = 0 with
 *   delta_0 = 0, or at reference entry Z_1 = C with delta_0 = delta_c for startAtC. Julia:
 *   delta_0 = that offset, delta_c = 0, and rebasing moves to the critical orbit of c (Z_0 = 0),
 *   stored after the reference orbit.
 * - The reference is float32 per component (no hi + lo pair): the step's errors are those of float32
 *   arithmetic on delta.
 */
export function deepFamilyFragmentShader(config: DeepConfig): string {
  return `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
${COMMON}
${VALUE_COLORS}
uniform int uIterations;
uniform bool uStartAtC;
uniform bool uTestAfter;
uniform int uIndexMode;
uniform float uIndexDivisor;
uniform int uLogtOffsets[5];
// Plane ranges (x_max - x_min, y_max - y_min) = uSpan * 2^uSpanExp.
uniform vec2 uSpan;
uniform int uSpanExp;
// (uv origin - reference point) / 2^uSpanExp; the uv origin is the plane center (flat) or the point
// seen at the screen center (sphere).
uniform vec2 uRefOffset;
// Sphere mode: offsets in u from the uv origin of the plane's right and left edges (longitude PI).
uniform vec2 uSeam;
// Reference point rounded to float, and the Julia constant (smooth coloring tail only).
uniform vec2 uRefPoint;
uniform vec2 uJuliaC;
// Orbits (src/math/orbit.ts FamilyOrbit), entry m at texel (m & ORBIT_MASK, m >> ORBIT_SHIFT): the
// reference orbit up to uOrbitLast, the orbit from 0 pixels rebase onto from uCritBase to uCritLast.
uniform sampler2D uOrbit;
uniform int uOrbitLast;
uniform int uCritBase;
uniform int uCritLast;
// The C compares |z|^2 against uBailout (or length(z) against 2 when ABS2).
uniform float uBailout;

const int P = ${config.power};
const bool BURN = ${config.burn};
const bool JULIA = ${config.julia};
const bool ABS2 = ${config.bailout === null};
// Fast steps need max(|Z.x|, |Z.y|) >= THETA (src/math/deepFormula.ts fastStepThreshold).
const float THETA = ${fastStepThreshold(config.power)};
const int ORBIT_SHIFT = 11;
const int ORBIT_MASK = 2047;
const int NONE = -1073741824;
// A reference component more than 2^FAR units of 2^k away from 0 cannot be crossed by delta (|w| <= 256).
const int FAR = 100;

// 2^e as a float, 0 below the normal range.
float pow2(int e) {
  return e < -126 ? 0.0 : intBitsToFloat((min(e, 127) + 127) << 23);
}

// e with |x| in [2^e, 2^(e+1)), for a normal float x.
int exponentOf(float x) {
  return ((floatBitsToInt(x) >> 23) & 255) - 127;
}

vec2 cmul(vec2 a, vec2 b) {
  return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

// Both loops take the first step unconditionally. Only testAfter tests and can stop on the last
// step, and it stops on > (equality does not escape) without counting that step.
bool endLoop(int steps, vec2 z, out bool escaped) {
  float mag2 = dot(z, z);
  float mag = ABS2 ? sqrt(mag2) : mag2;
  float bound = ABS2 ? 2.0 : uBailout;
  escaped = steps != 0 && (uTestAfter ? mag > bound : !(mag < bound));
  return escaped || steps == uIterations;
}

// sum_{j=0}^{P-1} b^j a^(P-1-j) = (b^P - a^P) / (b - a), as s_1 = 1, s_(n+1) = b s_n + a^n.
vec2 quotient(vec2 a, vec2 b) {
  vec2 s = a + b;
  vec2 an = a;
  for (int n = 2; n < P; n++) {
    an = cmul(an, a);
    s = cmul(b, s) + an;
  }
  return s;
}

// |zk + d| - |zk| for one component, zk and d in the same units: d with the sign of zk while zk + d
// keeps that sign, -d - 2 zk (sign of zk) once it crossed 0. No cancellation of two large values.
float foldDiff(float zk, float d) {
  float s = zk + d;
  if (zk > 0.0) return s >= 0.0 ? d : -d - 2.0 * zk;
  if (zk < 0.0) return s <= 0.0 ? -d : d + 2.0 * zk;
  return abs(d);
}

// delta = w * 2^k; sk = 2^k, dk = 2^(uSpanExp - k); fast: delta_c is within 2^30 of delta (always for Julia).
vec2 w;
int k;
float sk;
float dk;
bool fast;

// Brings max(|w.x|, |w.y|) into [1, 2) by moving powers of two into k.
void renormalize() {
  float largest = max(abs(w.x), abs(w.y));
  if (largest == 0.0) {
    k = uSpanExp;
  } else {
    int e = exponentOf(largest);
    w *= pow2(-e);
    k += e;
  }
  sk = pow2(k);
  dk = pow2(uSpanExp - k);
  fast = JULIA || uSpanExp - k <= 30;
}

// c of the smooth coloring tail.
vec2 tailC;

// fold(z)^P + c in plain floats: the iteration continued past the escape, for the smooth count.
vec2 iterateTail(vec2 z) {
  if (BURN) z = abs(z);
  vec2 p = z;
  for (int n = 1; n < P; n++) p = cmul(p, z);
  return p + tailC;
}

// toPaletteIndex: negative, nonfinite and int-overflow indices give 0; high indices give maxIter.
// Add the integral part of the correction without rounding the integer count to a float.
int correctedIndex(int i, int offset) {
  if (offset > 0 && i > 2147483647 - offset) return 0;
  return clamp(i + offset, 0, uIterations);
}

int paletteIndex(int i, vec2 z, int exponent) {
  if (uIndexMode == ${FAMILY_INDEX.iter}) return i;
  if (uIndexMode == ${FAMILY_INDEX.logt}) {
    if (isnan(uIndexDivisor)) return 0;
    vec2 full = z * pow2(exponent);
    float k = dot(full, full) * 1000.0;
    if (!(k >= 0.0 && k < 6001.0)) return i;
    int bucket = int(k) / 1000;
    return bucket < 2 ? 0 : correctedIndex(i, uLogtOffsets[bucket - 2]);
  }
  float offset;
  if (uIndexMode == ${FAMILY_INDEX.logLogI}) {
    if (i <= 1) return 0; // log(log(0)) is NaN; log(log(1)) is -Infinity.
    offset = log(log(float(i))) / uIndexDivisor;
  } else {
    float mag2 = dot(z, z);
    if (!(mag2 > 0.0)) return 0;
    float logMag;
    if (isinf(mag2)) {
      // Take the log in scaled units when the square would overflow.
      float scale = max(abs(z.x), abs(z.y));
      z /= scale;
      logMag = log(dot(z, z)) + 2.0 * log(scale);
    } else {
      logMag = log(mag2);
    }
    logMag += float(exponent) * 1.3862943611198906;
    // The C squares in double before taking either logarithm; an infinite square gives index 0.
    if (logMag >= ${Math.log(Number.MAX_VALUE)}) return 0;
    if (uIndexMode == ${FAMILY_INDEX.abs}) logMag *= 0.5;
    if (!(logMag > 0.0)) return 0;
    offset = 1.0 - log(logMag) / uIndexDivisor;
  }
  offset = floor(offset);
  return offset > -2147483648.0 && offset < 2147483648.0 ? correctedIndex(i, int(offset)) : 0;
}

vec4 countColor(int i, vec2 z, int exponent, vec2 dc) {
  int m = i < uIterations ? paletteIndex(i, z, exponent) : uIterations;
  if (uPalette == ${PALETTE_INDEX.fractol}) return fractolColor(m);
  float count = float(m);
  if (m < uIterations && uSmooth && uPalette != 0) {
    tailC = JULIA ? uJuliaC : uRefPoint + dc * pow2(uSpanExp);
    z *= pow2(exponent);
    // Continue to |z| >= 2^8 while z^P and its squared norm fit in a float. Narrow C
    // bailouts can stop an orbit that is not truly escaping; keep the integer value if it returns.
    float mag2 = dot(z, z);
    int extra = 0;
    for (int j = 0; j < 8 && mag2 > 1.0 && mag2 < 65536.0 && float(P) * log2(mag2) < 200.0; j++) {
      z = iterateTail(z);
      mag2 = dot(z, z);
      ++extra;
    }
    if (mag2 > 1.0 && !isinf(mag2)) count += float(extra) + 1.0 - log(0.5 * log2(mag2)) / log(float(P));
  }
  return appCountColor(m, uIterations, count);
}

void main() {
  vec2 screen = gl_FragCoord.xy * uInvResolution;
  // Offset in (u, v) of the plane image from the uv origin (see uRefOffset).
  vec2 uv;
  if (uFlat) {
    uv = vec2(screen.x - 0.5, 0.5 - screen.y);
  } else {
    vec2 angles = sphereAngles(screen);
    uv = vec2(angles.x / (2.0 * PI), -angles.y / PI);
    // Across the seam: back into the plane's longitudes (-PI, PI].
    if (uv.x > uSeam.x) uv.x -= 1.0;
    else if (uv.x <= uSeam.y) uv.x += 1.0;
  }
  // The pixel minus the reference point, / 2^uSpanExp.
  vec2 dc = uRefOffset + uSpan * uv;

  int steps = 0;
  bool startsAtC = !JULIA && uStartAtC;
  int m = startsAtC ? 1 : 0;
  int last = uOrbitLast;
  w = JULIA || startsAtC ? dc : vec2(0.0);
  k = uSpanExp;
  renormalize();
  vec2 z = vec2(0.0);
  int exponent = 0;
  bool escaped = false;
  while (steps < uIterations || uTestAfter) {
    // Z_m = t.xy * 2^ez per component.
    vec4 t = texelFetch(uOrbit, ivec2(m & ORBIT_MASK, m >> ORBIT_SHIFT), 0);
    ivec2 ez = ivec2(t.zw);
    vec2 zf = t.xy * vec2(pow2(ez.x), pow2(ez.y));
    // Keep an outside initial seed's mandatory first step, and exceptionally large deltas,
    // in scaled arithmetic. Subsequent in-range steps use the fast path.
    if (fast && k < 120 && (steps != 0 || !(JULIA || startsAtC)) && max(abs(zf.x), abs(zf.y)) >= THETA) {
      // Fast step: float32 on w with 2^k and 2^(uSpanExp - k) as factors (those flushed to zero
      // leave terms below 2^-56 of the result).
      vec2 delta = w * sk;
      z = zf + delta;
      exponent = 0;
      if (endLoop(steps, z, escaped)) break;
      if (dot(z, z) < dot(delta, delta) || m >= last) {
        // Rebase; the step from Z_0 = 0 is a general one (next pass).
        w = z;
        k = 0;
        m = uCritBase;
        last = uCritLast;
        renormalize();
        continue;
      }
      vec2 u = w;
      vec2 ref = zf;
      if (BURN) {
        vec2 zk = t.xy * vec2(pow2(min(ez.x - k, FAR)), pow2(min(ez.y - k, FAR)));
        u = vec2(foldDiff(zk.x, w.x), foldDiff(zk.y, w.y));
        ref = abs(zf);
      }
      w = cmul(u, quotient(ref, ref + u * sk));
      if (!JULIA) w += dk * dc;
      ++m;
      ++steps;
      float largest = max(abs(w.x), abs(w.y));
      if (largest > 256.0 || largest < 0.00390625) renormalize();
      continue;
    }

    // General step, every quantity as float * 2^int. ex, ey, r: binary exponents of Z's components
    // and of the larger of Z and delta (NONE for 0).
    int ex = t.x == 0.0 ? NONE : ez.x + exponentOf(t.x);
    int ey = t.y == 0.0 ? NONE : ez.y + exponentOf(t.y);
    int r = max(max(ex, ey), w == vec2(0.0) ? NONE : k + exponentOf(max(abs(w.x), abs(w.y))));
    bool rebase = m >= last;
    if (r != NONE) {
      // z = zr * 2^r, |zr| < 2.
      r += 1;
      vec2 dr = w * pow2(k - r);
      vec2 zr = t.xy * vec2(pow2(ez.x - r), pow2(ez.y - r)) + dr;
      z = zr;
      exponent = r;
      if (endLoop(steps, zr * pow2(r), escaped)) break;
      rebase = rebase || dot(zr, zr) < dot(dr, dr);
      if (rebase) {
        w = zr;
        k = r;
      }
    }
    if (steps == uIterations) break;
    if (rebase) {
      m = uCritBase;
      last = uCritLast;
      t = vec4(0.0);
      ez = ivec2(0);
      ex = NONE;
      ey = NONE;
      renormalize();
    }
    // a = u * 2^k.
    vec2 u = w;
    if (BURN) {
      vec2 zk = t.xy * vec2(pow2(min(ez.x - k, FAR)), pow2(min(ez.y - k, FAR)));
      u = vec2(foldDiff(zk.x, w.x), foldDiff(zk.y, w.y));
    }
    // delta' = a * S + delta_c, S from fold(Z) and fold(z) at the scale 2^s of the larger:
    // S = quotient * 2^(s (P - 1)), each term with its own exponent.
    int e1 = NONE;
    vec2 product = vec2(0.0);
    if (u != vec2(0.0)) {
      int s = max(max(ex, ey), k + exponentOf(max(abs(u.x), abs(u.y)))) + 1;
      vec2 ref = t.xy * vec2(pow2(ez.x - s), pow2(ez.y - s));
      if (BURN) ref = abs(ref);
      product = cmul(u, quotient(ref, ref + u * pow2(k - s)));
      if (product != vec2(0.0)) e1 = k + s * (P - 1);
    }
    int e3 = JULIA || dc == vec2(0.0) ? NONE : uSpanExp;
    int e = max(e1, e3);
    if (e == NONE) {
      w = vec2(0.0);
    } else {
      w = product * pow2(e1 - e) + dc * pow2(e3 - e);
      k = e;
    }
    ++m;
    ++steps;
    renormalize();
  }
  outColor = countColor(steps - (escaped && uTestAfter ? 1 : 0), z, exponent, dc);
}
`;
}
