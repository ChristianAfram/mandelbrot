import { COMPLEX, HEADER, RECORD } from './common';
import { MAX_SLOTS } from './iterate';

/** Copies quads from the iteration atlas into another atlas. */
export const COPY_VERT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform ivec4 uCopy[${MAX_SLOTS}];   /* source origin, destination origin */
uniform ivec4 uInfo[${MAX_SLOTS}];
uniform vec2 uTarget;
uniform vec2 uSize;
flat out ivec4 vCopy;
flat out ivec4 vInfo;
void main() {
  vCopy = uCopy[gl_InstanceID];
  vInfo = uInfo[gl_InstanceID];
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  gl_Position = vec4((vec2(vCopy.zw) + corner * uSize) / uTarget * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Iteration state → permanent sample record. */
const FINALIZE = HEADER + COMPLEX + RECORD + /* glsl */ `
uniform usampler2D uS0;
uniform usampler2D uS1;
layout(location = 0) out uvec4 o;
uvec4 finalize(ivec2 p) {
  uvec4 s1 = texelFetch(uS1, p, 0);
  uint status = s1.z >> 28;
  if (status == ESCAPED) {
    vec4 s0 = uintBitsToFloat(texelFetch(uS0, p, 0));
    float logR = 0.5 * log2(dot(s0.xy, s0.xy));
    float peakD = max(max(abs(s0.z), abs(s0.w)), 1e-30);
    vec2 D = s0.zw / peakD;
    float logD = float(unpackExponent(s1.x)) + log2(peakD) + 0.5 * log2(dot(D, D));
    float logDE = logR + log2(logR * LN2) - logD;
    vec2 g = cmul(s0.xy / exp2(logR), vec2(D.x, -D.y));     /* direction of the field z / z' */
    return uvec4(s1.y, packSample(1.0 - log2(logR / LOG2B), logDE, atan(g.y, g.x)), 0u, 0u);
  }
  if (status == INTERIOR) {
    /* Mean log2 of the multiplier per iteration: 0 on the edge, −∞ at a nucleus. */
    return uvec4(N_INTERIOR, floatBitsToUint(uintBitsToFloat(s1.w) / float(max(1u, s1.y))), 0u, 0u);
  }
  return uvec4(N_UNRESOLVED, s1.y, 0u, 0u);
}
`;

/** Whole tiles: a quad each. */
export const FINALIZE_FRAG = FINALIZE + /* glsl */ `
flat in ivec4 vCopy;
flat in ivec4 vInfo;
void main() { o = finalize(ivec2(gl_FragCoord.xy) - vCopy.zw + vCopy.xy); }`;

// ---------------------------------------------------------------------------
// Stragglers. The last few pixels of a tile take most of the time, and scattered
// as they are they keep whole groups of GPU threads busy. They are packed into
// small dense blocks, which frees the tile's slot for new work.
// ---------------------------------------------------------------------------

/** Edge of a block of packed pixels. */
export const BLOCK = 64;

/** One bit per pixel that is still open; an output texel covers 16×8 pixels. */
export const MASK_FRAG = HEADER + /* glsl */ `
uniform usampler2D uS1;
flat in ivec4 vCopy;
flat in ivec4 vInfo;
layout(location = 0) out uvec4 o;
void main() {
  ivec2 base = vCopy.xy + (ivec2(gl_FragCoord.xy) - vCopy.zw) * ivec2(16, 8);
  uvec4 bits = uvec4(0u);
  for (int j = 0; j < 8; j++) {
    uint row = 0u;
    for (int i = 0; i < 16; i++) row |= (texelFetch(uS1, base + ivec2(i, j), 0).z >> 28) == ACTIVE ? 1u << i : 0u;
    bits[j >> 1] |= row << ((j & 1) * 16);
  }
  o = bits;
}`;

/** Move the state of the listed pixels into a block. */
export const GATHER_FRAG = HEADER + /* glsl */ `
uniform usampler2D uS0;
uniform usampler2D uS1;
uniform usampler2D uWhere;     /* per packed pixel: texel within the tile, position within the source */
uniform int uPool;
flat in ivec4 vCopy;           /* source origin, block origin */
flat in ivec4 vInfo;           /* x: number of pixels */
layout(location = 0) out uvec4 o0;
layout(location = 1) out uvec4 o1;
void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  ivec2 q = here - vCopy.zw;
  if (q.y * ${BLOCK} + q.x >= vInfo.x) {
    o0 = uvec4(0u);
    o1 = uvec4(0u, 0u, INTERIOR << 28, 0u);
    return;
  }
  ivec2 from = vCopy.xy + ivec2(texelFetch(uWhere, here - ivec2(0, uPool), 0).zw);
  o0 = texelFetch(uS0, from, 0);
  o1 = texelFetch(uS1, from, 0);
}`;

/** Packed pixels return to their tile as points. */
export const SCATTER_VERT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uWhere;
uniform int uPool;
uniform ivec4 uSpot;           /* block origin, tile origin in the sample atlas */
uniform vec2 uTarget;
flat out ivec2 vFrom;
void main() {
  vFrom = uSpot.xy + ivec2(gl_VertexID % ${BLOCK}, gl_VertexID / ${BLOCK});
  ivec2 at = uSpot.zw + ivec2(texelFetch(uWhere, vFrom - ivec2(0, uPool), 0).xy);
  gl_Position = vec4((vec2(at) + 0.5) / uTarget * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
}`;

export const SCATTER_FRAG = FINALIZE + /* glsl */ `
flat in ivec2 vFrom;
void main() { o = finalize(vFrom); }`;

/** Cells per tile edge in the CPU-visible summary. */
export const CELLS = 16;

/**
 * Condense each slot into 16×16 cells for the CPU:
 *   r  pending | exhausted << 9 | interior << 18 | late << 27
 *   g  largest escape count          b  smallest escape count
 *   a  index of the largest (8 bits) | mean log2 DE (12) | minimum log2 DE (12)
 */
export const REDUCE_FRAG = HEADER + COMPLEX + /* glsl */ `
uniform usampler2D uS0;
uniform usampler2D uS1;
uniform int uCell;
flat in ivec4 vCopy;     /* slot origin, output origin */
flat in ivec4 vInfo;     /* x: escapes beyond this count are "late", y: iteration limit */
layout(location = 0) out uvec4 o;
uint pack12(float v) { return uint(clamp((v + 16.0) * 102.4, 0.0, 4095.0)); }
void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy) - vCopy.zw;
  ivec2 base = vCopy.xy + cell * uCell;
  uint pending = 0u, exhausted = 0u, late = 0u, interior = 0u, hi = 0u, lo = 0xffffffffu;
  int at = 0;
  float sum = 0.0, least = 1e9, count = 0.0;
  for (int j = 0; j < uCell; j++) {
    for (int i = 0; i < uCell; i++) {
      ivec2 p = base + ivec2(i, j);
      uvec4 s1 = texelFetch(uS1, p, 0);
      uint status = s1.z >> 28;
      if (status == ESCAPED) {
        vec4 s0 = uintBitsToFloat(texelFetch(uS0, p, 0));
        float logR = 0.5 * log2(dot(s0.xy, s0.xy));
        float logD = float(unpackExponent(s1.x)) + log2(max(max(abs(s0.z), abs(s0.w)), 1e-30));
        float de = logR + log2(logR * LN2) - logD;
        sum += de;
        least = min(least, de);
        count += 1.0;
        if (s1.y > hi) { hi = s1.y; at = j * uCell + i; }
        lo = min(lo, s1.y);
        if (int(s1.y) > vInfo.x) late++;
      } else if (status == INTERIOR) {
        interior++;
      } else {
        pending++;
        if (int(s1.y) >= vInfo.y) exhausted++;
      }
    }
  }
  float mean = count > 0.0 ? sum / count : 0.0;
  int q = max(1, uCell / 16);
  int ai = min(15, (at % uCell) / q), aj = min(15, (at / uCell) / q);
  o = uvec4(
    min(pending, 511u) | (min(exhausted, 511u) << 9) | (min(interior, 511u) << 18) | (min(late, 31u) << 27),
    hi, lo,
    uint(aj * 16 + ai) | (pack12(mean) << 8) | (pack12(count > 0.0 ? least : 0.0) << 20));
}`;
