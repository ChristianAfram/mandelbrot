import { HEADER, RECORD } from './common';

/** One instance per tile. */
export const COMPOSITE_VERT = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec4 aRect;   /* x, y (px from the view centre), size, opacity */
layout(location = 1) in vec4 aTile;   /* atlas origin of the core, core size in texels, texels per pixel */
uniform vec2 uView;                   /* viewport, px */
uniform vec2 uSpin;                   /* cos, sin of the camera roll */
out vec2 vTexel;
flat out vec2 vInfo;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  /* Overlap neighbours by a hair, so rounding can never open a seam. */
  vec2 hair = (corner - 0.5) * 0.04;
  vec2 p = aRect.xy + corner * aRect.z + hair;
  p = vec2(p.x * uSpin.x - p.y * uSpin.y, p.x * uSpin.y + p.y * uSpin.x);
  gl_Position = vec4(p / uView * 2.0, 0.0, 1.0);
  vTexel = aTile.xy + corner * aTile.z + hair * aTile.w;
  vInfo = vec2(aRect.w, aTile.w);
}`;

/**
 * Colour happens here, from mathematical quantities only: the smooth iteration
 * count sets the hue, the distance to the boundary the light, and the direction
 * of the potential's field the relief.
 */
export const COMPOSITE_FRAG = HEADER + RECORD + /* glsl */ `
uniform usampler2D uSamples;
uniform sampler2D uPalette;       /* rows: gas, filament, and the same of the previous palette */
uniform float uPaletteMix;
uniform ivec2 uBase;              /* integer iteration offset */
uniform vec4 uTone;               /* base fraction, 1/spread, cycles, phase */
uniform vec4 uLook;               /* glow, relief, haze, density: log2 px at which the boundary glows fully */
uniform vec2 uLight;              /* light direction, already in plane orientation */
uniform vec2 uScale;              /* log2 of the line-width unit in px, log2 of the view height in px */
uniform int uTaps;
uniform float uWidth;             /* half-width of the filter in px, as far as the taps reach */
in vec2 vTexel;
flat in vec2 vInfo;
layout(location = 0) out vec4 o;

vec3 ramp(float t, float row) {
  vec3 a = texture(uPalette, vec2(t, (row + 0.5) * 0.25)).rgb;
  return uPaletteMix >= 1.0 ? a : mix(texture(uPalette, vec2(t, (row + 2.5) * 0.25)).rgb, a, uPaletteMix);
}

/* The built-in asinh loses all precision for large negative arguments. */
float softLog(float x) {
  float a = abs(x);
  return (x < 0.0 ? -1.0 : 1.0) * log(a + sqrt(a * a + 1.0));
}

/* rgb and weight: undecided points are left to their neighbours. */
vec4 shade(uvec2 d, float logScale) {
  if (d.x >= N_UNRESOLVED) return vec4(vec3(0.0), d.x == N_UNRESOLVED ? 1e-3 : 1.0);
  float x = (float(int(d.x) - uBase.x) + float(d.y >> 20) / 4096.0 - uTone.x) * uTone.y;
  float t = uTone.z * softLog(x) + uTone.w;
  float de = float((d.y >> 10) & 1023u) / DE_STEP + DE_MIN + logScale;    /* log2 px on screen */
  float ang = float(d.y & 1023u) / 1024.0 * TAU;

  /* Relief: light the potential as if it were a surface. */
  float lit = clamp(0.5 + 0.5 * dot(vec2(cos(ang), sin(ang)), uLight), 0.0, 1.0);
  float relief = 1.0 - uLook.y + uLook.y * (0.12 + 2.0 * lit * lit * sqrt(sqrt(lit)));

  /* Gas: open space sinks into darkness with distance from any structure. */
  float far = clamp((de - uScale.y + 6.3) / 5.0, 0.0, 1.0);
  vec3 gas = ramp(t, 0.0) * relief * exp2(-3.0 * uLook.z * far);

  /* Filaments: light gathers on the boundary itself. */
  float rise = de - uScale.x - uLook.w;
  float near = exp2(-1.2 * max(rise, 0.0));
  float open = smoothstep(-1.5, 1.5, rise);
  return vec4(gas * (0.35 + 0.65 * open) + ramp(t * 0.8, 1.0) * (near * uLook.x * (0.6 + 0.4 * relief)), 1.0);
}

