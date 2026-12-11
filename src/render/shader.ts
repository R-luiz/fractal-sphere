// GLSL ES 3.0 sources. Every frame is one fullscreen triangle, every pixel computed in the fragment
// shader, by one of two programs:
// - DIRECT: `pixelToComplex` and `calculateFractalColor` are literal float32 ports of src/math/fractal.ts
//   and must stay in step with it. Exact enough while a screen pixel spans many float32 steps of c.
// - DEEP: the same iteration, escape test and count, computed as a delta from a high-precision reference
//   orbit (src/math/orbit.ts) with a separate binary exponent, so the zoom depth has no limit.

/** Fullscreen triangle from gl_VertexID: (-1,-1), (3,-1), (-1,3). No vertex buffer. */
export const VERTEX_SHADER = `#version 300 es
void main() {
  vec2 position = vec2(float((gl_VertexID & 1) << 2), float((gl_VertexID & 2) << 1)) - 1.0;
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

/** Palette ids of AppState.coloring, in the order of the uPalette uniform. */
export const PALETTE_INDEX = { gray: 0, fire: 1, ocean: 2, rainbow: 3, twilight: 4, fractol: 5 } as const;

/** Escape radius of the smooth count: 2^8. The escape test that decides inside / outside stays |z| < 2. */
const SMOOTH_RADIUS_SQUARED = '65536.0';

// View rays and coloring, common to every program (the deep family programs of ./deepFamilyShader.ts too).
export const COMMON = `
// true: the original 2D display; false: the image on the inside of the unit sphere.
uniform bool uFlat;
// 1 / drawing-buffer size in pixels.
uniform vec2 uInvResolution;
// Columns: right * aspect * tan(fov/2), up * tan(fov/2), forward. World ray = uRay * (nx, ny, 1).
uniform mat3 uRay;
// Eye position and |eye|^2 - 1 (computed in double on the CPU).
uniform vec3 uEye;
uniform float uEyeC;
// Sphere mode: cos and sin of the longitude and of the latitude of the point seen at the screen
// center (computed in double on the CPU).
uniform vec4 uSphereFrame;
// 0: gray, the original; 1 fire, 2 ocean, 3 rainbow, 4 twilight (cyclic, see palette).
uniform int uPalette;
// Iterations per palette cycle, and phase in [0, 1).
uniform float uCycle;
uniform float uOffset;
// Fractional count (non-gray palettes only).
uniform bool uSmooth;

out vec4 outColor;

const float PI = 3.141592653589793;

// Sphere mode: longitude and latitude of the point of the unit sphere seen at this pixel, minus those
// of the point seen at the screen center. Each is the angle of a vector rotated by the center's angle,
// so atan works on small angles where the view is narrow and its error stays far below a pixel.
vec2 sphereAngles(vec2 screen) {
  vec3 dir = normalize(uRay * vec3(screen * 2.0 - 1.0, 1.0));
  // Exit point of the ray from the eye through the unit sphere (src/render/camera.ts unitSphereExit).
  float b = dot(uEye, dir);
  float q = sqrt(b * b - uEyeC);
  float s = b <= 0.0 ? q - b : -uEyeC / (b + q);
  vec3 hit = uEye + s * dir;
  // Longitude atan(x, -z) and latitude atan(y, |xz|), as in camera.ts directionToLonLat.
  float r = length(hit.xz);
  vec4 f = uSphereFrame;
  return vec2(atan(hit.x * f.x + hit.z * f.y, hit.x * f.y - hit.z * f.x), atan(hit.y * f.z - r * f.w, r * f.z + hit.y * f.w));
}

// Cyclic gradient through four colors, eased between them: cyclic(0) == cyclic(1).
vec3 cyclic(float t, vec3 k0, vec3 k1, vec3 k2, vec3 k3) {
  vec3 keys[4] = vec3[4](k0, k1, k2, k3);
  float x = fract(t) * 4.0;
  int i = min(int(x), 3);
  return mix(keys[i], keys[(i + 1) & 3], smoothstep(0.0, 1.0, x - float(i)));
}

