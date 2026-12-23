/**
 * Escape-time evaluation on the CPU.
 *
 *  · `escapeExact`   plain z² + c in arbitrary precision. No perturbation, no
 *                    approximation. Slow, and therefore the ground truth.
 *  · `Perturbation`  the same algorithm the GPU runs (perturbation + rebasing +
 *                    BLA), in double precision. Used to scout ahead cheaply.
 */

import { bigToNumber, crescale, type CPoint } from './bigfixed';
import { BAILOUT_LOG2, BAILOUT_SQ, BLA_MAX_LEVEL, BLA_MIN_LEVEL } from './constants';
import { exponentOf } from './floatexp';
import type { ReferenceOrbit } from './orbit';
import { slice, type Task } from './task';

export const enum Status {
  /** Iteration budget exhausted without a verdict. */
  Unresolved = 0,
  Escaped = 1,
  /** The orbit is attracted to a cycle: the point belongs to the set. */
  Interior = 2,
}

export interface PixelResult {
  status: Status;
  /** First n with |z_n| > B. */
  n: number;
  /** Smooth (continuous) iteration count, in (n, n+1]. */
  nu: number;
  /** log2 of the exterior distance estimate, in units of the pixel size. */
  logDE: number;
  /** Direction in which the potential rises, radians. */
  angle: number;
  /** Loop passes actually executed (BLA jumps count once). */
  steps: number;
}

/** Continuous iteration count from the first |z|² beyond the bailout. */
export function smoothNu(n: number, r2: number): number {
  return n + 1 - Math.log2((0.5 * Math.log2(r2)) / BAILOUT_LOG2);
}

/**
 * Log-multiplier threshold below which an orbit is certainly attracted to a
 * cycle. Exterior orbits can dip polynomially (≈ n⁻²) while squeezing past a
 * parabolic point, hence the 2·log2 n term.
 */
export function interiorThreshold(n: number): number {
  return -(24 + 2 * Math.log2(n + 1));
}

export interface ExactResult {
  escaped: boolean;
  n: number;
  nu: number;
  /** log2 of the exterior distance estimate in absolute units (−∞ if not escaped). */
  logDE: number;
}

/**
 * Plain arbitrary-precision iteration of one point. The orbit is computed at full
 * precision; the derivative, needed only for the distance estimate, in doubles
 * with a separate exponent.
 */
export function* escapeExact(c: CPoint, prec: number, maxIter: number): Task<ExactResult> {
  const { re: cr, im: ci } = crescale(c, prec);
  const sh = BigInt(prec);
  const sh1 = BigInt(prec - 1);
  const drop = BigInt(prec - 60);
  let zr = 0n;
  let zi = 0n;
  let x = 0;
  let y = 0;
  let dx = 0;
  let dy = 0;
  let de = 0;
  let n = 0;
  while (n < maxIter && x * x + y * y <= 4) {
    if ((n & 127) === 127 && slice.expired()) yield;
    const t = 2 * (x * dx - y * dy) + rel(-de);
    dy = 2 * (x * dy + y * dx);
    dx = t;
    const a = Math.max(Math.abs(dx), Math.abs(dy));
    if (a > 2 ** 300) {
      const k = exponentOf(a);
      dx *= 2 ** -k;
      dy *= 2 ** -k;
      de += k;
    }
    const r2 = (zr * zr) >> sh;
    const i2 = (zi * zi) >> sh;
    zi = ((zr * zi) >> sh1) + ci;
    zr = r2 - i2 + cr;
    x = Number(zr >> drop) * 2 ** -60;
    y = Number(zi >> drop) * 2 ** -60;
    n++;
  }
  if (x * x + y * y <= 4) return { escaped: false, n, nu: n, logDE: -Infinity };
  // Beyond radius 2 the orbit is monotone and doubles are plenty.
  const cx = bigToNumber(cr, prec);
  const cy = bigToNumber(ci, prec);
  while (x * x + y * y <= BAILOUT_SQ) {
    const t = 2 * (x * dx - y * dy) + rel(-de);
    dy = 2 * (x * dy + y * dx);
    dx = t;
    const u = x * x - y * y + cx;
    y = 2 * x * y + cy;
    x = u;
    n++;
  }
  const r2 = x * x + y * y;
  const logR = 0.5 * Math.log2(r2);
  const logD = de + 0.5 * Math.log2(dx * dx + dy * dy);
  return { escaped: true, n, nu: smoothNu(n, r2), logDE: logR + Math.log2(logR * Math.LN2) - logD };
}

