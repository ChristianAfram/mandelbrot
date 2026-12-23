/**
 * Locating minibrots exactly.
 *
 * A nucleus of period p is a root of z_p(c) = 0 — the centre of a miniature copy
 * of the whole set. The explorer aims at nuclei because (a) the structure around
 * them is the richest and most symmetric in the set, (b) their orbit is exactly
 * periodic, so a reference of length p serves any number of iterations, and
 * (c) their size is known in advance, which is what lets the autopilot plan a
 * descent instead of drifting into empty space.
 */

import { bigFromFloatExp, bigToFloatExp, crescale, type CPoint } from './bigfixed';
import { exponentOf, feNormalize, type FloatExp } from './floatexp';
import { slice, type Task } from './task';

const TOP = 62;
const TOP_SCALE = 2 ** -TOP;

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
  const drop = BigInt(prec - TOP);
  let zr = 0n;
  let zi = 0n;
  let x = 0;
  let y = 0;
  let dx = 0;
  let dy = 0;
  let de = 0;
  for (let n = 1; n <= maxPeriod; n++) {
    if ((n & 127) === 0 && slice.expired()) yield;
    // D ← 2zD + 1
    const tx = 2 * (x * dx - y * dy) + (de > 1000 ? 0 : 2 ** -de);
    dy = 2 * (x * dy + y * dx);
    dx = tx;
    const a = Math.max(Math.abs(dx), Math.abs(dy));
    if (a > 1e100 || (a < 1e-100 && a > 0)) {
      const k = exponentOf(a);
      dx *= 2 ** -k;
      dy *= 2 ** -k;
      de += k;
    }
    const r2 = (zr * zr) >> sh;
    const i2 = (zi * zi) >> sh;
    zi = ((zr * zi) >> sh1) + ci;
    zr = r2 - i2 + cr;
    x = Number(zr >> drop) * TOP_SCALE;
    y = Number(zi >> drop) * TOP_SCALE;
    const mag2 = x * x + y * y;
    if (mag2 > 1e6) return null;
    const lz = mag2 > 1e-24 ? 0.5 * Math.log2(mag2) : logAbs(zr, zi, prec);
    const step = lz - (de + 0.5 * Math.log2(dx * dx + dy * dy));
    if (step < radiusLog2) return { period: n, stepLog2: step };
  }
  return null;
}

function logAbs(zr: bigint, zi: bigint, prec: number): number {
  const a = bigToFloatExp(zr, prec);
  const b = bigToFloatExp(zi, prec);
  const la = a.m === 0 ? -Infinity : a.e + Math.log2(Math.abs(a.m));
  const lb = b.m === 0 ? -Infinity : b.e + Math.log2(Math.abs(b.m));
  return Math.max(la, lb);
}

/** z_p(c) and its derivative; the derivative needs only double precision. */
function* evaluate(c: CPoint, period: number): Task<{ zr: bigint; zi: bigint; dx: number; dy: number; de: number }> {
  const { re: cr, im: ci, prec } = c;
  const sh = BigInt(prec);
  const sh1 = BigInt(prec - 1);
  const drop = BigInt(prec - TOP);
  let zr = 0n;
  let zi = 0n;
  let x = 0;
  let y = 0;
  let dx = 0;
  let dy = 0;
  let de = 0;
  for (let n = 1; n <= period; n++) {
    if ((n & 127) === 0 && slice.expired()) yield;
    const tx = 2 * (x * dx - y * dy) + (de > 1000 ? 0 : 2 ** -de);
    dy = 2 * (x * dy + y * dx);
    dx = tx;
    const a = Math.max(Math.abs(dx), Math.abs(dy));
    if (a > 1e100 || (a < 1e-100 && a > 0)) {
      const k = exponentOf(a);
      dx *= 2 ** -k;
      dy *= 2 ** -k;
      de += k;
    }
    const r2 = (zr * zr) >> sh;
    const i2 = (zi * zi) >> sh;
    zi = ((zr * zi) >> sh1) + ci;
    zr = r2 - i2 + cr;
    x = Number(zr >> drop) * TOP_SCALE;
    y = Number(zi >> drop) * TOP_SCALE;
  }
  return { zr, zi, dx, dy, de };
}

export interface NewtonState {
  c: CPoint;
  /** log2 of the last correction. */
  stepLog2: number;
  converged: boolean;
}

/** One Newton step towards the nucleus of the given period. */
export function* newtonStep(c: CPoint, period: number): Task<NewtonState> {
  const { zr, zi, dx, dy, de } = yield* evaluate(c, period);
  const a = bigToFloatExp(zr, c.prec);
  const b = bigToFloatExp(zi, c.prec);
  if (a.m === 0 && b.m === 0) return { c, stepLog2: -Infinity, converged: true };
  const e = Math.max(a.m === 0 ? -Infinity : a.e, b.m === 0 ? -Infinity : b.e);
  const x = a.m === 0 || e - a.e > 1000 ? 0 : a.m * 2 ** (a.e - e);
  const y = b.m === 0 || e - b.e > 1000 ? 0 : b.m * 2 ** (b.e - e);
  // (x + iy)·2^e / ((dx + i·dy)·2^de)
  const k = exponentOf(Math.max(Math.abs(dx), Math.abs(dy)));
  const ux = dx * 2 ** -k;
  const uy = dy * 2 ** -k;
  const den = ux * ux + uy * uy;
  const qx: FloatExp = feNormalize((x * ux + y * uy) / den, e - de - k);
  const qy: FloatExp = feNormalize((y * ux - x * uy) / den, e - de - k);
  const next: CPoint = {
    re: c.re - bigFromFloatExp(qx, c.prec),
    im: c.im - bigFromFloatExp(qy, c.prec),
    prec: c.prec,
  };
  const step = Math.max(
    qx.m === 0 ? -Infinity : qx.e + Math.log2(Math.abs(qx.m)),
    qy.m === 0 ? -Infinity : qy.e + Math.log2(Math.abs(qy.m)),
  );
  return { c: next, stepLog2: step, converged: step < -(c.prec - 12) };
}

/**
 * Newton iteration to full precision. Returns null if it wanders or stalls.
 * @param sizeLog2 size of the minibrot, if known. Newton converges quadratically
 *                 from anywhere inside it, which saves the last evaluation.
 */
export function* solveNucleus(
  c: CPoint, period: number, prec: number, maxDriftLog2: number, sizeLog2 = -Infinity, maxSteps = 64,
): Task<CPoint | null> {
  let cur = crescale(c, prec);
  let prev = Infinity;
  for (let i = 0; i < maxSteps; i++) {
    const s = yield* newtonStep(cur, period);
    if (s.stepLog2 > maxDriftLog2 + 1) return null;
    cur = s.c;
    if (s.converged || 2 * s.stepLog2 - sizeLog2 < -(prec - 8)) return cur;
    // Rounding floor: corrections have stopped shrinking near full precision.
    if (s.stepLog2 > prev - 1 && s.stepLog2 < -(prec * 0.8)) return cur;
    prev = s.stepLog2;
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
  const drop = BigInt(prec - TOP);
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
    const x = 2 * Number(zr >> drop) * TOP_SCALE;
    const y = 2 * Number(zi >> drop) * TOP_SCALE;
    const tx = x * lx - y * ly;
    ly = x * ly + y * lx;
    lx = tx;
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