void main() {
  float r = vInfo.y;
  float logScale = -log2(r);
  vec2 u = vTexel - 0.5;
  vec4 sum = vec4(0.0);
  if (r <= 1.001 || uTaps < 3) {
    /* Magnified or fast path: bilinear over shaded samples. */
    ivec2 b = ivec2(floor(u));
    vec2 f = u - vec2(b);
    for (int k = 0; k < 4; k++) {
      ivec2 s = ivec2(k & 1, k >> 1);
      vec2 w = mix(1.0 - f, f, vec2(s));
      vec4 c = shade(texelFetch(uSamples, b + s, 0).xy, logScale);
      sum += vec4(c.rgb, 1.0) * (c.a * w.x * w.y);
    }
  } else {
    /* Minified: tent as wide as the pixel footprint, so detail averages instead of sparkling. */
    float h = float(uTaps) * 0.5;
    ivec2 b = ivec2(floor(u + fract(h))) - (uTaps - 1) / 2;
    float R = max(1.0, min(r * uWidth, h));
    for (int j = 0; j < uTaps; j++) {
      for (int i = 0; i < uTaps; i++) {
        ivec2 q = b + ivec2(i, j);
        vec2 w = max(vec2(0.0), 1.0 - abs(vec2(q) - u) / R);
        float ww = w.x * w.y;
        if (ww <= 0.0) continue;
        vec4 c = shade(texelFetch(uSamples, q, 0).xy, logScale);
        sum += vec4(c.rgb, 1.0) * (c.a * ww);
      }
    }
  }
  o = vec4(sum.rgb / max(sum.a, 1e-6), vInfo.x);
}`;

export const DOWNSAMPLE_FRAG = HEADER + /* glsl */ `
uniform sampler2D uTex;
uniform vec2 uPx;
uniform float uFirst;
in vec2 vUv;
layout(location = 0) out vec4 o;
vec3 tap(float x, float y) { return textureLod(uTex, vUv + vec2(x, y) * uPx, 0.0).rgb; }
float karis(vec3 c) { return 1.0 / (1.0 + max(c.r, max(c.g, c.b))); }
void main() {
  /* 13-tap partial-average filter: stable under motion. */
  vec3 a = tap(-2.0, 2.0), b = tap(0.0, 2.0), c = tap(2.0, 2.0);
  vec3 d = tap(-2.0, 0.0), e = tap(0.0, 0.0), f = tap(2.0, 0.0);
  vec3 g = tap(-2.0, -2.0), h = tap(0.0, -2.0), i = tap(2.0, -2.0);
  vec3 j = tap(-1.0, 1.0), k = tap(1.0, 1.0), l = tap(-1.0, -1.0), m = tap(1.0, -1.0);
  vec3 g0 = (j + k + l + m) * 0.25;
  vec3 g1 = (a + b + d + e) * 0.25, g2 = (b + c + e + f) * 0.25;
  vec3 g3 = (d + e + g + h) * 0.25, g4 = (e + f + h + i) * 0.25;
  if (uFirst > 0.5) {
    /* Weight by inverse brightness so single hot pixels do not flicker. */
    float w0 = karis(g0) * 0.5, w1 = karis(g1) * 0.125, w2 = karis(g2) * 0.125, w3 = karis(g3) * 0.125, w4 = karis(g4) * 0.125;
    o = vec4((g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4), 1.0);
  } else {
    o = vec4(g0 * 0.5 + (g1 + g2 + g3 + g4) * 0.125, 1.0);
  }
}`;

export const UPSAMPLE_FRAG = HEADER + /* glsl */ `
uniform sampler2D uTex;
uniform vec2 uPx;
uniform float uGain;
in vec2 vUv;
layout(location = 0) out vec4 o;
void main() {
  vec3 s = vec3(0.0);
  for (int j = -1; j <= 1; j++)
    for (int i = -1; i <= 1; i++)
      s += textureLod(uTex, vUv + vec2(i, j) * uPx, 0.0).rgb * float((2 - abs(i)) * (2 - abs(j)));
  o = vec4(s / 16.0 * uGain, 1.0);
}`;

/* The picture left behind: it rushes past the viewer while the new one opens up
   from the centre, through the dark parts first. */
export const ECHO_FRAG = HEADER + /* glsl */ `
uniform sampler2D uTex;
uniform float uTime;      /* 0 = old picture, 1 = gone */
uniform float uAspect;
in vec2 vUv;
layout(location = 0) out vec4 o;
void main() {
  vec3 c = textureLod(uTex, 0.5 + (vUv - 0.5) * exp2(-2.4 * uTime * uTime), 0.0).rgb;
  float light = dot(c, vec3(0.3, 0.6, 0.1));
  vec2 q = (vUv - 0.5) * vec2(uAspect, 1.0);
  float edge = 1.5 * length(q) / length(vec2(uAspect, 1.0)) + 0.4 * light / (1.0 + light);
  float t = uTime * 1.75 - 0.55;
  o = vec4(c, smoothstep(t, t + 0.55, edge));
}`;

export const FINISH_FRAG = HEADER + /* glsl */ `
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform vec4 uGrade;      /* exposure, bloom, vignette, fade */
uniform vec4 uPart;       /* what is drawn of the whole picture: origin and size, 0..1 */
uniform vec2 uView;       /* size of the whole picture, px */
uniform float uSeed;
in vec2 vUv;
layout(location = 0) out vec4 o;

