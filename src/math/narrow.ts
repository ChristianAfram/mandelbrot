/**
 * Following an arbitrary-precision orbit in double precision.
 *
 * Orbits of deep points pass extremely close to zero: next to a nucleus found at
 * 10^-300, some iterate is of that order too. A conversion that keeps a fixed
 * number of fractional bits would turn it into zero and wipe out the derivative
 * with it, so both carry an exponent of their own.
 */

import { bigToFloatExp } from './bigfixed';
import { TINY_LOG2, ZERO_EXP } from './constants';
import { exponentOf } from './floatexp';

const TOP = 62;
const TOP_SCALE = 2 ** -TOP;
/** Down to here the truncated value still has all 53 bits of a double. */
const PLAIN = 2 ** -9;
/** An orbit this far out never comes back. */
const GONE = 2 ** 64;

/** An iterate as (x + iy)·2^e, with e = 0 unless it is tiny. */
export class Narrow {
  x = 0;
  y = 0;
  e = ZERO_EXP;
  private readonly drop: bigint;

  constructor(private readonly prec: number) {
    this.drop = BigInt(prec - TOP);
  }

  set(zr: bigint, zi: bigint): void {
    const x = Number(zr >> this.drop) * TOP_SCALE;
    const y = Number(zi >> this.drop) * TOP_SCALE;
    if (Math.abs(x) >= PLAIN || Math.abs(y) >= PLAIN) {
      this.x = x;
      this.y = y;
      this.e = 0;
      return;
    }
    const a = bigToFloatExp(zr, this.prec);
    const b = bigToFloatExp(zi, this.prec);
    if (a.m === 0 && b.m === 0) {
      this.x = 0;
      this.y = 0;
      this.e = ZERO_EXP;
      return;
    }
    const top = Math.max(a.m === 0 ? -Infinity : a.e, b.m === 0 ? -Infinity : b.e);
    const e = top > TINY_LOG2 ? 0 : top;
    this.x = a.m === 0 || e - a.e > 1000 ? 0 : a.m * 2 ** (a.e - e);
    this.y = b.m === 0 || e - b.e > 1000 ? 0 : b.m * 2 ** (b.e - e);
    this.e = e;
  }

  /** The orbit has escaped for good. From here on its digits would double with every step. */
  get gone(): boolean {
    return Math.abs(this.x) + Math.abs(this.y) > GONE;
  }

  /** log2 |z| */
  get log2(): number {
    return this.x === 0 && this.y === 0 ? -Infinity : this.e + 0.5 * Math.log2(this.x * this.x + this.y * this.y);
  }
}

/** dz/dc along an orbit, (x + iy)·2^e. */
export class Derivative {
  x = 0;
  y = 0;
  e = 0;

  /** D ← 2zD + 1 for z = (zx + i·zy)·2^ze, the iterate before the step. */
  step(zx: number, zy: number, ze: number): void {
    let e = this.e + ze;
    let x = 2 * (zx * this.x - zy * this.y);
    let y = 2 * (zx * this.y + zy * this.x);
    if (e < -900 || (x === 0 && y === 0)) {
      // The product has vanished next to the 1.
      x = 1;
      y = 0;
      e = 0;
    } else if (e < 1000) {
      x += 2 ** -e;
    }
    const a = Math.max(Math.abs(x), Math.abs(y));
    if (a > 1e60 || a < 1e-60) {
      const k = exponentOf(a);
      x *= 2 ** -k;
      y *= 2 ** -k;
      e += k;
    }
    this.x = x;
    this.y = y;
    this.e = e;
  }

  /** log2 |D| */
  get log2(): number {
    return this.x === 0 && this.y === 0 ? -Infinity : this.e + 0.5 * Math.log2(this.x * this.x + this.y * this.y);
  }
}
