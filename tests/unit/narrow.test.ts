import { describe, expect, it } from 'vitest';
import { bigToFloatExp, cparse } from '../../src/math/bigfixed';
import { Derivative, Narrow } from '../../src/math/narrow';

describe('following an orbit in double precision', () => {
  it('keeps every bit of ordinary iterates', () => {
    const z = new Narrow(400);
    const c = cparse('-0.7436438870371587047521915', '0.1318259042053119704931320', 400);
    z.set(c.re, c.im);
    expect(z.e).toBe(0);
    expect(z.x).toBeCloseTo(-0.7436438870371587, 16);
    expect(z.y).toBeCloseTo(0.13182590420531197, 16);
  });

  it('keeps iterates that are far below the range of a double', () => {
    const z = new Narrow(4000);
    const c = cparse('3e-1000', '-4e-1000', 4000);
    z.set(c.re, c.im);
    expect(z.log2).toBeCloseTo(Math.log2(5) - 1000 * Math.log2(10), 8);
    expect(z.y / z.x).toBeCloseTo(-4 / 3, 14);
    z.set(0n, 0n);
    expect(z.log2).toBe(-Infinity);
  });

  /** z ← z² + c and D ← 2zD + 1, both in big integers. */
  function compare(re: string, im: string, prec: number, steps: number): void {
    const c = cparse(re, im, prec);
    const sh = BigInt(prec);
    let [zr, zi, dr, di] = [0n, 0n, 0n, 0n];
    const z = new Narrow(prec);
    const D = new Derivative();
    let worst = 0;
    for (let n = 0; n < steps; n++) {
      D.step(z.x, z.y, z.e);
      const t = ((2n * (zr * dr - zi * di)) >> sh) + (1n << sh);
      di = (2n * (zr * di + zi * dr)) >> sh;
      dr = t;
      const s = ((zr * zr - zi * zi) >> sh) + c.re;
      zi = ((2n * zr * zi) >> sh) + c.im;
      zr = s;
      z.set(zr, zi);
      const x = bigToFloatExp(dr, prec);
      const y = bigToFloatExp(di, prec);
      const exact = Math.max(x.m === 0 ? -Infinity : x.e + Math.log2(Math.abs(x.m)), y.m === 0 ? -Infinity : y.e + Math.log2(Math.abs(y.m)));
      const mine = D.e + Math.log2(Math.max(Math.abs(D.x), Math.abs(D.y)));
      worst = Math.max(worst, Math.abs(exact - mine));
    }
    expect(worst).toBeLessThan(1e-9);
  }

  it('carries the derivative along ordinary orbits', () => {
    compare('-0.743643887037158704752191506114774', '0.131825904205311970493132056385139', 600, 400);
  });

  it('carries the derivative through a passage close to zero', () => {
    // The orbit of a point 10^-300 beside the centre of the period-2 disc returns to 10^-300 every other step.
    compare('-1', '1e-300', 1400, 60);
  });
});
