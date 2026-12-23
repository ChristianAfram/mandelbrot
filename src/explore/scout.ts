/**
 * Fast reconnaissance around a reference orbit, in double precision.
 *
 * Everything here works on the difference to a known high-precision orbit, so
 * looking for a minibrot at a depth of 10^1000 costs as little as at 10^10: a few
 * nanoseconds per iteration instead of a big-integer multiplication. Results are
 * accurate to about 50 bits relative to the distance from the reference — enough
 * to choose a destination, which is then polished at full precision.
 */

import { bigToFloatExp, csub, type CPoint } from '../math/bigfixed';
import { exponentOf } from '../math/floatexp';
import { Derivative } from '../math/narrow';
import type { ReferenceOrbit } from '../math/orbit';
import { slice, type Task } from '../math/task';

/** (x + iy)·2^e with a whole number e */
export interface Offset {
  x: number;
  y: number;
  e: number;
}

export const CENTRE: Offset = { x: 0, y: 0, e: 0 };

/** A hyperbolic component. */
export interface Component {
  /** log2 of its size, relative to the whole set. */
  sizeLog2: number;
  angle: number;
  /** It is the body of a copy of the whole set, not a disc attached to one. */
  copy: boolean;
}

export interface Sighting {
  period: number;
  /** Nucleus relative to the reference centre. */
  at: Offset;
  sizeLog2: number;
  angle: number;
}

const rel = (k: number): number => (k < -1070 ? 0 : 2 ** k);

export const offsetLog2 = (o: Offset): number =>
  o.x === 0 && o.y === 0 ? -Infinity : o.e + 0.5 * Math.log2(o.x * o.x + o.y * o.y);

/** (x + iy)·2^unitLog2, where the unit may be any real power of two. */
export function offset(x: number, y: number, unitLog2: number): Offset {
  const a = Math.max(Math.abs(x), Math.abs(y));
  if (a === 0) return CENTRE;
  const e = Math.floor(unitLog2);
  const k = exponentOf(a);
  const f = 2 ** (unitLog2 - e - k);
  return { x: x * f, y: y * f, e: e + k };
}

/** Position of a point relative to a reference, to double precision. */
export function relative(p: CPoint, reference: CPoint): Offset {
  const d = csub(p, reference);
  const x = bigToFloatExp(d.re, d.prec);
  const y = bigToFloatExp(d.im, d.prec);
  return addOffsets({ x: x.m, y: 0, e: x.e }, { x: 0, y: y.m, e: y.e });
}

export function addOffsets(a: Offset, b: Offset): Offset {
  if (a.x === 0 && a.y === 0) return b;
  if (b.x === 0 && b.y === 0) return a;
  const e = Math.max(a.e, b.e);
  const f = rel(a.e - e);
  const g = rel(b.e - e);
  return offset(a.x * f + b.x * g, a.y * f + b.y * g, e);
}

/** Walks z_n and dz_n/dc along the orbit of a neighbouring point. */
class Walker {
  /** z = zx + i·zy, times 2^ze */
  zx = 0;
  zy = 0;
  ze = 0;
  readonly D = new Derivative();
  n = 0;
  private m = 0;
  private wx = 0;
  private wy = 0;
  private e: number;

  constructor(private readonly orbit: ReferenceOrbit, private readonly c: Offset) {
    this.e = c.e;
  }

  step(): void {
    const { x: X, y: Y, e: E, length } = this.orbit;
    const { c } = this;
    const last = length - 1;
    let { m, wx, wy, e } = this;

    this.D.step(this.zx, this.zy, this.ze);

    // δ ← (2Z + δ)·δ + δc
    const oe = E[m]!;
    if (oe === 0) {
      const s = rel(e);
      const tx = 2 * X[m]! + wx * s;
      const ty = 2 * Y[m]! + wy * s;
      const q = rel(Math.min(1000, c.e - e));
      const vx = tx * wx - ty * wy + c.x * q;
      wy = tx * wy + ty * wx + c.y * q;
      wx = vx;
    } else {
      const et = Math.max(oe + 1, e);
      const f = rel(e - et);
      const g = rel(oe + 1 - et);
      const tx = X[m]! * g + wx * f;
      const ty = Y[m]! * g + wy * f;
      const ea = e + et;
      const en = Math.max(ea, c.e);
      const fa = rel(ea - en);
      const fb = rel(c.e - en);
      const vx = (tx * wx - ty * wy) * fa + c.x * fb;
      wy = (tx * wy + ty * wx) * fa + c.y * fb;
      wx = vx;
      e = en;
    }
    const a = Math.max(Math.abs(wx), Math.abs(wy));
    if ((a > 2 ** 200 || a < 2 ** -200) && a > 0) {
      const k = exponentOf(a);
      wx *= 2 ** -k;
      wy *= 2 ** -k;
      e += k;
    }
    m++;
    this.n++;

    // z = Z + δ at a common exponent.
    const oz = E[m]!;
    const ec = Math.max(oz, e, -1000);
    const f = rel(e - ec);
    const g = rel(oz - ec);
    const hx = wx * f;
    const hy = wy * f;
    let zx = X[m]! * g + hx;
    let zy = Y[m]! * g + hy;
    let ze = ec;
    if (zx * zx + zy * zy < hx * hx + hy * hy || m === last) {
      if (oz < -1000 || e < -1000) {
        // Extremely small values: redo the sum without the clamp.
        const et = Math.max(oz, e);
        zx = X[m]! * rel(oz - et) + wx * rel(e - et);
        zy = Y[m]! * rel(oz - et) + wy * rel(e - et);
        ze = et;
      }
      wx = zx;
      wy = zy;
      e = ze;
      m = 0;
    }
    this.zx = zx;
    this.zy = zy;
    this.ze = ze;
    this.m = m;
    this.wx = wx;
    this.wy = wy;
    this.e = e;
  }

