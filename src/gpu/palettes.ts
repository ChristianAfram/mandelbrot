/**
 * Colour palettes, authored as a few keys and interpolated in OKLab with a
 * periodic monotone-free cubic, so transitions stay smooth and never go muddy.
 * Entries are linear-light and may exceed 1: `gain` marks the parts of a palette
 * that should glow.
 */

export interface PaletteKey {
  /** Position on the cycle, 0..1. */
  at: number;
  color: string;
  gain?: number;
}

export interface Palette {
  id: string;
  name: string;
  /** One line, shown in the palette picker. */
  note: string;
  keys: PaletteKey[];
  /** Strength of the light hugging the boundary. */
  glow: number;
  /** Strength of the relief lighting. */
  relief: number;
}

export const PALETTES: Palette[] = [
  {
    id: 'observatory',
    name: 'Observatory',
    note: 'Midnight, electric blue, cyan, gold',
    glow: 1, relief: 0.55,
    keys: [
      { at: 0.0, color: '#03040b' },
      { at: 0.1, color: '#071238' },
      { at: 0.24, color: '#0f3fbf' },
      { at: 0.36, color: '#22b5ec' },
      { at: 0.44, color: '#e6fbff', gain: 1.35 },
      { at: 0.52, color: '#f6c65b', gain: 1.25 },
      { at: 0.62, color: '#a4431f' },
      { at: 0.72, color: '#4c0f52' },
      { at: 0.84, color: '#3b1f9e' },
      { at: 0.93, color: '#0d0b33' },
    ],
  },
  {
    id: 'nebula',
    name: 'Nebula',
    note: 'Violet, magenta, rose, pale cyan',
    glow: 1.1, relief: 0.5,
    keys: [
      { at: 0.0, color: '#050210' },
      { at: 0.14, color: '#1f0a4d' },
      { at: 0.28, color: '#6a1fc7' },
      { at: 0.4, color: '#d92bb0', gain: 1.1 },
      { at: 0.5, color: '#ffc6dd', gain: 1.4 },
      { at: 0.6, color: '#ff8a5c', gain: 1.1 },
      { at: 0.72, color: '#7c1745' },
      { at: 0.86, color: '#16407a' },
      { at: 0.94, color: '#06112a' },
    ],
  },
  {
    id: 'abyss',
    name: 'Abyss',
    note: 'Bioluminescence in deep water',
    glow: 1.25, relief: 0.45,
    keys: [
      { at: 0.0, color: '#010608' },
      { at: 0.18, color: '#04212c' },
      { at: 0.34, color: '#046a73' },
      { at: 0.46, color: '#26d8bd', gain: 1.15 },
      { at: 0.54, color: '#e9ffe9', gain: 1.4 },
      { at: 0.64, color: '#3f8fe8' },
      { at: 0.78, color: '#14246e' },
      { at: 0.92, color: '#04081f' },
    ],
  },
  {
    id: 'event-horizon',
    name: 'Event Horizon',
    note: 'Accretion fire around a black core',
    glow: 1.2, relief: 0.6,
    keys: [
      { at: 0.0, color: '#040202' },
      { at: 0.16, color: '#2a0705' },
      { at: 0.32, color: '#a02208' },
      { at: 0.44, color: '#ff8a1f', gain: 1.25 },
      { at: 0.53, color: '#fff3cf', gain: 1.6 },
      { at: 0.62, color: '#b9d6ff', gain: 1.1 },
      { at: 0.74, color: '#2e5ea8' },
      { at: 0.88, color: '#0a1530' },
    ],
  },
  {
    id: 'gilded',
    name: 'Gilded',
    note: 'Gold leaf on lacquer',
    glow: 0.8, relief: 0.95,
    keys: [
      { at: 0.0, color: '#050403' },
      { at: 0.2, color: '#2b1a0a' },
      { at: 0.38, color: '#8d5a1c' },
      { at: 0.5, color: '#f0c565', gain: 1.2 },
      { at: 0.58, color: '#fff6dc', gain: 1.4 },
      { at: 0.7, color: '#8b8271' },
      { at: 0.84, color: '#20262e' },
    ],
  },
  {
    id: 'aurora',
    name: 'Aurora',
    note: 'Polar light over ice',
    glow: 1, relief: 0.4,
    keys: [
      { at: 0.0, color: '#02060c' },
      { at: 0.15, color: '#0a2a4a' },
      { at: 0.3, color: '#0f8f7a' },
      { at: 0.42, color: '#8ef7a4', gain: 1.2 },
      { at: 0.52, color: '#f3ffe6', gain: 1.3 },
      { at: 0.64, color: '#c25bd6' },
      { at: 0.78, color: '#4a1d8f' },
      { at: 0.92, color: '#0a0b2b' },
    ],
  },
  {
    id: 'spectrograph',
    name: 'Spectrograph',
    note: 'Even-lightness scientific scale',
    glow: 0.7, relief: 0.5,
    keys: [
      { at: 0.0, color: '#0b0a1c' },
      { at: 0.16, color: '#30308f' },
      { at: 0.32, color: '#1f7fbf' },
      { at: 0.46, color: '#33b98d' },
      { at: 0.58, color: '#c8d84a', gain: 1.1 },
      { at: 0.68, color: '#fbeeb0', gain: 1.3 },
      { at: 0.78, color: '#e9813a' },
      { at: 0.88, color: '#8f2258' },
      { at: 0.95, color: '#2b0f3a' },
    ],
  },
  {
    id: 'silver',
    name: 'Silver Gelatin',
    note: 'Monochrome, like an old glass plate',
    glow: 0.9, relief: 0.9,
    keys: [
      { at: 0.0, color: '#030304' },
      { at: 0.25, color: '#23262b' },
      { at: 0.44, color: '#8c929b' },
      { at: 0.55, color: '#fbf8f0', gain: 1.4 },
      { at: 0.68, color: '#867f76' },
      { at: 0.86, color: '#1d1b1b' },
    ],
  },
];

const srgbToLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

function toOklab(hex: string, gain: number): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = srgbToLinear(((n >> 16) & 255) / 255) * gain;
  const g = srgbToLinear(((n >> 8) & 255) / 255) * gain;
  const b = srgbToLinear((n & 255) / 255) * gain;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    Math.max(0, 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    Math.max(0, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    Math.max(0, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

export const LUT_SIZE = 1024;

/** Bake a palette into RGBA float texels (linear light). */
export function bakePalette(p: Palette): Float32Array {
  const keys = p.keys.map((k) => ({ at: k.at, lab: toOklab(k.color, k.gain ?? 1) }));
  const n = keys.length;
  const at = (i: number): number => keys[((i % n) + n) % n]!.at + Math.floor(i / n);
  const lab = (i: number, c: number): number => keys[((i % n) + n) % n]!.lab[c]!;
  const out = new Float32Array(LUT_SIZE * 4);
  for (let x = 0; x < LUT_SIZE; x++) {
    const t = x / LUT_SIZE;
    let i = -1;
    while (i + 1 < n && at(i + 1) <= t) i++;
    const x0 = at(i);
    const x1 = at(i + 1);
    const h = x1 - x0;
    const u = (t - x0) / h;
    const v: number[] = [];
    for (let c = 0; c < 3; c++) {
      const y0 = lab(i, c);
      const y1 = lab(i + 1, c);
      const d = (y1 - y0) / h;
      const dl = (y0 - lab(i - 1, c)) / (x0 - at(i - 1));
      const dr = (lab(i + 2, c) - y1) / (at(i + 2) - x1);
      // Fritsch–Carlson slopes: no overshoot, so blacks stay black.
      const s0 = dl * d <= 0 ? 0 : (2 * dl * d) / (dl + d);
      const s1 = dr * d <= 0 ? 0 : (2 * dr * d) / (dr + d);
      const u2 = u * u;
      const u3 = u2 * u;
      v.push((2 * u3 - 3 * u2 + 1) * y0 + (u3 - 2 * u2 + u) * h * s0 + (3 * u2 - 2 * u3) * y1 + (u3 - u2) * h * s1);
    }
    out.set(fromOklab(v[0]!, v[1]!, v[2]!), x * 4);
    out[x * 4 + 3] = 1;
  }
  return out;
}

/** CSS gradient preview of a palette. */
export function paletteCss(p: Palette): string {
  const stops = [...p.keys, { ...p.keys[0]!, at: 1 }].map((k) => `${k.color} ${(k.at * 100).toFixed(1)}%`);
  return `linear-gradient(90deg in oklab, ${stops.join(', ')})`;
}
