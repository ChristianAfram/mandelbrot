/**
 * Properties of nuclei straight from full-precision arithmetic: slow and simple
 * counterparts of the scout's shortcuts, to check them against.
 */

import { crescale, type CPoint } from '../../src/math/bigfixed';
import { exponentOf } from '../../src/math/floatexp';
import { Derivative, Narrow } from '../../src/math/narrow';
import { slice, type Task } from '../../src/math/task';

export interface PeriodHit {
  period: number;
  /** log2 of the Newton step from the probe point to the nucleus. */
  stepLog2: number;
}

/**
 * Lowest period whose nucleus lies (to first order) within 2^radiusLog2 of c:
 * the first n at which one Newton step z_n / z_n' stays inside that disc.
 */
export function* findPeriod(c: CPoint, prec: number, radiusLog2: number, maxPeriod: number): Task<PeriodHit | null> {
  const { re: cr, im: ci } = crescale(c, prec);
  const sh = BigInt(prec);
  const sh1 = BigInt(prec - 1);
  const z = new Narrow(prec);
  const D = new Derivative();
  let zr = 0n;
  let zi = 0n;
  for (let n = 1; n <= maxPeriod; n++) {
    if ((n & 127) === 0 && slice.expired()) yield;
    D.step(z.x, z.y, z.e);
    const r2 = (zr * zr) >> sh;
    const i2 = (zi * zi) >> sh;
    zi = ((zr * zi) >> sh1) + ci;
    zr = r2 - i2 + cr;
    z.set(zr, zi);
    if (z.x * z.x + z.y * z.y > 1e6) return null;
    const step = z.log2 - D.log2;
    if (step < radiusLog2) return { period: n, stepLog2: step };
  }
  return null;
}

export interface NucleusShape {
  /** log2 of the linear size of the minibrot (the whole set has size 1). */
  sizeLog2: number;
  /** Orientation of its cusp axis, radians. */
  angle: number;
}

/** Size and orientation of the minibrot with nucleus c (Munafo / Heiland-Allen). */
export function* nucleusShape(c: CPoint, period: number): Task<NucleusShape> {
  const { re: cr, im: ci, prec } = c;
  const sh = BigInt(prec);
  const sh1 = BigInt(prec - 1);
  const z = new Narrow(prec);
  let zr = 0n;
  let zi = 0n;
  // l = ∏ 2z_k, b = Σ 1/l
  let lx = 1;
  let ly = 0;
  let le = 0;
  let bx = 1;
  let by = 0;
  for (let n = 1; n < period; n++) {
    if ((n & 127) === 0 && slice.expired()) yield;
    const r2 = (zr * zr) >> sh;
    const i2 = (zi * zi) >> sh;
    zi = ((zr * zi) >> sh1) + ci;
    zr = r2 - i2 + cr;
    z.set(zr, zi);
    const tx = 2 * (z.x * lx - z.y * ly);
    ly = 2 * (z.x * ly + z.y * lx);
    lx = tx;
    le += z.e;
    const a = Math.max(Math.abs(lx), Math.abs(ly));
    if (a > 1e100 || (a < 1e-100 && a > 0)) {
      const k = exponentOf(a);
      lx *= 2 ** -k;
      ly *= 2 ** -k;
      le += k;
    }
    if (le < 1000) {
      const den = lx * lx + ly * ly;
      const f = 2 ** -le / den;
      bx += lx * f;
      by -= ly * f;
    }
  }
  // size = 1 / (b · l²)
  const l2x = lx * lx - ly * ly;
  const l2y = 2 * lx * ly;
  const vx = bx * l2x - by * l2y;
  const vy = bx * l2y + by * l2x;
  return { sizeLog2: -(0.5 * Math.log2(vx * vx + vy * vy) + 2 * le), angle: -Math.atan2(vy, vx) };
}

/** log2 |z_period(c)| by plain iteration at the precision of the point. */
export function residualLog2(c: CPoint, period: number): number {
  const sh = BigInt(c.prec);
  let zr = 0n;
  let zi = 0n;
  for (let n = 0; n < period; n++) {
    const t = ((zr * zr - zi * zi) >> sh) + c.re;
    zi = ((2n * zr * zi) >> sh) + c.im;
    zr = t;
  }
  const z = new Narrow(c.prec);
  z.set(zr, zi);
  return z.log2;
}
