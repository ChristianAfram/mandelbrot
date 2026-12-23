/**
 * Fast reconnaissance around a reference orbit, in double precision.
 *
 * Everything here works on the difference to a known high-precision orbit, so
 * looking for a minibrot at a depth of 10^1000 costs as little as at 10^10: a few
 * nanoseconds per iteration instead of a big-integer multiplication. Results are
 * accurate to about 50 bits relative to the distance from the reference — enough
 * to choose a destination, which is then polished at full precision.
 */

import { exponentOf } from '../math/floatexp';
import type { ReferenceOrbit } from '../math/orbit';
import { slice, type Task } from '../math/task';

/** (x + iy)·2^e */
export interface Offset {
  x: number;
  y: number;
  e: number;
}

export interface Sighting {
  period: number;
  /** Nucleus relative to the reference centre. */
  at: Offset;
  /** log2 of the size of the minibrot. */
  sizeLog2: number;
  angle: number;
}

const rel = (k: number): number => (k < -1070 ? 0 : 2 ** k);

export const offsetLog2 = (o: Offset): number =>
  o.x === 0 && o.y === 0 ? -Infinity : o.e + 0.5 * Math.log2(o.x * o.x + o.y * o.y);

export function addOffsets(a: Offset, b: Offset): Offset {
  const e = Math.max(a.e, b.e);
  const f = rel(a.e - e);
  const g = rel(b.e - e);
  return { x: a.x * f + b.x * g, y: a.y * f + b.y * g, e };
}

/** Walks z_n and dz_n/dc along the orbit of a neighbouring point. */
class Walker {
  /** z = zx + i·zy, times 2^ze */
  zx = 0;
  zy = 0;
  ze = 0;
  /** dz/dc = (Dx + i·Dy)·2^De */
  Dx = 0;
  Dy = 0;
  De = 0;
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

    // D ← 2zD + 1, with the full value z of the current iterate.
    const zf = rel(this.ze) * 2;
    const ax = this.zx * zf;
    const ay = this.zy * zf;
    let Dx = ax * this.Dx - ay * this.Dy + rel(-this.De);
    let Dy = ax * this.Dy + ay * this.Dx;
    const d = Math.max(Math.abs(Dx), Math.abs(Dy));
    if (d > 2 ** 200 || (d < 2 ** -200 && d > 0)) {
      const k = exponentOf(d);
      Dx *= 2 ** -k;
      Dy *= 2 ** -k;
      this.De += k;
    }
    this.Dx = Dx;
    this.Dy = Dy;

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

  /** z / z′, the Newton correction to c, as an offset. */
  get newton(): Offset {
    const den = this.Dx * this.Dx + this.Dy * this.Dy;
    return {
      x: (this.zx * this.Dx + this.zy * this.Dy) / den,
      y: (this.zy * this.Dx - this.zx * this.Dy) / den,
      e: this.ze - this.De,
    };
  }
}

/**
 * Lowest period with a nucleus within 2^radiusLog2 of the point, to first order:
 * the first n whose Newton step stays inside that disc.
 */
export function* lowestPeriod(orbit: ReferenceOrbit, c: Offset, radiusLog2: number, maxPeriod: number): Task<number> {
  const w = new Walker(orbit, c);
  for (let n = 1; n <= maxPeriod; n++) {
    if ((n & 2047) === 0 && slice.expired()) yield;
    w.step();
    const z2 = w.zx * w.zx + w.zy * w.zy;
    const k = 2 * (w.De + radiusLog2 - w.ze);
    const d2 = w.Dx * w.Dx + w.Dy * w.Dy;
    if (k > 900 || z2 < d2 * rel(k)) return n;
    if (z2 > 1e6 && w.escaped) return 0;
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

/** Size and orientation of the minibrot whose nucleus is c. */
export function* measure(orbit: ReferenceOrbit, c: Offset, period: number): Task<{ sizeLog2: number; angle: number }> {
  const w = new Walker(orbit, c);
  let lx = 1;
  let ly = 0;
  let le = 0;
  let bx = 1;
  let by = 0;
  for (let n = 1; n < period; n++) {
    if ((n & 2047) === 0 && slice.expired()) yield;
    w.step();
    const x = 2 * w.zx;
    const y = 2 * w.zy;
    const t = x * lx - y * ly;
    ly = x * ly + y * lx;
    lx = t;
    le += w.ze;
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
  return { sizeLog2: -(0.5 * Math.log2(vx * vx + vy * vy) + 2 * le), angle: -Math.atan2(vy, vx) };
}
