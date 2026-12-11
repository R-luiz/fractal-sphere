import { COMMON, PALETTE_INDEX, VALUE_COLORS } from './shader';

// The workers already projected each sample into drawing-buffer coordinates (row 0 = bottom).
// Each texel of a coarse pass holds a sample for its entire step-by-step block of screen pixels.
export const VALUE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
${COMMON}
${VALUE_COLORS}
uniform sampler2D uValues;
uniform int uStep;
uniform int uIterations;
uniform bool uKoch;

void main() {
  int m = int(texelFetch(uValues, ivec2(gl_FragCoord.xy) / uStep, 0).r);
  if (uKoch) outColor = vec4(vec3(float(m)), 1.0);
  else if (uPalette == ${PALETTE_INDEX.fractol}) outColor = fractolColor(m);
  else outColor = appCountColor(m, uIterations, float(m));
}
`;
