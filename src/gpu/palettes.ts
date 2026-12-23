/**
 * Colour palettes. Each one consists of two periodic ramps, interpolated in OKLab
 * so transitions stay smooth and never turn muddy:
 *
 *   gas       the open space between structures: strong rhythm of light and dark
 *   filament  the light carried by the boundary itself: smooth, always luminous
 *
 * Luminance comes mostly from the distance to the set, hue from the iteration
 * count. That keeps space black and lets the structures glow.
 */

export type PaletteKey = readonly [at: number, color: string];

export interface Palette {
  id: string;
  name: string;
  /** One line, shown in the palette picker. */
  note: string;
  /** For the interface: readable on black. */
  accent: string;
  gas: readonly PaletteKey[];
  filament: readonly PaletteKey[];
  /** Palette turns per e-fold of iteration count. */
  cycles: number;
  /** Strength of the light on the boundary. */
  glow: number;
  /** Strength of the relief lighting. */
  relief: number;
}

export const PALETTES: readonly Palette[] = [
  {
    id: 'observatory', name: 'Observatory', note: 'Electric blue space, golden filaments', accent: '#ffcb74',
    cycles: 0.36, glow: 0.5, relief: 0.6,
    gas: [[0, '#010208'], [0.1, '#04103c'], [0.2, '#0a3fc4'], [0.27, '#1c9be6'], [0.33, '#0b3f6e'], [0.41, '#0a1130'],
      [0.5, '#5a3410'], [0.57, '#e0a03c'], [0.63, '#7a2c1c'], [0.71, '#2a0a2c'], [0.8, '#7a1f96'], [0.87, '#3a1c8a'], [0.94, '#0c0a30']],
    filament: [[0, '#2a5cff'], [0.18, '#3aa8ff'], [0.32, '#8fe8ff'], [0.46, '#ffe2a0'], [0.6, '#ff9a4a'], [0.74, '#ff4fa0'], [0.88, '#9a5cff']],
  },
  {
    id: 'nebula', name: 'Nebula', note: 'Violet and magenta gas, icy light', accent: '#e3a8ff',
    cycles: 0.36, glow: 0.5, relief: 0.6,
    gas: [[0, '#030108'], [0.1, '#1a0540'], [0.21, '#5a18b8'], [0.29, '#c63ad0'], [0.35, '#5a1560'], [0.43, '#160a2c'],
      [0.53, '#0c3f5e'], [0.6, '#3cc4d8'], [0.66, '#14506e'], [0.74, '#10102e'], [0.83, '#8a2350'], [0.89, '#4a1244'], [0.95, '#0e0620']],
    filament: [[0, '#7a4cff'], [0.18, '#c264ff'], [0.32, '#ff9ae0'], [0.46, '#ffe0ea'], [0.6, '#9af0ff'], [0.74, '#4ab4ff'], [0.88, '#ff6a9c']],
  },
  {
    id: 'abyss', name: 'Abyss', note: 'Bioluminescence in deep water', accent: '#74e6cf',
    cycles: 0.36, glow: 0.5, relief: 0.6,
    gas: [[0, '#000406'], [0.11, '#02202e'], [0.22, '#046a78'], [0.29, '#1fd0b4'], [0.35, '#0a4a58'], [0.44, '#031420'],
      [0.54, '#0a2c74'], [0.61, '#3a86ea'], [0.67, '#142e78'], [0.76, '#050a24'], [0.85, '#1c5a50'], [0.92, '#04181e']],
    filament: [[0, '#0a9ec0'], [0.18, '#2ae0c8'], [0.32, '#b4ffd8'], [0.46, '#f6ffc8'], [0.6, '#7ad8ff'], [0.74, '#5a8cff'], [0.88, '#3ad0d8']],
  },
  {
    id: 'event-horizon', name: 'Event Horizon', note: 'Accretion fire around cold steel', accent: '#ffae62',
    cycles: 0.36, glow: 0.5, relief: 0.6,
    gas: [[0, '#040101'], [0.11, '#2c0604'], [0.21, '#a82408'], [0.28, '#ff8a20'], [0.34, '#8a2a0a'], [0.43, '#1a0606'],
      [0.54, '#1a2c50'], [0.61, '#7aa8e0'], [0.67, '#243a66'], [0.76, '#0c0a18'], [0.85, '#6a1410'], [0.92, '#1c0504']],
    filament: [[0, '#ff3a10'], [0.18, '#ff8a2a'], [0.32, '#ffd88a'], [0.46, '#fff6e4'], [0.6, '#b8d8ff'], [0.74, '#ff9a5a'], [0.88, '#ff5a30']],
  },
  {
    id: 'gilded', name: 'Gilded', note: 'Gold leaf on black lacquer', accent: '#efc168',
    cycles: 0.36, glow: 0.42, relief: 0.85,
    gas: [[0, '#030201'], [0.12, '#1c1006'], [0.23, '#7a4a16'], [0.3, '#e8b456'], [0.36, '#6e4416'], [0.45, '#120c08'],
      [0.55, '#2c3038'], [0.62, '#8a909a'], [0.68, '#2c2e34'], [0.77, '#0a0806'], [0.86, '#4a2a12'], [0.93, '#120a05']],
    filament: [[0, '#b87a2a'], [0.25, '#f0c060'], [0.45, '#fff0c8'], [0.65, '#e8e4da'], [0.85, '#d89a4a']],
  },
  {
    id: 'aurora', name: 'Aurora', note: 'Polar green and violet over ice', accent: '#8cf0b4',
    cycles: 0.36, glow: 0.46, relief: 0.6,
    gas: [[0, '#010407'], [0.11, '#052030'], [0.21, '#0a7a5e'], [0.28, '#5af0a0'], [0.34, '#0e5a56'], [0.43, '#060f26'],
      [0.53, '#3a1a80'], [0.6, '#b06af0'], [0.66, '#3c1c78'], [0.75, '#080a20'], [0.84, '#0e4a74'], [0.92, '#04121e']],
    filament: [[0, '#10c8a0'], [0.18, '#6affa0'], [0.32, '#e0ffd0'], [0.46, '#d8f0ff'], [0.6, '#d0a8ff'], [0.74, '#a070ff'], [0.88, '#40b0e0']],
  },
  {
    id: 'spectrograph', name: 'Spectrograph', note: 'The whole spectrum, fast bands', accent: '#ffe07a',
    cycles: 0.5, glow: 0.42, relief: 0.7,
    gas: [[0, '#02020a'], [0.08, '#0a1260'], [0.16, '#1454e0'], [0.22, '#20c4e0'], [0.28, '#0a4a5a'], [0.35, '#0a1810'], [0.42, '#5a7a10'],
      [0.48, '#f0d040'], [0.54, '#a04010'], [0.61, '#280a14'], [0.69, '#c01860'], [0.76, '#6a1480'], [0.83, '#160a30'], [0.9, '#3030a0'], [0.96, '#0a0a30']],
    filament: [[0, '#4a7aff'], [0.16, '#40d8ff'], [0.3, '#b0ffc0'], [0.44, '#fff0a0'], [0.58, '#ff9040'], [0.72, '#ff4a8a'], [0.86, '#b060ff']],
  },
  {
    id: 'silver', name: 'Silver Gelatin', note: 'Monochrome, like an old glass plate', accent: '#e6ebf2',
    cycles: 0.36, glow: 0.4, relief: 0.85,
    gas: [[0, '#020203'], [0.12, '#101216'], [0.23, '#4c525c'], [0.3, '#c8ccd2'], [0.36, '#4a4e56'], [0.45, '#0c0d10'],
      [0.55, '#3a3632'], [0.62, '#b8b0a4'], [0.68, '#3a3632'], [0.77, '#08080a'], [0.88, '#24282e']],
    filament: [[0, '#8a94a4'], [0.3, '#e8ecf2'], [0.5, '#fffaf0'], [0.75, '#d8d0c4']],
  },
];

const srgbToLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

function toOklab(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = srgbToLinear(((n >> 16) & 255) / 255);
  const g = srgbToLinear(((n >> 8) & 255) / 255);
  const b = srgbToLinear((n & 255) / 255);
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

/** Bake one ramp into RGBA float texels (linear light). */
export function bakeRamp(ramp: readonly PaletteKey[]): Float32Array {
  const keys = ramp.map(([at, color]) => ({ at, lab: toOklab(color) }));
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

/** CSS gradient preview of a ramp. */
export function rampCss(ramp: readonly PaletteKey[], angle = 90): string {
  const stops = [...ramp, [1, ramp[0]![1]] as const].map(([at, color]) => `${color} ${(at * 100).toFixed(1)}%`);
  return `linear-gradient(${angle}deg in oklab, ${stops.join(', ')})`;
}
