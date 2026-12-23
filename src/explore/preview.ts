/**
 * Small pictures computed on the CPU: thumbnails, and the previews by which the
 * planner judges a view before the camera commits to it. They hold the same raw
 * quantities as the tiles on the GPU, so they can be developed in any palette.
 */

import { Perturbation, Status } from '../math/escape';
import type { ReferenceOrbit } from '../math/orbit';
import { slice, type Task } from '../math/task';
import { addOffsets, type Offset } from './scout';

export const SOLID = -1;
export const UNDECIDED = -2;

export interface Preview {
  w: number;
  h: number;
  /** Smooth iteration count, or SOLID / UNDECIDED. Rows run from the top. */
  nu: Float32Array;
  /** log2 of the distance to the set, in pixels of this preview. */
  de: Float32Array;
  /** Direction in which the potential rises, radians. */
  angle: Float32Array;
}

export interface PreviewOptions {
  w: number;
  h: number;
  maxIter: number;
  /** Loop passes a single point may take before it is given up as undecided. */
  maxSteps: number;
  /** Rotation of the camera. */
  roll?: number;
}

/**
 * Render the surroundings of a point near a reference orbit.
 * @param radiusLog2 log2 of half the height of the view
 */
export function* renderPreview(orbit: ReferenceOrbit, at: Offset, radiusLog2: number, o: PreviewOptions): Task<Preview> {
  const { w, h, maxIter, maxSteps, roll = 0 } = o;
  const out: Preview = { w, h, nu: new Float32Array(w * h), de: new Float32Array(w * h), angle: new Float32Array(w * h) };
  const engine = new Perturbation(orbit);
  const px = radiusLog2 + 1 - Math.log2(h);
  const e = Math.floor(px);
  const f = 2 ** (px - e);
  const c = Math.cos(roll) * f;
  const s = Math.sin(roll) * f;
  for (let j = 0, k = 0; j < h; j++) {
    for (let i = 0; i < w; i++, k++) {
      if ((k & 15) === 0 && slice.expired()) yield;
      const x = i + 0.5 - w / 2;
      const y = h / 2 - j - 0.5;
      const p = addOffsets(at, { x: x * c + y * s, y: y * c - x * s, e });
      const r = engine.run(p.x, p.y, p.e, px, maxIter, maxSteps);
      if (r.status === Status.Escaped) {
        out.nu[k] = r.nu;
        out.de[k] = r.logDE;
        out.angle[k] = r.angle;
      } else out.nu[k] = r.status === Status.Interior ? SOLID : UNDECIDED;
    }
  }
  return out;
}

export interface Tone {
  base: number;
  spread: number;
  /** log2 px of distance below which the closest fifth of the picture lies, at most 0. */
  density: number;
}

/** The automatic exposure of the explorer, for a preview. */
export function meter(p: Preview): Tone {
  const nu: number[] = [];
  const de: number[] = [];
  for (let k = 0; k < p.nu.length; k++) {
    if (p.nu[k]! < 0) continue;
    nu.push(p.nu[k]!);
    de.push(p.de[k]!);
  }
  if (nu.length === 0) return { base: 0, spread: 1, density: 0 };
  nu.sort((a, b) => a - b);
  de.sort((a, b) => a - b);
  const at = (v: number[], q: number): number => v[Math.min(v.length - 1, Math.floor(q * v.length))]!;
  const low = at(nu, 0.015);
  const spread = Math.max(4.5, 0.75 * (at(nu, 0.5) - low) + 0.16 * (at(nu, 0.9) - low));
  return { base: low - spread * 0.12, spread, density: Math.max(-7, Math.min(0, at(de, 0.22) - 0.7)) };
}

/** What makes a view worth looking at, in numbers. */
export interface Composition {
  /** Share of calm space, far from any structure. */
  open: number;
  /** Share in the immediate neighbourhood of the set. */
  dense: number;
  /** Share inside the set. */
  solid: number;
  undecided: number;
  /** Variation of tone on the scale of the whole picture. */
  contrast: number;
  /** 0..1 */
  score: number;
}

const bump = (x: number, lo: number, hi: number, soft: number): number => {
  const d = x < lo ? lo - x : x > hi ? x - hi : 0;
  return Math.exp(-((d / soft) ** 2));
};

export function judge(p: Preview): Composition {
  const { w, h } = p;
  const tone = meter(p);
  let open = 0;
  let dense = 0;
  let solid = 0;
  let undecided = 0;
  // Distances are judged relative to the height of the picture.
  const near = Math.log2(h) - 5.6;
  const far = Math.log2(h) - 3.6;
  const B = 5;
  const bw = Math.ceil(w / B);
  const bh = Math.ceil(h / B);
  const sum = new Float64Array(bw * bh);
  const count = new Float64Array(bw * bh);
  for (let j = 0, k = 0; j < h; j++) {
    for (let i = 0; i < w; i++, k++) {
      const v = p.nu[k]!;
      const b = Math.floor(j / B) * bw + Math.floor(i / B);
      count[b]!++;
      if (v < 0) {
        if (v === SOLID) solid++;
        else undecided++;
        continue;
      }
      if (p.de[k]! < near) dense++;
      else if (p.de[k]! > far) open++;
      sum[b]! += Math.asinh((v - tone.base) / tone.spread);
    }
  }
  const n = w * h;
  let m = 0;
  let q = 0;
  for (let b = 0; b < sum.length; b++) {
    const v = sum[b]! / count[b]!;
    m += v;
    q += v * v;
  }
  m /= sum.length;
  const contrast = Math.sqrt(Math.max(0, q / sum.length - m * m));
  const c = { open: open / n, dense: dense / n, solid: solid / n, undecided: undecided / n, contrast };
  const score = bump(c.open, 0.1, 0.45, 0.18) * bump(c.dense, 0.25, 0.7, 0.2)
    * bump(c.solid + c.undecided, 0, 0.12, 0.12) * (1 - Math.exp(-((contrast / 0.42) ** 2)));
  return { ...c, score };
}