vec3 palette(float t) {
  if (uPalette == 1) return cyclic(t, vec3(0.10, 0.01, 0.03), vec3(0.72, 0.10, 0.03), vec3(1.0, 0.55, 0.05), vec3(1.0, 0.93, 0.60));
  if (uPalette == 2) return cyclic(t, vec3(0.01, 0.05, 0.14), vec3(0.03, 0.27, 0.50), vec3(0.12, 0.66, 0.76), vec3(0.86, 0.97, 1.0));
  if (uPalette == 3) return 0.5 + 0.5 * cos(2.0 * PI * (t + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)));
  return cyclic(t, vec3(0.89, 0.85, 0.89), vec3(0.38, 0.47, 0.76), vec3(0.20, 0.08, 0.26), vec3(0.71, 0.33, 0.30));
}

// Color of a point that escaped after \`iterations\` with value z (|z| >= 2): palette(count / cycle + offset).
// Smooth: z is iterated on to radius 2^8 (c only matters there), then count = n + 1 - log2(log2 |z_n|),
// a fractional count in (iterations, iterations + 1] continuous across the integer bands.
vec3 escapeColor(int iterations, vec2 z, vec2 c) {
  float count = float(iterations);
  if (uSmooth) {
    for (int j = 0; j < 8 && dot(z, z) < ${SMOOTH_RADIUS_SQUARED}; j++) {
      z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
      count += 1.0;
    }
    count += 1.0 - log2(log2(length(z)));
  }
  return palette(count / uCycle + uOffset);
}

// main.cpp: static_cast<Uint8>(std::min(255.0, std::max(0.0, t * 255.0))), a truncation to a byte.
vec4 grayColor(float t) {
  return vec4(vec3(floor(clamp(t * 255.0, 0.0, 255.0)) / 255.0), 1.0);
}
`;

// Indexed drawing shared by the family and CPU value texture programs. Palette rows can wrap at
// MAX_TEXTURE_SIZE; only the last row can have padding.
export const VALUE_COLORS = `
uniform sampler2D uFractolPalette;

vec4 fractolColor(int m) {
  int width = textureSize(uFractolPalette, 0).x;
  return texelFetch(uFractolPalette, ivec2(m % width, m / width), 0);
}

vec4 appCountColor(int m, int iterations, float count) {
  if (m >= iterations) return vec4(0.0, 0.0, 0.0, 1.0);
  if (uPalette == 0) return grayColor(float(m) / float(iterations));
  return vec4(palette(count / uCycle + uOffset), 1.0);
}
`;

export const DIRECT_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

struct ComplexPlane {
  float xMin;
  float xMax;
  float yMin;
  float yMax;
  float width;
  float height;
  int iterations;
};

uniform ComplexPlane uPlane;
// Sphere mode: longitude and latitude of the point seen at the screen center.
uniform vec2 uLonLat0;
${COMMON}
// ComplexPlane::pixelToComplex. Returns (real, imag).
vec2 pixelToComplex(ComplexPlane plane, float px, float py) {
  float real = plane.xMin + (plane.xMax - plane.xMin) * px / plane.width;
  float imag = plane.yMin + (plane.yMax - plane.yMin) * py / plane.height;
  return vec2(real, imag);
}

// calculateFractalColor. Gray level used for r, g and b (0 inside the set).
float calculateFractalColor(float cRe, float cIm, int maxIterations) {
  float zRe = 0.0;
  float zIm = 0.0;
  int iterations = 0;

  while (length(vec2(zRe, zIm)) < 2.0 && iterations < maxIterations) {
    float re = zRe * zRe - zIm * zIm + cRe;
    zIm = 2.0 * zRe * zIm + cIm;
    zRe = re;
    ++iterations;
  }

  if (iterations == maxIterations) return 0.0;
  return float(iterations) / float(maxIterations);
}

// The loop of calculateFractalColor, returning the integer count and the last z for the palettes.
int escapeCount(float cRe, float cIm, int maxIterations, out vec2 z) {
  float zRe = 0.0;
  float zIm = 0.0;
  int iterations = 0;

  while (length(vec2(zRe, zIm)) < 2.0 && iterations < maxIterations) {
    float re = zRe * zRe - zIm * zIm + cRe;
    zIm = 2.0 * zRe * zIm + cIm;
    zRe = re;
    ++iterations;
  }

  z = vec2(zRe, zIm);
  return iterations;
}

void main() {
  // Pixel center in [0, 1], y up.
  vec2 screen = gl_FragCoord.xy * uInvResolution;
  vec2 pixel;
  if (uFlat) {
    pixel = vec2(screen.x * uPlane.width, (1.0 - screen.y) * uPlane.height);
  } else {
    // Longitude in (-PI, PI] and latitude of the point seen.
    vec2 lonLat = uLonLat0 + sphereAngles(screen);
    if (lonLat.x > PI) lonLat.x -= 2.0 * PI;
    else if (lonLat.x <= -PI) lonLat.x += 2.0 * PI;
    pixel = vec2((lonLat.x / (2.0 * PI) + 0.5) * uPlane.width, (0.5 - lonLat.y / PI) * uPlane.height);
  }
  vec2 c = pixelToComplex(uPlane, pixel.x, pixel.y);
  if (uPalette == 0) {
    outColor = grayColor(calculateFractalColor(c.x, c.y, uPlane.iterations));
    return;
  }
  vec2 z;
  int iterations = escapeCount(c.x, c.y, uPlane.iterations, z);
  outColor = iterations >= uPlane.iterations ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(escapeColor(iterations, z, c), 1.0);
}
`;

