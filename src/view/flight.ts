/**
 * Smooth travel between two places (van Wijk & Nuij, "Smooth and efficient
 * zooming and panning"): the camera backs out until both ends are within sight,
 * crosses over, and descends. Everything is evaluated in logarithms so a flight
 * may span hundreds or thousands of octaves.
 */

import { bigFromFloatExp, bigToFloatExp, crescale, csub, precisionFor, type CPoint } from '../math/bigfixed';
import { feLog2, feMul, feNormalize } from '../math/floatexp';
import type { Place } from './camera';

const RHO = Math.SQRT2;
const LN2 = Math.LN2;

const logCosh = (x: number): number => Math.abs(x) + Math.log1p(Math.exp(-2 * Math.abs(x))) - LN2;
/** ln sinh(x) for x > 0. */
const logSinh = (x: number): number => (x > 20 ? x - LN2 : Math.log(Math.sinh(x)));

export class Flight {
  /** Total path length in octaves of perceived motion. */
  readonly length: number;
  readonly duration: number;
  private time = 0;
  /** Real time since the start. */
  private elapsed = 0;
  private readonly from: CPoint;
  private readonly to: CPoint;
  private readonly z0: number;
  private readonly z1: number;
  private readonly roll0: number;
  private readonly dRoll: number;
  /** ln of the distance between the ends, in units where the home view has width 1. */
  private readonly lnD: number;
  private readonly r0: number = 0;
  private readonly r1: number = 0;
  private readonly lnPeak: number = 0;

  /** @param span log2 of the viewport's longer side in home units. */
  constructor(from: Place, to: Place, span: number) {
    const prec = Math.max(from.center.prec, to.center.prec, precisionFor(Math.max(from.zoom, to.zoom) + 64));
    this.from = crescale(from.center, prec);
    this.to = crescale(to.center, prec);
    this.z0 = from.zoom;
    this.z1 = to.zoom;
    this.roll0 = from.roll;
    const turn = to.roll - from.roll;
    this.dRoll = turn - Math.round(turn / (2 * Math.PI)) * 2 * Math.PI;

    const d = csub(this.to, this.from);
    const lx = feLog2(bigToFloatExp(d.re, prec));
    const ly = feLog2(bigToFloatExp(d.im, prec));
    const hi = Math.max(lx, ly);
    this.lnD = hi === -Infinity ? -Infinity
      : (hi + 0.5 * Math.log2(1 + 4 ** Math.max(Math.min(lx, ly) - hi, -200)) - span) * LN2;

    const ln0 = -this.z0 * LN2;
    const ln1 = -this.z1 * LN2;
    // A distance far below both view sizes is a pure zoom.
    if (this.lnD < Math.min(ln0, ln1) - 9) {
      this.lnD = -Infinity;
      this.length = Math.abs(this.z1 - this.z0);
    } else {
      this.r0 = Flight.angle(ln0, ln1, this.lnD, 1);
      this.r1 = Flight.angle(ln1, ln0, this.lnD, -1);
      this.lnPeak = ln0 + logCosh(this.r0);
      this.length = (this.r1 - this.r0) / RHO / LN2;
    }
    // Gentle for short hops, faster and faster for long hauls.
    this.duration = 1.1 + 2.6 * Math.log2(1 + this.length / 5);
  }

  /** r = ∓asinh(b), b = (w1² − w0² ± ρ⁴d²) / (2 w ρ² d), from logarithms. */
  private static angle(lnW: number, lnOther: number, lnD: number, side: 1 | -1): number {
    // Factor out the largest magnitude to stay inside double range.
    const terms = [2 * lnOther, 2 * lnW, 2 * lnD + 4 * Math.log(RHO)];
    const top = Math.max(...terms);
    const [o, w, d] = terms.map((t) => Math.exp(t - top)) as [number, number, number];
    const num = side > 0 ? o - w + d : w - o - d;
    if (num === 0) return 0;
    const lnB = Math.log(Math.abs(num)) + top - (LN2 + lnW + 2 * Math.log(RHO) + lnD);
    const asinh = lnB > 20 ? lnB + LN2 : Math.asinh(Math.exp(lnB));
    return -Math.sign(num) * asinh;
  }

  /** Octaves of zooming from one end to the other, at the rate that prevails where nothing moves sideways. */
  get octaves(): number {
    return this.lnD === -Infinity ? this.length : this.length * RHO;
  }

  get destination(): CPoint {
    return this.to;
  }

  get done(): boolean {
    return this.time >= this.duration;
  }

  get progress(): number {
    return Math.min(1, this.time / this.duration);
  }

  /** Signed zoom speed right now, octaves/s. */
  get rate(): number {
    const h = 0.02;
    return (this.at(this.time + h).zoom - this.at(this.time).zoom) / h;
  }

  /**
   * Least pace. A flight slows down so that the picture can keep up, but where that
   * would take for ever, a rough picture on the way is better than no arrival.
   */
  get urge(): number {
    return Math.min(0.7, Math.max(0, (this.elapsed / this.duration - 1.2) * 0.6));
  }

  /** @param pace 0..1, speed relative to the planned one. */
  advance(dt: number, pace = 1): Place {
    this.elapsed += dt;
    this.time += dt * pace;
    return this.at(this.time);
  }

  peek(lead: number): Place {
    return this.at(this.time + lead);
  }

  private at(time: number): Place {
    const t = Math.min(1, Math.max(0, time / this.duration));
    // Quintic ease: zero velocity and acceleration at both ends.
    return this.along(t * t * t * (t * (t * 6 - 15) + 10));
  }

  /** The place at a fraction of the way, 0..1. */
  along(u: number): Place {
    const roll = this.roll0 + this.dRoll * u;
    if (this.lnD === -Infinity) {
      return { center: u < 1 ? this.blend(u) : this.to, zoom: this.z0 + (this.z1 - this.z0) * u, roll };
    }
    if (u >= 1) return { center: this.to, zoom: this.z1, roll };
    const x = this.r0 + (this.r1 - this.r0) * u;
    const zoom = -(this.lnPeak - logCosh(x)) / LN2;
    // Fraction of the way across: peak/(ρ²d) · (tanh x − tanh r0), measured from
    // whichever end is closer so that it never loses relative precision.
    const lnK = this.lnPeak - 2 * Math.log(RHO) - this.lnD;
    const a = x - this.r0;
    const b = this.r1 - x;
    if (a <= 0) return { center: this.from, zoom, roll };
    const first = x < 0;
    const lnF = lnK + logSinh(first ? a : b) - logCosh(x) - logCosh(first ? this.r0 : this.r1);
    return { center: this.offset(first ? this.from : this.to, lnF / LN2, first ? 1 : -1), zoom, roll };
  }

  private offset(base: CPoint, log2Fraction: number, sign: 1 | -1): CPoint {
    const d = csub(this.to, this.from);
    const e = Math.floor(log2Fraction);
    const f = feNormalize(sign * 2 ** (log2Fraction - e), e);
    return {
      re: base.re + bigFromFloatExp(feMul(bigToFloatExp(d.re, d.prec), f), base.prec),
      im: base.im + bigFromFloatExp(feMul(bigToFloatExp(d.im, d.prec), f), base.prec),
      prec: base.prec,
    };
  }

  /** Short pure zooms still have to close a tiny gap between the centres. */
  private blend(u: number): CPoint {
    const f = Math.max(1e-12, u);
    return this.offset(this.from, Math.log2(f), 1);
  }
}