/** 2^k with cheap clamping for relative scales. */
function rel(k: number): number {
  return k < -1070 ? 0 : 2 ** k;
}

export class Perturbation {
  readonly result: PixelResult = { status: Status.Unresolved, n: 0, nu: 0, logDE: 0, angle: 0, steps: 0 };

  constructor(readonly orbit: ReferenceOrbit) {}

  /**
   * Evaluate the pixel at C + (dx + i·dy)·2^de. `pxLog2` is the pixel size used
   * to normalise the distance estimate.
   */
  run(dx: number, dy: number, de: number, pxLog2: number, maxIter: number, maxSteps = Infinity): PixelResult {
    const { x: X, y: Y, e: E, length, bla } = this.orbit;
    const T = bla.table;
    const last = length - 1;
    const pxm = 2 ** (pxLog2 - de);

    // δ = (wx + i·wy)·2^e, and D = px·dδ/dc shares the exponent.
    let wx = 0;
    let wy = 0;
    let Dx = 0;
    let Dy = 0;
    let e = de;
    let s = rel(e);
    let cx = dx;
    let cy = dy;
    let cp = pxm;
    let n = 0;
    let m = 0;
    let L = 0;
    let steps = 0;
    const out = this.result;

    while (n < maxIter && steps < maxSteps) {
      steps++;
      let jumped = false;
      if (m > 0 && ((m - 1) & ((1 << BLA_MIN_LEVEL) - 1)) === 0) {
        const ld = e + 0.5 * Math.log2(wx * wx + wy * wy);
        const lc = de + 0.5 * Math.log2(dx * dx + dy * dy);
        let best = -1;
        let bestO = 0;
        for (let lev = BLA_MIN_LEVEL; lev <= BLA_MAX_LEVEL; lev++) {
          const span = 2 ** lev;
          if ((m - 1) % span !== 0 || m + span > last) break;
          const slot = (2 * ((m - 1) / span) + 1) * 2 ** (lev - BLA_MIN_LEVEL) - 1;
          const o = slot * 8;
          if (ld < T[o + 6]! && lc < T[o + 7]!) {
            best = lev;
            bestO = o;
          } else break;
        }
        if (best >= 0) {
          const ax = T[bestO]!;
          const ay = T[bestO + 1]!;
          const bx = T[bestO + 2]!;
          const by = T[bestO + 3]!;
          const ea = T[bestO + 4]! + e;
          const eb = T[bestO + 5]! + de;
          const en = Math.max(ea, eb);
          const fa = rel(ea - en);
          const fb = rel(eb - en);
          const tx = (ax * wx - ay * wy) * fa + (bx * dx - by * dy) * fb;
          const ty = (ax * wy + ay * wx) * fa + (bx * dy + by * dx) * fb;
          const ux = (ax * Dx - ay * Dy) * fa + bx * pxm * fb;
          const uy = (ax * Dy + ay * Dx) * fa + by * pxm * fb;
          wx = tx;
          wy = ty;
          Dx = ux;
          Dy = uy;
          e = en;
          L += T[bestO + 4]! + 0.5 * Math.log2(ax * ax + ay * ay);
          const span = 2 ** best;
          m += span;
          n += span;
          jumped = true;
          // Renormalise.
          const a = Math.max(Math.abs(wx), Math.abs(wy), Math.abs(Dx), Math.abs(Dy));
          if (a > 0) {
            const k = exponentOf(a);
            const f = 2 ** -k;
            wx *= f;
            wy *= f;
            Dx *= f;
            Dy *= f;
            e += k;
          }
          s = rel(e);
          const q = 2 ** Math.min(1000, de - e);
          cx = dx * q;
          cy = dy * q;
          cp = pxm * q;
        }
      }
      if (!jumped) {
        const ze = E[m]!;
        if (ze === 0) {
          const ddx = wx * s;
          const ddy = wy * s;
          const tx = 2 * X[m]! + ddx;
          const ty = 2 * Y[m]! + ddy;
          const zx = tx + ddx;
          const zy = ty + ddy;
          const ux = zx * Dx - zy * Dy + cp;
          Dy = zx * Dy + zy * Dx;
          Dx = ux;
          const vx = tx * wx - ty * wy + cx;
          wy = tx * wy + ty * wx + cy;
          wx = vx;
          L += 0.5 * Math.log2(zx * zx + zy * zy);
        } else {
          // Z is tiny or zero: every term may matter, align exponents explicitly.
          const et = Math.max(ze + 1, e);
          const f = rel(e - et);
          const g = rel(ze + 1 - et);
          const tx = X[m]! * g + wx * f;
          const ty = Y[m]! * g + wy * f;
          const zx = tx + wx * f;
          const zy = ty + wy * f;
          const ea = e + et;
          const en = Math.max(ea, de);
          const fa = rel(ea - en);
          const fb = rel(de - en);
          const ux = (zx * Dx - zy * Dy) * fa + pxm * fb;
          Dy = (zx * Dy + zy * Dx) * fa;
          Dx = ux;
          const vx = (tx * wx - ty * wy) * fa + dx * fb;
          wy = (tx * wy + ty * wx) * fa + dy * fb;
          wx = vx;
          // The multiplier is the derivative along the orbit of c itself: it starts at z₁.
          if (n > 0) L += et + 0.5 * Math.log2(zx * zx + zy * zy);
          e = en;
          s = rel(e);
          const q = 2 ** Math.min(1000, de - e);
          cx = dx * q;
          cy = dy * q;
          cp = pxm * q;
        }
        m++;
        n++;
        const a = Math.max(Math.abs(wx), Math.abs(wy), Math.abs(Dx), Math.abs(Dy));
        if ((a > 2 ** 200 || a < 2 ** -200) && a > 0) {
          const k = exponentOf(a);
          const f = 2 ** -k;
          wx *= f;
          wy *= f;
          Dx *= f;
          Dy *= f;
          e += k;
          s = rel(e);
          const q = 2 ** Math.min(1000, de - e);
          cx = dx * q;
          cy = dy * q;
          cp = pxm * q;
        }
      }

      if (L < -24 && L < interiorThreshold(n)) {
        out.status = Status.Interior;
        out.n = n;
        out.nu = n;
        out.logDE = 0;
        out.steps = steps;
        return out;
      }

      // Full value z = Z + δ at a common exponent ec. Z may be tiny while δ is not,
      // so escape has to be tested in either case.
      const ze = E[m]!;
      let zx: number;
      let zy: number;
      let ddx: number;
      let ddy: number;
      let ec = 0;
      let f = s;
      if (ze === 0) {
        ddx = wx * s;
        ddy = wy * s;
        zx = X[m]! + ddx;
        zy = Y[m]! + ddy;
      } else {
        ec = Math.max(ze, e);
        f = rel(e - ec);
        const g = rel(ze - ec);
        ddx = wx * f;
        ddy = wy * f;
        zx = X[m]! * g + ddx;
        zy = Y[m]! * g + ddy;
      }
      const r2 = zx * zx + zy * zy;
      if (ec > -100 && r2 * rel(2 * ec) > BAILOUT_SQ) {
        const logR = ec + 0.5 * Math.log2(r2);
        out.status = Status.Escaped;
        out.n = n;
        out.nu = n + 1 - Math.log2(logR / BAILOUT_LOG2);
        out.logDE = logR + Math.log2(logR * Math.LN2) - (e + 0.5 * Math.log2(Dx * Dx + Dy * Dy));
        out.angle = Math.atan2(zy * Dx - zx * Dy, zx * Dx + zy * Dy);
        out.steps = steps;
        return out;
      }
      // Rebase onto the start of the orbit whenever z has become smaller than δ.
      if (r2 < ddx * ddx + ddy * ddy || m === last) {
        wx = zx;
        wy = zy;
        Dx *= f;
        Dy *= f;
        e = ec;
        m = 0;
        const a = Math.max(Math.abs(wx), Math.abs(wy), Math.abs(Dx), Math.abs(Dy));
        if (a > 0) {
          const k = exponentOf(a);
          const h = 2 ** -k;
          wx *= h;
          wy *= h;
          Dx *= h;
          Dy *= h;
          e += k;
        }
        s = rel(e);
        const q = 2 ** Math.min(1000, de - e);
        cx = dx * q;
        cy = dy * q;
        cp = pxm * q;
      }
    }
    out.status = Status.Unresolved;
    out.n = n;
    out.nu = n;
    out.logDE = 0;
    out.steps = steps;
    return out;
  }
}
