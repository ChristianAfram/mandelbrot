/**
 * Colours a preview on the CPU with the same formulas as the display shader, so
 * thumbnails match the picture they stand for, in whatever palette is active.
 */

import { meter, type Preview } from '../explore/preview';
import { bakeRamp, LUT_SIZE, type Palette } from './palettes';

const LIGHT = 2.2 + Math.PI;
const baked = new WeakMap<Palette, { gas: Float32Array; filament: Float32Array }>();

function ramps(p: Palette): { gas: Float32Array; filament: Float32Array } {
  let r = baked.get(p);
  if (!r) baked.set(p, (r = { gas: bakeRamp(p.gas), filament: bakeRamp(p.filament) }));
  return r;
}

const encode = (v: number): number => {
  const x = Math.max(0, v);
  const f = Math.min(1, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
  return 255 * (f <= 0.0031308 ? 12.92 * f : 1.055 * f ** (1 / 2.4) - 0.055);
};

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** @param bin edge of the square of samples averaged into one output pixel */
export function develop(p: Preview, palette: Palette, bin = 1, phase = 0.04): { w: number; h: number; data: Uint8ClampedArray<ArrayBuffer> } {
  const w = Math.floor(p.w / bin);
  const h = Math.floor(p.h / bin);
  const data = new Uint8ClampedArray(w * h * 4);
  const tone = meter(p);
  const { gas, filament } = ramps(palette);
  const height = Math.log2(p.h);
  // Boundary light is as wide as an output pixel.
  const unit = Math.log2(bin);
  const n = bin * bin;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let j = 0; j < bin; j++) {
        for (let i = 0; i < bin; i++) {
          const k = (y * bin + j) * p.w + x * bin + i;
          const nu = p.nu[k]!;
          if (nu < 0) continue;
          const de = p.de[k]!;
          const t = palette.cycles * Math.asinh((nu - tone.base) / tone.spread) + phase;
          const lit = 0.5 + 0.5 * Math.cos(p.angle[k]! - LIGHT);
          const relief = 1 - palette.relief + palette.relief * (0.12 + 2 * lit ** 2.25);
          const far = Math.min(1, Math.max(0, (de - height + 6.3) / 5));
          const rise = de - unit - Math.min(0, tone.density - unit);
          const a = relief * 2 ** (-3 * far) * (0.35 + 0.65 * smooth(-1.5, 1.5, rise));
          const f = 2 ** (-1.2 * Math.max(0, rise)) * palette.glow * (0.6 + 0.4 * relief);
          const u = Math.floor((t - Math.floor(t)) * LUT_SIZE) * 4;
          const s = t * 0.8;
          const v = Math.floor((s - Math.floor(s)) * LUT_SIZE) * 4;
          r += gas[u]! * a + filament[v]! * f;
          g += gas[u + 1]! * a + filament[v + 1]! * f;
          b += gas[u + 2]! * a + filament[v + 2]! * f;
        }
      }
      const o = (y * w + x) * 4;
      data[o] = encode(r / n);
      data[o + 1] = encode(g / n);
      data[o + 2] = encode(b / n);
      data[o + 3] = 255;
    }
  }
  return { w, h, data };
}
