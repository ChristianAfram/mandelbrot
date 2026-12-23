/**
 * Pinning down minibrots at full precision.
 *
 * A nucleus of period p is a root of z_p(c) = 0 — the centre of a miniature copy
 * of the whole set. The explorer aims at nuclei because (a) the structure around
 * them is the richest and most symmetric in the set, (b) their orbit is exactly
 * periodic, so a reference of length p serves any number of iterations, and
 * (c) their size is known in advance, which is what lets the autopilot plan a
 * descent instead of drifting into empty space.
 */

import { help, type ArriveArgs, type Arrival } from './assist';
import { bigToFloatExp, crescale, shiftBig, type CPoint } from './bigfixed';
import { exponentOf, feLog2 } from './floatexp';
import { Derivative, Narrow } from './narrow';
import { slice, wait, type Task } from './task';

/** Bits a derivative in double precision can be trusted for after a long orbit. */
const DOUBLE_BITS = 44;

interface Step {
  /** Newton correction z_p / z_p′ with as many fractional bits as the point. */
  re: bigint;
  im: bigint;
  /** log2 of its size. */
  log2: number;
}

/** Follow z and z′ over one period. Null if the point escapes on the way. */
export function* arrive({ center, period, bits, long }: ArriveArgs): Task<Arrival | null> {
  const { re: cr, im: ci, prec } = center;
  const sh = BigInt(prec);
  const sh1 = BigInt(prec - 1);
  const z = new Narrow(prec);
  const D = new Derivative();
  let zr = 0n;
  let zi = 0n;
  // z′ = (Dr + i·Di)·2^(De − bits); the double-precision copy supplies the exponents.
  let Dr = 0n;
  let Di = 0n;
  let De = 0;
  for (let n = 1; n <= period; n++) {
    if ((n & 63) === 0 && slice.expired()) yield;
    D.step(z.x, z.y, z.e);
    if (long) {
      const after = D.e + exponentOf(Math.max(Math.abs(D.x), Math.abs(D.y)));
      const tiny = z.x === 0 && z.y === 0 ? 0 : z.e + exponentOf(Math.max(Math.abs(z.x), Math.abs(z.y)));
      const cut = Math.max(0, prec - bits + tiny);
      const a = zr >> BigInt(cut);
      const b = zi >> BigInt(cut);
      const down = prec - cut - De + after - 1;
      const k = Dr * (a + b);
      const re = k - b * (Dr + Di);
      const im = k + a * (Di - Dr);
      Dr = down >= 0 ? re >> BigInt(down) : re << BigInt(-down);
      Di = down >= 0 ? im >> BigInt(down) : im << BigInt(-down);
      if (after <= bits) Dr += 1n << BigInt(bits - after);
      De = after;
    }
    const t = ((zr + zi) * (zr - zi)) >> sh;
    zi = ((zr * zi) >> sh1) + ci;
    zr = t + cr;
    z.set(zr, zi);
    if (z.gone) return null;
  }
  return { zr, zi, Dr, Di, De, x: D.x, y: D.y, e: D.e };
}

/**
 * z_p(c) / z_p′(c), working with `prec` fractional bits for z and `bits`
 * significant bits for z′. The derivative decides how much a Newton step gains,
 * so a double would limit every step to 50 bits however deep the nucleus lies.
 */
function* newtonStep(c: CPoint, period: number, prec: number, bits: number): Task<Step | null> {
  const long = bits > DOUBLE_BITS;
  const args = { center: crescale(c, prec), period, bits, long };
  const arrival = help.assistant ? yield* wait(help.assistant.arrive(args)) : yield* arrive(args);
  if (!arrival) return null;
  const { zr, zi, x, y, e, ...D } = arrival;
  let { Dr, Di, De } = D;
  if (!long) {
    // The mantissas of the double are as good as any other integers.
    const k = exponentOf(Math.max(Math.abs(x), Math.abs(y)));
    Dr = BigInt(Math.round(x * 2 ** (60 - k)));
    Di = BigInt(Math.round(y * 2 ** (60 - k)));
    De = e + k;
  }
  const scale = long ? bits : 60;
  const den = Dr * Dr + Di * Di;
  if (den === 0n) return null;
  // z / z′ = (zr + i·zi)(Dr − i·Di) / |D|² · 2^(scale − De − prec), wanted in units of 2^-c.prec.
  const up = scale - De - prec + c.prec;
  const extra = Math.max(0, -up);
  const shift = BigInt(up + extra);
  const re = shiftBig(((zr * Dr + zi * Di) << shift) / den, -extra);
  const im = shiftBig(((zi * Dr - zr * Di) << shift) / den, -extra);
  return { re, im, log2: Math.max(feLog2(bigToFloatExp(re, c.prec)), feLog2(bigToFloatExp(im, c.prec))) };
}

/**
 * Newton iteration to full precision. Returns null if it wanders or stalls.
 *
 * Every step doubles the number of correct digits, and works with only as many
 * as it can make use of, so the whole solution costs little more than the last step.
 *
 * @param leashLog2 log2 of how far the nucleus may be away
 * @param sizeLog2 log2 of the size of the minibrot, if known: from anywhere
 *                 inside it, Newton's method converges quadratically
 */
export function* solveNucleus(
  start: CPoint, period: number, prec: number, leashLog2: number, sizeLog2 = -Infinity, maxSteps = 64,
): Task<CPoint | null> {
  let c = crescale(start, prec);
  let last = Infinity;
  // The first step learns how far off the starting point is.
  let work = prec;
  let bits = DOUBLE_BITS;
  for (let i = 0; i < maxSteps; i++) {
    const s = yield* newtonStep(c, period, work, bits);
    if (!s || s.log2 > leashLog2 + 1) return null;
    c = { re: c.re - s.re, im: c.im - s.im, prec };
    // What is left: the square of the error, or what the derivative did not resolve.
    const left = Math.max(2 * s.log2 - sizeLog2, s.log2 - bits + 4);
    if (s.log2 < -(prec - 12) || left < -(prec - 8)) return c;
    // Rounding floor: corrections have stopped shrinking near full precision.
    if (s.log2 > last - 1 && s.log2 < -(prec * 0.8)) return c;
    last = s.log2;
    const expected = Math.max(2 * s.log2 - leashLog2, s.log2 - bits);
    bits = Math.min(prec, Math.max(DOUBLE_BITS, Math.ceil(leashLog2 - expected) + 24));
    work = Math.min(prec, Math.ceil(bits - expected) + 96);
  }
  return null;
}