/* Hable-style filmic shoulder per channel with a little cross-talk, so bright
   light bleaches towards white instead of clipping to a primary. */
vec3 filmic(vec3 x) {
  x = mat3(0.94, 0.03, 0.03, 0.03, 0.94, 0.03, 0.03, 0.03, 0.94) * x;
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
vec3 encode(vec3 c) {
  return mix(12.92 * c, 1.055 * pow(max(c, vec3(1e-5)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
vec3 glow(vec2 at) {
  if (uPart.z >= 1.0) return textureLod(uBloom, at, 0.0).rgb;
  /* A small glow stretched over a huge picture: linear filtering would show its
     grid, a cubic B-spline made of four linear lookups does not. */
  vec2 size = vec2(textureSize(uBloom, 0));
  vec2 p = at * size - 0.5;
  vec2 f = fract(p);
  p -= f;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 + 3.0 * f * f * (f - 2.0)) / 6.0;
  vec2 w3 = f * f * f / 6.0;
  vec2 lo = w0 + w1, hi = 1.0 - lo;
  vec2 a = (p - 0.5 + w1 / lo) / size, b = (p + 1.5 + w3 / hi) / size;
  return (textureLod(uBloom, a, 0.0).rgb * lo.x + textureLod(uBloom, vec2(b.x, a.y), 0.0).rgb * hi.x) * lo.y
    + (textureLod(uBloom, vec2(a.x, b.y), 0.0).rgb * lo.x + textureLod(uBloom, b, 0.0).rgb * hi.x) * hi.y;
}
void main() {
  vec3 c = textureLod(uScene, vUv, 0.0).rgb;
  vec2 at = uPart.xy + vUv * uPart.zw;
  c += glow(at) * uGrade.y;
  vec2 q = (at - 0.5) * vec2(uView.x / uView.y, 1.0);
  float v = dot(q, q);
  c *= mix(1.0, 1.0 / (1.0 + 1.6 * v * v + 0.55 * v), uGrade.z);
  c = encode(filmic(c * uGrade.x)) * uGrade.w;
  /* Triangular dither of one 8-bit step: smooth gradients without banding. */
  float n = hash(gl_FragCoord.xy + uSeed) - hash(gl_FragCoord.yx + uSeed + 17.0);
  o = vec4(c + n / 255.0, 1.0);
}`;