/**
 * Perturbation: z_n = Z_m + delta, with Z the reference orbit of the point C and delta the pixel's
 * offset from it, iterated as delta' = 2 Z_m delta + delta^2 + delta_c (exactly z' = z^2 + c).
 *
 * - Range: delta = w * 2^k with an int exponent k per pixel and w renormalized to about 1, and
 *   delta_c = dc * 2^uSpanExp, so no float32 exponent limit applies at any depth.
 * - Fast step (almost every iteration): float32 arithmetic on w with 2^k and 2^(uSpanExp - k) as
 *   float factors; the terms those factors flush to zero are then below 2^-54 of the result. It needs
 *   |Z_m| >= 2^-60 and delta not far below delta_c; otherwise the general step adds the three terms
 *   as float + exponent.
 * - Reference precision: Z_m is stored as hi + lo float32 pairs (about 48 bits); 2 Z delta uses both,
 *   and z = hi + (lo + delta) keeps the bits delta adds below hi. Entries with |Z| < 2^-60 are stored
 *   as mantissa + exponent (src/math/orbit.ts).
 * - Rebasing (Zhuoran): when |z| < |delta|, or when the orbit runs out, delta takes the value z and
 *   the reference restarts at Z_0 = 0. This keeps one reference enough for every pixel.
 * - Escape test |z| < 2 on the full value and integer count: the original's, unchanged.
 */
export const DEEP_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
${COMMON}
uniform int uIterations;
// Plane ranges (x_max - x_min, y_max - y_min) = uSpan * 2^uSpanExp.
uniform vec2 uSpan;
uniform int uSpanExp;
// (uv origin - reference point) / 2^uSpanExp; the uv origin is the plane center (flat) or the point
// seen at the screen center (sphere).
uniform vec2 uRefOffset;
// Sphere mode: offsets in u from the uv origin of the plane's right and left edges (longitude PI).
uniform vec2 uSeam;
// Reference point rounded to float (smooth coloring tail only).
uniform vec2 uRefPoint;
// Reference orbit, entry m at texel (m & ORBIT_MASK, m >> ORBIT_SHIFT); last entry uOrbitLast.
uniform sampler2D uOrbit;
uniform int uOrbitLast;

const int ORBIT_SHIFT = 11;
const int ORBIT_MASK = 2047;
// Entries whose 4th component exceeds this are (mantissa, exponent) pairs (ORBIT_TINY_MARK = 2^100).
const float TINY = 1e29;
const int NONE = -1073741824;

