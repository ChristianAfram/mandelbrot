import { BLA_MIN_LEVEL } from '../../math/constants';
import { COMPLEX, HEADER, ORBIT_TEX_WIDTH } from './common';

export const MAX_SLOTS = 32;

/**
 * Per-pixel state, resumable at any iteration:
 *   s0  w.xy, D.xy      δ = w·2^e and D = px·dz/dc share one exponent
 *   s1  e, n, status << 28 | m, log2 of the orbit multiplier
 */
export const ITERATE_VERT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform vec4 uA[${MAX_SLOTS}];
uniform ivec4 uB[${MAX_SLOTS}];
uniform vec4 uC[${MAX_SLOTS}];
uniform vec4 uD[${MAX_SLOTS}];
uniform vec4 uE[${MAX_SLOTS}];
uniform vec2 uAtlas;
flat out vec4 vA;       /* δc of the slot's first pixel (mantissa), pixel size (mantissa), log2 max|δc| */
flat out ivec4 vB;      /* exponent of δc, iteration limit (negative: first pass), slot origin */
flat out float vInterior;
flat out vec4 vC;       /* boundary of the main cardioid or period-2 disc: value, gradient, 1 if relevant */
flat out vec4 vD;       /* its terms of second order; width of the area in use */
flat out vec4 vE;       /* and of higher order; height of the area in use */
void main() {
  vA = uA[gl_InstanceID];
  vB = uB[gl_InstanceID];
  vC = uC[gl_InstanceID];
  vD = uD[gl_InstanceID];
  vE = uE[gl_InstanceID];
  /* Exterior orbits can shrink like n^-2 while passing a parabolic point. */
  vInterior = -(24.0 + 2.0 * log2(float(abs(vB.y)) + 1.0));
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vec2 p = (vec2(vB.zw) + corner * vec2(vD.w, vE.w)) / uAtlas;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * Membership is proven in one of two ways. Orbits inside a component converge to
 * an attracting cycle, so the multiplier along the orbit eventually collapses.
 * Close to the edge of a component that takes for ever; there the cycle itself is
 * found: when the orbit returns to where it has been p iterations ago, Newton's
 * method solves f^p(w) = w, and |λ| < 1 for the multiplier λ of that cycle proves
 * that the point belongs to the set. A hunt runs inside the ordinary loop, takes
 * its steps from the same budget, and leaves the state untouched if it fails.
 */
const IO = /* glsl */ `
uniform usampler2D uS0;
uniform usampler2D uS1;
uniform usampler2D uWhere;
uniform int uPool;        /* first row of the pool of packed pixels; −1 when whole tiles are drawn */
uniform int uSteps;
/* Newton correction g / (1 − λ) */
vec2 correction(vec2 g, vec2 lam) {
  vec2 q = vec2(1.0 - lam.x, -lam.y);
  return vec2(g.x * q.x + g.y * q.y, g.y * q.x - g.x * q.y) / max(dot(q, q), 1e-20);
}
/* Distance of |λ| from 1 that rounding cannot fake. */
float margin(int p) { return 1e-4 + 3e-7 * float(p); }
#define HUNTS 3           /* per pass */
#define NEWTON 14         /* most corrections per hunt */
flat in vec4 vA;
flat in ivec4 vB;
flat in float vInterior;
flat in vec4 vC;
flat in vec4 vD;
flat in vec4 vE;
layout(location = 0) out uvec4 o0;
layout(location = 1) out uvec4 o1;
/* Which texel of the tile is being worked on. */
ivec2 texel(ivec2 p) { return uPool < 0 ? p - vB.zw : ivec2(texelFetch(uWhere, p - ivec2(0, uPool), 0).xy); }
`;

/** Strategy 1 — plain float32 iteration, for magnifications where that is exact enough. */
export const ITERATE_DIRECT = HEADER + COMPLEX + IO + /* glsl */ `
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 c = vA.xy + vec2(texel(p)) * vA.z;
  float px = vA.z;
  int limit = abs(vB.y);
  vec2 z = vec2(0.0), D = vec2(0.0);
  int n = 0;
  float L = 0.0;
  uint status = ACTIVE;

  if (vB.y < 0) {
    /* The two largest components in closed form, with their exact multipliers. */
    vec2 q = c - vec2(0.25, 0.0);
    vec2 h = c + vec2(1.0, 0.0);
    float r = dot(q, q);
    if (r * (r + q.x) <= 0.25 * c.y * c.y) {
      vec2 w = vec2(1.0 - 4.0 * c.x, -4.0 * c.y);
      float m = length(w);
      vec2 root = vec2(sqrt(max(0.0, 0.5 * (m + w.x))) - 1.0, sqrt(max(0.0, 0.5 * (m - w.x))));
      status = INTERIOR;
      n = 1024;
      L = 512.0 * log2(max(dot(root, root), 1e-12));
    } else if (dot(h, h) <= 0.0625) {
      status = INTERIOR;
      n = 1024;
      L = 256.0 * log2(max(16.0 * dot(h, h), 1e-12));
    }
  } else {
    uvec4 s0 = texelFetch(uS0, p, 0);
    uvec4 s1 = texelFetch(uS1, p, 0);
    if ((s1.z >> 28) != ACTIVE) { o0 = s0; o1 = s1; return; }
    z = uintBitsToFloat(s0.xy);
    D = uintBitsToFloat(s0.zw);
    n = int(s1.y);
    L = uintBitsToFloat(s1.w);
  }

  if (status == ACTIVE) {
    float r2 = dot(z, z);
    /* Where the orbit was some iterations ago, for spotting a return. */
    vec2 anchor = z;
    int since = 0, window = max(128, n >> 2), hunts = HUNTS;
    float near = 1e-3;
    /* The hunt: period under test, iterations left in it, state to go back to. */
    int period = 0, left = 0, tries = 0;
    vec2 start = vec2(0.0), last = vec2(0.0), keepZ = vec2(0.0), keepD = vec2(0.0);

    for (int i = 0; i < uSteps; i++) {
      if (period == 0) {
        if (n >= limit) break;
        if (n > 0) L += 1.0 + 0.5 * log2(max(r2, 1e-37));
        D = 2.0 * cmul(z, D) + vec2(px, 0.0);
        z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
        n++;
        since++;
        r2 = dot(z, z);
        if (!(r2 <= B2)) { status = ESCAPED; break; }
        if (L < vInterior) { status = INTERIOR; break; }
        vec2 d = z - anchor;
        if (hunts > 0 && dot(d, d) < near && uSteps - i > 9 * since) {
          period = left = since;
          tries = 0;
          hunts--;
          keepZ = start = z;
          keepD = D;
          D = vec2(1.0, 0.0);
        } else if (since >= window) {
          anchor = z;
          since = 0;
          window *= 2;
        }
      } else {
        D = 2.0 * cmul(z, D);
        z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
        if (--left > 0) continue;
        float slack = 1.0 - length(D);
        bool settled = tries > 0 && distance(D, last) < 0.2 * abs(slack);
        if (settled && slack > margin(period)) { status = INTERIOR; break; }
        if (settled || tries >= NEWTON || !(dot(D, D) <= 4.0) || !(dot(z, z) <= 16.0)) {
          /* A repelling cycle or none at all. */
          z = anchor = keepZ;
          D = keepD;
          r2 = dot(z, z);
          since = period = 0;
          near *= 0.05;
        } else {
          tries++;
          last = D;
          z = start += correction(z - start, D);
          D = vec2(1.0, 0.0);
          left = period;
        }
      }
    }
    if (period > 0 && status == ACTIVE) { z = keepZ; D = keepD; }
  }
  o0 = floatBitsToUint(vec4(z, D));
  o1 = uvec4(0u, uint(n), status << 28, floatBitsToUint(L));
}`;

/**
 * Strategies 2 and 3 — perturbation around a high-precision reference orbit.
 *
 *   δ ← (2Z + δ)·δ + δc
 *
 * with rebasing (δ ← Z + δ, restart the reference) whenever the full value gets
 * smaller than the difference, which removes the classic perturbation glitches,
 * and with BLA jumps over 2^k iterations while δ² is negligible.
 *
 * With EXTENDED, δ carries an explicit integer exponent, so the reachable depth
 * is no longer bounded by the 8-bit exponent of a GPU float.
 */
export const iteratePerturbed = (extended: boolean): string => HEADER + COMPLEX + IO + /* glsl */ `
#define EXTENDED ${extended ? 1 : 0}
uniform sampler2D uOrbit;
uniform sampler2D uBla;
uniform int uLast;        /* index of the last orbit entry uploaded so far */
uniform bool uClosed;     /* the orbit really ends there (escape or full period) */
uniform int uTop;         /* highest BLA level that can exist; a uniform, so no compiler unrolls the search */

vec4 orbitAt(int m) { return texelFetch(uOrbit, ivec2(m & ${ORBIT_TEX_WIDTH - 1}, m >> 12), 0); }
vec4 blaAt(int texel) { return texelFetch(uBla, ivec2(texel & ${ORBIT_TEX_WIDTH - 1}, texel >> 12), 0); }
float peak(vec2 a, vec2 b) { return max(max(abs(a.x), abs(a.y)), max(abs(b.x), abs(b.y))); }

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int dcE = vB.x;
  int limit = abs(vB.y);
  vec2 dc = vA.xy + vec2(texel(p)) * vA.z;
  float px = vA.z;

  vec2 w = vec2(0.0), D = vec2(0.0);
  int e = dcE, n = 0, m = 0;
  float L = 0.0;
  if (vB.y > 0) {
    uvec4 s0 = texelFetch(uS0, p, 0);
    uvec4 s1 = texelFetch(uS1, p, 0);
    if ((s1.z >> 28) != ACTIVE) { o0 = s0; o1 = s1; return; }
    w = uintBitsToFloat(s0.xy);
    D = uintBitsToFloat(s0.zw);
    e = int(s1.x);
    n = int(s1.y);
    m = int(s1.z);
    L = uintBitsToFloat(s1.w);
  } else if (vC.w > 0.0) {
    /* The boundary function is a polynomial, so this is exact; the margin covers rounding. */
    vec2 k = vec2(p - vB.zw);
    float r = dot(k, k);
    if (vC.x + dot(vC.yz, k) + dot(vD.xyz, vec3(k.x * k.x, k.x * k.y, k.y * k.y)) + r * (dot(vE.xy, k) + vE.z * r) < -1e-3) {
      o0 = uvec4(0u);
      o1 = uvec4(0u, 1u, INTERIOR << 28, 0u);
      return;
    }
  }

  uint status = ACTIVE;
#if EXTENDED
  float s = exp2i(e);
  float q = exp2i(dcE - e);
  vec2 cs = dc * q;
  float ps = px * q;
  #define SCALE { s = exp2i(e); q = exp2i(dcE - e); cs = dc * q; ps = dpx * q; }
  #define RENORM(a) { int k = exponent(a); float r = exp2i(-k); w *= r; D *= r; e += k; SCALE }
#else
  /* The whole computation fits in the float range: fold the exponent away. */
  float unit = exp2i(dcE);
  dc *= unit;
  px *= unit;
#endif

  vec4 Z = orbitAt(m);

  /* Iterations until the limit, or until the end of the period under test. */
  int left = limit - n;
  /* Returns are looked for at rebasing, when the orbit is closest to zero and δ
     holds its full value, so nothing is lost to cancellation. */
  vec2 anchor = vec2(0.0);
  int anchorE = 0, anchorN = -1, anchorI = 0, window = max(64, n >> 2), hunts = HUNTS;
  float near = 4e-3;
  int period = 0, tries = 0;
  vec2 start = vec2(0.0), last = vec2(0.0), keepW = vec2(0.0), keepD = vec2(0.0);
  int startE = 0, keepE = 0, keepN = 0;
  float keepL = 0.0, dpx = px;
  #define SAVE { keepW = w; keepD = D; keepE = e; keepN = n; keepL = L; }
  #define RESTORE { w = keepW; D = keepD; e = keepE; n = keepN; L = keepL; m = 0; }

  for (int i = 0; i < uSteps; i++) {
    /* A closed orbit always rebases on its last entry, so waiting here can only
       mean that the rest of the orbit has not arrived from the worker yet. */
    if (left <= 0 || m >= uLast) break;

    bool jumped = false;
    if (m > 0 && ((m - 1) & ${(1 << BLA_MIN_LEVEL) - 1}) == 0) {
      int a = m - 1;
      float ld = 0.5 * log2(max(dot(w, w), 1e-37))
#if EXTENDED
        + float(e)
#endif
      ;
      int slot = -1, span = 0;
      vec4 t = vec4(0.0);
      for (int lev = ${BLA_MIN_LEVEL}; lev <= uTop; lev++) {
        int len = 1 << lev;
        if ((a & (len - 1)) != 0 || m + len > uLast || len > left) break;
        int sl = ((((a >> lev) << 1) + 1) << (lev - ${BLA_MIN_LEVEL})) - 1;
        vec4 r = blaAt(2 * sl + 1);
        if (!(ld < r.z && vA.w < r.w)) break;
        slot = sl; span = len; t = r;
      }
      if (slot >= 0) {
        vec4 ab = blaAt(2 * slot);
#if EXTENDED
        int ea = int(t.x) + e, eb = int(t.y) + dcE;
        int en = max(ea, eb);
        float fa = exp2i(ea - en), fb = exp2i(eb - en);
        w = cmul(ab.xy, w) * fa + cmul(ab.zw, dc) * fb;
        D = cmul(ab.xy, D) * fa + ab.zw * (dpx * fb);
        e = en;
        float pk = peak(w, D);
        if (pk > 0.0) RENORM(pk)
#else
        float fa = exp2i(int(t.x)), fb = exp2i(int(t.y));
        w = cmul(ab.xy, w) * fa + cmul(ab.zw, dc) * fb;
        D = cmul(ab.xy, D) * fa + ab.zw * (dpx * fb);
#endif
        L += t.x + 0.5 * log2(max(dot(ab.xy, ab.xy), 1e-37));
        m += span;
        n += span;
        left -= span;
        jumped = true;
      }
    }

    if (!jumped) {
#if EXTENDED
      if (Z.z == 0.0) {
        vec2 d = w * s;
        vec2 T = 2.0 * Z.xy + d;
        vec2 z2 = T + d;
        D = cmul(z2, D) + vec2(ps, 0.0);
        w = cmul(T, w) + cs;
        L += 0.5 * log2(max(dot(z2, z2), 1e-37));
      } else {
        /* Z is tiny or zero: align all exponents explicitly. */
        int ez = int(Z.z) + 1;
        int et = max(ez, e);
        vec2 d = w * exp2i(e - et);
        vec2 T = Z.xy * exp2i(ez - et) + d;
        vec2 z2 = T + d;
        int ea = e + et;
        int en = max(ea, dcE);
        float fa = exp2i(ea - en), fb = exp2i(dcE - en);
        D = cmul(z2, D) * fa + vec2(dpx * fb, 0.0);
        w = cmul(T, w) * fa + dc * fb;
        if (n > 0) L += float(et) + 0.5 * log2(max(dot(z2, z2), 1e-37));
        e = en;
        SCALE
      }
      float pk = peak(w, D);
      if ((pk > 4.29e9 || pk < 2.33e-10) && pk > 0.0) RENORM(pk)
#else
      vec2 zm = Z.z == 0.0 ? Z.xy : Z.xy * exp2i(int(Z.z));
      vec2 T = 2.0 * zm + w;
      vec2 z2 = T + w;
      D = cmul(z2, D) + vec2(dpx, 0.0);
      w = cmul(T, w) + dc;
      if (n > 0) L += 0.5 * log2(max(dot(z2, z2), 1e-37));
#endif
      m++;
      n++;
      left--;
    }

    if (period == 0 && L < vInterior) { status = INTERIOR; break; }

    /* Full value z = Z + δ. */
    Z = orbitAt(m);
#if EXTENDED
    int ec = 0;
    float f = s;
    vec2 d, z;
    if (Z.z == 0.0) {
      d = w * s;
      z = Z.xy + d;
    } else {
      /* Z may be tiny while δ is not, so escape is still possible here. */
      ec = max(int(Z.z), e);
      f = exp2i(e - ec);
      d = w * f;
      z = Z.xy * exp2i(int(Z.z) - ec) + d;
    }
    float r2 = dot(z, z);
    if (ec > -30) {
      float g = exp2i(ec);
      if (!(r2 * g * g <= B2)) {
        if (period == 0) { status = ESCAPED; w = z * g; break; }
        left = 0;
      }
    }
    bool home = r2 < dot(d, d) || (m == uLast && uClosed);
    if (period > 0 && left <= 0) {
      /* λ and the miss f^p(w) − w, both relative to the scale of w. */
      vec2 lam = D * exp2i(e - startE);
      vec2 miss = z * exp2i(ec - startE) - start;
      float slack = 1.0 - length(lam);
      bool settled = tries > 0 && distance(lam, last) < 0.2 * abs(slack);
      if (settled && slack > margin(period)) { status = INTERIOR; break; }
      if (settled || tries >= NEWTON || e - startE > 100 || !(dot(lam, lam) <= 4.0) || !(dot(miss, miss) <= 256.0)) {
        RESTORE
        dpx = px;
        SCALE
        period = 0;
        left = limit - n;
        anchorN = -1;
        near *= 0.05;
      } else {
        tries++;
        last = lam;
        w = start += correction(miss, lam);
        D = vec2(1.0, 0.0);
        e = startE;
        m = 0;
        left = period;
        SCALE
      }
      Z = orbitAt(0);
    } else if (home) {
      w = z;
      D *= f;
      e = ec;
      m = 0;
      float pk = peak(w, D);
      if (pk > 0.0) RENORM(pk)
      Z = orbitAt(0);
      if (period == 0 && hunts > 0) {
        int gone = n - anchorN;
        vec2 miss = w * exp2i(e - anchorE) - anchor;
        if (anchorN >= 0 && abs(e - anchorE) < 60 && dot(miss, miss) < near * dot(anchor, anchor) && uSteps - i > 9 * (i - anchorI)) {
          SAVE
          /* Give w a mantissa near one; D then counts in units of w. */
          int k = exponent(max(max(abs(w.x), abs(w.y)), 1e-37));
          w *= exp2i(-k);
          e += k;
          start = w;
          startE = e;
          D = vec2(1.0, 0.0);
          dpx = 0.0;
          SCALE
          period = left = gone;
          tries = 0;
          hunts--;
        } else if (anchorN < 0 || gone >= window) {
          if (anchorN >= 0) window *= 2;
          anchor = w;
          anchorE = e;
          anchorN = n;
          anchorI = i;
        }
      }
    }
#else
    vec2 z = (Z.z == 0.0 ? Z.xy : Z.xy * exp2i(int(Z.z))) + w;
    float r2 = dot(z, z);
    if (!(r2 <= B2)) {
      if (period == 0) { status = ESCAPED; w = z; break; }
      left = 0;
    }
    bool home = r2 < dot(w, w) || (m == uLast && uClosed);
    if (period > 0 && left <= 0) {
      vec2 miss = z - start;
      float slack = 1.0 - length(D);
      bool settled = tries > 0 && distance(D, last) < 0.2 * abs(slack);
      if (settled && slack > margin(period)) { status = INTERIOR; break; }
      if (settled || tries >= NEWTON || !(dot(D, D) <= 4.0) || !(dot(miss, miss) <= 16.0)) {
        RESTORE
        dpx = px;
        period = 0;
        left = limit - n;
        anchorN = -1;
        near *= 0.05;
      } else {
        tries++;
        last = D;
        w = start += correction(miss, D);
        D = vec2(1.0, 0.0);
        m = 0;
        left = period;
      }
      Z = orbitAt(0);
    } else if (home) {
      w = z;
      m = 0;
      Z = orbitAt(0);
      if (period == 0 && hunts > 0) {
        int gone = n - anchorN;
        vec2 miss = w - anchor;
        if (anchorN >= 0 && dot(miss, miss) < near * dot(anchor, anchor) && uSteps - i > 9 * (i - anchorI)) {
          SAVE
          start = w;
          D = vec2(1.0, 0.0);
          dpx = 0.0;
          period = left = gone;
          tries = 0;
          hunts--;
        } else if (anchorN < 0 || gone >= window) {
          if (anchorN >= 0) window *= 2;
          anchor = w;
          anchorN = n;
          anchorI = i;
        }
      }
    }
#endif
  }
  if (period > 0 && status == ACTIVE) RESTORE     /* out of steps: resume the orbit next time */

  o0 = floatBitsToUint(vec4(w, D));
#if EXTENDED
  o1 = uvec4(uint(e), uint(n), uint(m) | (status << 28), floatBitsToUint(L));
#else
  o1 = uvec4(0u, uint(n), uint(m) | (status << 28), floatBitsToUint(L));
#endif
}`;