  get escaped(): boolean {
    return this.ze > -10 && (this.zx * this.zx + this.zy * this.zy) * 4 ** this.ze > 1e6;
  }

  /** z / z′, the Newton correction to c. */
  get newton(): Offset {
    const { D, zx, zy } = this;
    const den = D.x * D.x + D.y * D.y;
    return offset((zx * D.x + zy * D.y) / den, (zy * D.x - zx * D.y) / den, this.ze - D.e);
  }
}

/**
 * Lowest period with a nucleus within 2^radiusLog2 of the point, to first order:
 * the first n whose Newton step stays inside that disc.
 * @param after consider longer periods than this only
 */
export function* lowestPeriod(orbit: ReferenceOrbit, c: Offset, radiusLog2: number, maxPeriod: number, after = 0): Task<number> {
  const w = new Walker(orbit, c);
  for (let n = 1; n <= maxPeriod; n++) {
    if ((n & 2047) === 0 && slice.expired()) yield;
    w.step();
    const z2 = w.zx * w.zx + w.zy * w.zy;
    // Beyond escape the Newton step shrinks as well, but leads nowhere.
    if (z2 > 1e6 && w.escaped) return 0;
    const k = 2 * (w.D.e + radiusLog2 - w.ze);
    const d2 = w.D.x * w.D.x + w.D.y * w.D.y;
    if (n > after && (k > 900 || z2 < d2 * rel(k))) return n;
  }
  return 0;
}

/** Newton iteration in double precision; null if it leaves the disc of 2^driftLog2. */
export function* polish(orbit: ReferenceOrbit, start: Offset, period: number, driftLog2: number): Task<Offset | null> {
  let c = start;
  let prev = Infinity;
  for (let i = 0; i < 40; i++) {
    const w = new Walker(orbit, c);
    for (let n = 0; n < period; n++) {
      if ((n & 2047) === 2047 && slice.expired()) yield;
      w.step();
      if (w.escaped) return null;
    }
    const d = w.newton;
    const step = offsetLog2(d);
    if (step === -Infinity) return c;
    if (!(step < driftLog2 + 1)) return null;
    c = addOffsets(c, { x: -d.x, y: -d.y, e: d.e });
    const gone = addOffsets(c, { x: -start.x, y: -start.y, e: start.e });
    if (offsetLog2(gone) > driftLog2 + 1) return null;
    const scale = Math.max(offsetLog2(c), driftLog2 - 60);
    if (step < scale - 49 || (step > prev - 0.5 && step < driftLog2 - 20)) return c;
    prev = step;
  }
  return null;
}

/**
 * Size, orientation and kind of the component around a nucleus.
 *
 * With l = ∏ 2z_k and b = Σ 1/l the component has the size 1/(b·l²). Whether it is a
 * cardioid, and with it a copy of the whole set, or merely a disc attached to a
 * larger component follows from the second derivatives (Dolotin and Morozov, "On the
 * shapes of elementary domains"): the quantity ε computed here is close to 0 for the
 * one and close to 1 for the other.
 */
export function* measure(orbit: ReferenceOrbit, c: Offset, period: number): Task<Component> {
  const w = new Walker(orbit, c);
  let lx = 1;
  let ly = 0;
  let le = 0;
  let bx = 1;
  let by = 0;
  // Σ l·b/z and Σ l·b²/z, both times 2^-se
  let ex = 0;
  let ey = 0;
  let gx = 0;
  let gy = 0;
  let se = -Infinity;
  for (let n = 1; n < period; n++) {
    if ((n & 2047) === 0 && slice.expired()) yield;
    w.step();
    const { zx, zy, ze } = w;
    const z2 = zx * zx + zy * zy;
    if (z2 > 0) {
      const tx = lx * bx - ly * by;
      const ty = lx * by + ly * bx;
      const ux = (tx * zx + ty * zy) / z2;
      const uy = (ty * zx - tx * zy) / z2;
      const k = le - ze;
      let f = 1;
      if (k > se) {
        const q = rel(se - k);
        ex *= q;
        ey *= q;
        gx *= q;
        gy *= q;
        se = k;
      } else f = rel(k - se);
      ex += ux * f;
      ey += uy * f;
      gx += (ux * bx - uy * by) * f;
      gy += (ux * by + uy * bx) * f;
    }
    const x = 2 * zx;
    const y = 2 * zy;
    const t = x * lx - y * ly;
    ly = x * ly + y * lx;
    lx = t;
    le += ze;
    const a = Math.max(Math.abs(lx), Math.abs(ly));
    if (a > 1e60 || (a < 1e-60 && a > 0)) {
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
  const l2x = lx * lx - ly * ly;
  const l2y = 2 * lx * ly;
  const vx = bx * l2x - by * l2y;
  const vy = bx * l2y + by * l2x;
  const sizeLog2 = -(0.5 * Math.log2(vx * vx + vy * vy) + 2 * le);
  // ε = −(g/2b + e)/(b·l²)
  const b2 = bx * bx + by * by;
  const hx = (gx * bx + gy * by) / (2 * b2) + ex;
  const hy = (gy * bx - gx * by) / (2 * b2) + ey;
  const v2 = vx * vx + vy * vy;
  const scale = -rel(se - 2 * le);
  const real = period > 1 ? ((hx * vx + hy * vy) / v2) * scale : 0;
  return { sizeLog2, angle: -Math.atan2(vy, vx), copy: real < 0.5 };
}