// 2^e as a float, 0 below the normal range.
float pow2(int e) {
  return e < -126 ? 0.0 : intBitsToFloat((min(e, 127) + 127) << 23);
}

vec2 cmul(vec2 a, vec2 b) {
  return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

vec2 csq(vec2 a) {
  return vec2(a.x * a.x - a.y * a.y, 2.0 * a.x * a.y);
}

// delta = w * 2^k; sk = 2^k, dk = 2^(uSpanExp - k); fast: the fast step is exact at this scale.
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
    int e = (floatBitsToInt(largest) >> 23) - 127;
    w *= pow2(-e);
    k += e;
  }
  sk = pow2(k);
  dk = pow2(uSpanExp - k);
  fast = uSpanExp - k <= 30;
}

void main() {
  vec2 screen = gl_FragCoord.xy * uInvResolution;
  // Offset in (u, v) of the plane image from the uv origin (see uRefOffset), without the cancellation
  // of going through u and v.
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
  // delta_c = c - C = dc * 2^uSpanExp.
  vec2 dc = uRefOffset + uSpan * uv;

  int iterations = 0;
  int m = 0;
  w = vec2(0.0);
  k = uSpanExp;
  renormalize();
  vec2 z = vec2(0.0);
  bool escaped = false;
  while (iterations < uIterations) {
    vec4 t = texelFetch(uOrbit, ivec2(m & ORBIT_MASK, m >> ORBIT_SHIFT), 0);
    if (fast && t.w < TINY) {
      vec2 delta = w * sk;
      z = t.xy + (t.zw + delta);
      if (length(z) >= 2.0) {
        escaped = true;
        break;
      }
      if (dot(z, z) < dot(delta, delta) || m >= uOrbitLast) {
        // Rebase; the step from Z_0 = 0 is a general one (next pass).
        w = z;
        k = 0;
        m = 0;
        renormalize();
        continue;
      }
      w = 2.0 * (cmul(t.xy, w) + cmul(t.zw, w)) + sk * csq(w) + dk * dc;
      ++m;
      ++iterations;
      float largest = max(abs(w.x), abs(w.y));
      if (largest > 256.0 || largest < 0.00390625) renormalize();
      continue;
    }

    // General step, every quantity as float * 2^int. Z_m = zm * 2^ez.
    vec2 zm = t.xy;
    int ez = t.w < TINY ? 0 : int(t.z);
    // z = zf * 2^r.
    int r = zm == vec2(0.0) ? k : (w == vec2(0.0) ? ez : max(ez, k));
    vec2 zf = zm * pow2(ez - r) + w * pow2(k - r);
    if (r >= -10) {
      z = zf * pow2(r);
      if (length(z) >= 2.0) {
        escaped = true;
        break;
      }
    }
    if (length(zf) < length(w) * pow2(k - r) || m >= uOrbitLast) {
      w = zf;
      k = r;
      m = 0;
      zm = vec2(0.0);
      renormalize();
    }
    // delta' = 2 Z delta + delta^2 + delta_c, each term with its own exponent.
    int e1 = zm == vec2(0.0) || w == vec2(0.0) ? NONE : ez + k + 1;
    int e2 = w == vec2(0.0) ? NONE : 2 * k;
    int e3 = dc == vec2(0.0) ? NONE : uSpanExp;
    int e = max(e1, max(e2, e3));
    if (e == NONE) {
      w = vec2(0.0);
    } else {
      w = cmul(zm, w) * pow2(e1 - e) + csq(w) * pow2(e2 - e) + dc * pow2(e3 - e);
      k = e;
    }
    ++m;
    ++iterations;
    renormalize();
  }

  if (!escaped) {
    outColor = vec4(0.0, 0.0, 0.0, 1.0);
  } else if (uPalette == 0) {
    outColor = grayColor(float(iterations) / float(uIterations));
  } else {
    outColor = vec4(escapeColor(iterations, z, uRefPoint + dc * pow2(uSpanExp)), 1.0);
  }
}
`;
