/**
 * The two largest components of the set have closed-form boundaries: the main
 * cardioid and the disc of period 2. Points inside never need to be iterated.
 *
 * Both boundary functions are polynomials, so their Taylor expansion around the
 * corner of a tile is finite and exact. It is computed here in full precision and
 * handed to the GPU in units of texels, which keeps the test exact at any depth.
 */

import { bigFromNumber, bigToFloatExp, crescale, type CPoint } from './bigfixed';
import { feToNumber } from './floatexp';

/**
 * With r² = i² + j², for texel (i, j):
 *
 *   f = v + x·i + y·j + xx·i² + xy·ij + yy·j² + r²·(cx·i + cy·j) + q·r⁴
 *
 * f is negative exactly inside, and close to the signed distance to the boundary
 * in texels when that is small.
 */
export interface Boundary {
  v: number;
  x: number;
  y: number;
  xx: number;
  xy: number;
  yy: number;
  cx: number;
  cy: number;
  q: number;
}

/** Expansion for the component that matters to a tile, or null if none does. */
export function componentTest(origin: CPoint, level: number, texels: number): Boundary | null {
  const prec = Math.max(level + 64, 96);
  const { re, im } = crescale(origin, prec);
  const x = feToNumber(bigToFloatExp(re, prec));
  const y = feToNumber(bigToFloatExp(im, prec));
  const px = 2 ** -level;
  const size = px * texels;
  // Both components together live in this box.
  if (x > 0.4 || x + size < -1.26 || y > 0.66 || y + size < -0.66) return null;
  const sh = BigInt(prec);
  const mul = (a: bigint, b: bigint): bigint => (a * b) >> sh;

  let f: bigint;
  let g: Omit<Boundary, 'v'>;
  if (x + size / 2 < -0.75) {
    // (x+1)² + y² − 1/16
    const u = re + bigFromNumber(1, prec);
    f = mul(u, u) + mul(im, im) - bigFromNumber(0.0625, prec);
    g = { x: 2 * (x + 1), y: 2 * y, xx: 1, xy: 0, yy: 1, cx: 0, cy: 0, q: 0 };
  } else {
    // p·(p + u) − y²/4 with u = x − 1/4 and p = u² + y²
    const u = re - bigFromNumber(0.25, prec);
    const v = feToNumber(bigToFloatExp(u, prec));
    const p = v * v + y * y;
    const big = mul(u, u) + mul(im, im);
    f = mul(big, big + u) - (mul(im, im) >> 2n);
    g = {
      x: 4 * v * p + 2 * v * v + p,
      y: y * (4 * p + 2 * v - 0.5),
      xx: 2 * p + 4 * v * v + 3 * v,
      xy: 8 * v * y + 2 * y,
      yy: 2 * p + 4 * y * y + v - 0.25,
      cx: 4 * v + 1,
      cy: 4 * y,
      q: 1,
    };
  }
  // Scale so that the gradient is one per texel.
  const slope = Math.hypot(g.x, g.y);
  if (!(slope > 1e-12)) return null; // exactly on the cusp: leave it to the iteration
  const k = 1 / slope;
  const out: Boundary = {
    v: feToNumber(bigToFloatExp(f, prec)) * k / px,
    x: g.x * k, y: g.y * k,
    xx: g.xx * k * px, xy: g.xy * k * px, yy: g.yy * k * px,
    cx: g.cx * k * px * px, cy: g.cy * k * px * px,
    q: g.q * k * px ** 3,
  };
  // Certainly outside?
  const t = texels;
  const reach = (Math.abs(out.x) + Math.abs(out.y)) * t + (Math.abs(out.xx) + Math.abs(out.xy) + Math.abs(out.yy)) * t * t
    + 2 * (Math.abs(out.cx) + Math.abs(out.cy)) * t ** 3;
  return out.v > reach ? null : out;
}

export function evaluate(b: Boundary, i: number, j: number): number {
  const r = i * i + j * j;
  return b.v + b.x * i + b.y * j + b.xx * i * i + b.xy * i * j + b.yy * j * j + r * (b.cx * i + b.cy * j) + b.q * r * r;
}
