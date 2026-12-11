// GLSL ES 3.0 sources of the single draw: one fullscreen triangle, every pixel computed in the
// fragment shader. `pixelToComplex` and `calculateFractalColor` are literal ports of
// src/math/fractal.ts and must stay in step with it.

/** Fullscreen triangle from gl_VertexID: (-1,-1), (3,-1), (-1,3). No vertex buffer. */
export const VERTEX_SHADER = `#version 300 es
void main() {
  vec2 position = vec2(float((gl_VertexID & 1) << 2), float((gl_VertexID & 2) << 1)) - 1.0;
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER = `#version 300 es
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
// true: the original 2D display; false: the image on the inside of the unit sphere.
uniform bool uFlat;
// 1 / drawing-buffer size in pixels.
uniform vec2 uInvResolution;
// Columns: right * aspect * tan(fov/2), up * tan(fov/2), forward. World ray = uRay * (nx, ny, 1).
uniform mat3 uRay;
// Eye position and |eye|^2 - 1 (computed in double on the CPU).
uniform vec3 uEye;
uniform float uEyeC;

out vec4 outColor;

const float PI = 3.141592653589793;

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

void main() {
  // Pixel center in [0, 1], y up.
  vec2 screen = gl_FragCoord.xy * uInvResolution;
  vec2 pixel;
  if (uFlat) {
    pixel = vec2(screen.x * uPlane.width, (1.0 - screen.y) * uPlane.height);
  } else {
    vec3 dir = normalize(uRay * vec3(screen * 2.0 - 1.0, 1.0));
    // Exit point of the ray from the eye through the unit sphere (src/render/camera.ts unitSphereExit).
    float b = dot(uEye, dir);
    float q = sqrt(b * b - uEyeC);
    float s = b <= 0.0 ? q - b : -uEyeC / (b + q);
    vec3 hit = uEye + s * dir;
    float lon = atan(hit.x, -hit.z);
    float lat = asin(clamp(hit.y, -1.0, 1.0));
    pixel = vec2((lon / (2.0 * PI) + 0.5) * uPlane.width, (0.5 - lat / PI) * uPlane.height);
  }
  vec2 c = pixelToComplex(uPlane, pixel.x, pixel.y);
  float t = calculateFractalColor(c.x, c.y, uPlane.iterations);
  // main.cpp: static_cast<Uint8>(std::min(255.0, std::max(0.0, t * 255.0))), a truncation to a byte.
  outColor = vec4(vec3(floor(clamp(t * 255.0, 0.0, 255.0)) / 255.0), 1.0);
}
`;
