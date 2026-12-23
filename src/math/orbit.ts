/**
 * High-precision reference orbit Z₀ = 0, Z₁ = C, Z₂ = C² + C, …
 *
 * This is the only place where full precision is needed: every pixel is computed
 * as a small difference from this orbit. The orbit is resumable, so the worker
 * can stream it to the GPU in chunks and extend it on demand.
 */

import type { OrbitData } from './assist';
import { crescale, type CPoint } from './bigfixed';
import { BlaBuilder } from './bla';
import { BAILOUT_SQ, ZERO_EXP } from './constants';
import { Narrow } from './narrow';

export type OrbitEnd = 'open' | 'escaped' | 'periodic' | 'limit';

export class ReferenceOrbit {
  /** Orbit in double precision: value = (x + iy)·2^e, with e = 0 for ordinary entries. */
  x: Float64Array;
  y: Float64Array;
  e: Int32Array;
  length = 0;
  end: OrbitEnd = 'open';
  readonly bla = new BlaBuilder();
  readonly center: CPoint;

  private zr = 0n;
  private zi = 0n;
  /** Once |Z| > 4 the rest of the orbit is trivially well conditioned. */
  private loose = false;

  constructor(
    center: CPoint,
    prec: number,
    /** Exact period when C is a nucleus; the orbit then closes on itself. */
    readonly period = 0,
    readonly maxLength = 1 << 24,
  ) {
    this.center = crescale(center, prec);
    const cap = Math.min(maxLength, period > 0 ? period + 1 : 4096);
    this.x = new Float64Array(cap);
    this.y = new Float64Array(cap);
    this.e = new Int32Array(cap);
    this.append(0, 0, ZERO_EXP);
  }

  /** Iterate until `target` entries exist, the orbit ends, or the deadline passes. */
  advance(target: number, deadline = Infinity): void {
    if (this.end !== 'open') return;
    const { re: cr, im: ci, prec } = this.center;
    const sh = BigInt(prec);
    const sh1 = BigInt(prec - 1);
    const z = new Narrow(prec);
    const goal = Math.min(target, this.maxLength);
    let zr = this.zr;
    let zi = this.zi;

    while (this.length < goal) {
      if (this.loose) {
        this.finishEscape();
        break;
      }
      if ((this.length & 63) === 0 && performance.now() > deadline) break;
      const t = ((zr + zi) * (zr - zi)) >> sh;
      zi = ((zr * zi) >> sh1) + ci;
      zr = t + cr;

      if (this.period > 0 && this.length === this.period) {
        // C is a nucleus: Z_p = 0 up to rounding of C itself.
        this.append(0, 0, ZERO_EXP);
        this.end = 'periodic';
        break;
      }
      z.set(zr, zi);
      this.append(z.x, z.y, z.e);
      if (z.e === 0 && z.x * z.x + z.y * z.y > 16) this.loose = true;
    }
    this.zr = zr;
    this.zi = zi;
    if (this.end === 'open' && this.length >= this.maxLength) this.end = 'limit';
  }

  /** Take over what someone else has computed for the same point. It cannot be continued here. */
  adopt({ x, y, e, end, table }: OrbitData): void {
    this.x = x;
    this.y = y;
    this.e = e;
    this.length = x.length;
    this.end = end;
    this.bla.adopt(table);
  }

  private finishEscape(): void {
    const cx = this.x[1]!;
    const cy = this.y[1]!;
    let zx = this.x[this.length - 1]!;
    let zy = this.y[this.length - 1]!;
    while (zx * zx + zy * zy <= BAILOUT_SQ) {
      const t = zx * zx - zy * zy + cx;
      zy = 2 * zx * zy + cy;
      zx = t;
      this.append(zx, zy, 0);
    }
    this.end = 'escaped';
  }

  private append(x: number, y: number, e: number): void {
    const n = this.length;
    if (n >= this.x.length) this.grow();
    this.x[n] = x;
    this.y[n] = y;
    this.e[n] = e;
    this.length = n + 1;
    // The step (n−1 → n) is complete; index 0 is never linear because Z₀ = 0.
    if (n >= 2) this.bla.push(this.x[n - 1]!, this.y[n - 1]!, this.e[n - 1]!);
  }

  private grow(): void {
    const cap = this.x.length * 2;
    const x = new Float64Array(cap);
    const y = new Float64Array(cap);
    const e = new Int32Array(cap);
    x.set(this.x);
    y.set(this.y);
    e.set(this.e);
    this.x = x;
    this.y = y;
    this.e = e;
  }

  /** Entries [from, to) packed for the GPU: x, y, exponent, unused. */
  packTexels(from: number, to: number): Float32Array {
    const out = new Float32Array((to - from) * 4);
    for (let i = from, o = 0; i < to; i++, o += 4) {
      out[o] = this.x[i]!;
      out[o + 1] = this.y[i]!;
      out[o + 2] = this.e[i]!;
    }
    return out;
  }
}
