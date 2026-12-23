import { BAILOUT_LOG2, BAILOUT_SQ } from '../../math/constants';

export const ORBIT_TEX_WIDTH = 4096;

export const HEADER = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
#define ACTIVE 0u
#define ESCAPED 1u
#define INTERIOR 2u
const float B2 = ${BAILOUT_SQ.toFixed(1)};
const float LOG2B = ${BAILOUT_LOG2.toFixed(1)};
const float LN2 = 0.6931471805599453;
const float TAU = 6.283185307179586;
`;

export const COMPLEX = /* glsl */ `
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }

/* Exact power of two built from the exponent bits; 0 below the normal range. */
float exp2i(int k) { return k < -126 ? 0.0 : intBitsToFloat((min(k, 127) + 127) << 23); }

/* Floor of the binary exponent of a normal positive float. */
int exponent(float v) { return ((floatBitsToInt(v) >> 23) & 255) - 127; }

/* The exponent in the lower 24 bits of a word of pixel state. */
int unpackExponent(uint word) { return int(word << 8u) >> 8; }
`;

/** One triangle that covers the viewport. */
export const FULLSCREEN_VERT = /* glsl */ `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Least distance estimate a sample can hold, log2 px, and steps per doubling. */
export const DE_MIN = -12;
export const DE_STEP = 32;

/**
 * Sample record, two 32-bit words per point:
 *   x  iteration count n, or one of the two markers below
 *   y  fraction of the smooth count (12 bits) | log2 distance estimate (10) | field angle (10)
 */
export const RECORD = /* glsl */ `
const uint N_INTERIOR = 0xffffffffu;
const uint N_UNRESOLVED = 0xfffffffeu;
const float DE_MIN = ${DE_MIN.toFixed(1)};
const float DE_STEP = ${DE_STEP.toFixed(1)};
uint packSample(float fraction, float logDE, float angle) {
  uint a = uint(clamp(fraction, 0.0, 0.9998) * 4096.0);
  uint b = uint(clamp((logDE - DE_MIN) * DE_STEP + 0.5, 0.0, 1023.0));
  uint c = uint(fract(angle / TAU) * 1023.99);
  return (a << 20) | (b << 10) | c;
}
`;
