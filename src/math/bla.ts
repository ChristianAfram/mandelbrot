/**
 * Streaming builder for the bivariate linear approximation (BLA) table — the
 * block-wise first-order series that lets a pixel jump over 2^k iterations:
 *
 *     δ(m + l) ≈ A·δ(m) + B·δc      while |δ(m)| < R and |δc| < RC
 *
 * Two deliberate differences from the textbook construction:
 *
 *  · Validity in δc is stored per block (RC) instead of being baked into R, so
 *    the table depends on the reference orbit alone. It never has to be rebuilt
 *    while zooming, and one table serves every depth.
 *  · Blocks are laid out in the in-order numbering of the implicit binary tree:
 *    block j of level L sits at (2j+1)·2^L − 1. The layout is independent of the
 *    final orbit length, so the table can grow while the GPU is already using it.
 */

import { BLA_EPS_LOG2, BLA_INVALID, BLA_MIN_LEVEL } from './constants';

const LEVELS = 40;
/** Share of the radius given to δ when merging; the rest is left for δc. */
const LOG2_THETA = Math.log2(31 / 32);
const LOG2_REST = -5;

/** 2^-k for k in [0, 128). */
const HALF = Float64Array.from({ length: 128 }, (_, k) => 2 ** -k);

export class BlaBuilder {
  /** 8 floats per slot: A.re, A.im, B.re, B.im, expA, expB, log2 R, log2 RC. */
  table: Float32Array = new Float32Array(0);
  /** Number of slots that lie in the finished prefix of the in-order layout. */
  slots = 0;
  /** Slots below `flushed` that were written since the last flush. */
  readonly late: number[] = [];
  flushed = 0;

  private count = 0;
  private readonly ax = new Float64Array(LEVELS);
  private readonly ay = new Float64Array(LEVELS);
  private readonly bx = new Float64Array(LEVELS);
  private readonly by = new Float64Array(LEVELS);
  private readonly ae = new Int32Array(LEVELS);
  private readonly be = new Int32Array(LEVELS);
  private readonly la = new Float64Array(LEVELS);
  private readonly lb = new Float64Array(LEVELS);
  private readonly lr = new Float64Array(LEVELS);
  private readonly lc = new Float64Array(LEVELS);

  /** Append the single step whose multiplier is A = 2Z, given as mantissa·2^e. */
  push(zx: number, zy: number, ze: number): void {
    // Normalise A = 2Z so that max(|ax|,|ay|) ∈ [0.5, 1).
    let ax = zx;
    let ay = zy;
    let ae = ze + 1;
    let m = Math.max(Math.abs(ax), Math.abs(ay));
    if (m === 0) {
      ax = 0;
      ay = 0;
      ae = 0;
    } else {
      while (m >= 1) (ax *= 0.5), (ay *= 0.5), (m *= 0.5), ae++;
      while (m < 0.5) (ax *= 2), (ay *= 2), (m *= 2), ae--;
    }
    let la = m === 0 ? -Infinity : ae + 0.5 * Math.log2(ax * ax + ay * ay);
    let bx = 0.5;
    let by = 0;
    let be = 1;
    let lb = 0;
    let lr = la + BLA_EPS_LOG2;
    let lc = Infinity;

    // Binary-counter merge: a block completes whenever its sibling exists.
    let index = this.count++;
    let level = 0;
    if (level >= BLA_MIN_LEVEL) this.store(level, index, ax, ay, bx, by, ae, be, lr, lc);
    while (index & 1) {
      // x = earlier block (already pending at this level), y = the current one.
      const xax = this.ax[level]!;
      const xay = this.ay[level]!;
      const xbx = this.bx[level]!;
      const xby = this.by[level]!;
      const xae = this.ae[level]!;
      const xbe = this.be[level]!;
      const xla = this.la[level]!;
      const xlb = this.lb[level]!;

      const nlr = Math.min(this.lr[level]!, lr + LOG2_THETA - xla);
      const nlc = Math.min(this.lc[level]!, lc, lr + LOG2_REST - xlb);

      // B = Ay·Bx + By
      let tx = ax * xbx - ay * xby;
      let ty = ax * xby + ay * xbx;
      let te = ae + xbe;
      if (tx === 0 && ty === 0) {
        tx = bx;
        ty = by;
        te = be;
      } else {
        const d = te - be;
        if (d >= 0) {
          if (d < 128) (tx += bx * HALF[d]!), (ty += by * HALF[d]!);
        } else {
          const s = d > -128 ? HALF[-d]! : 0;
          tx = tx * s + bx;
          ty = ty * s + by;
          te = be;
        }
      }
      // A = Ay·Ax
      const px = ax * xax - ay * xay;
      const py = ax * xay + ay * xax;
      ax = px;
      ay = py;
      ae += xae;
      m = Math.max(Math.abs(ax), Math.abs(ay));
      if (m === 0) {
        ae = 0;
        la = -Infinity;
      } else {
        while (m >= 1) (ax *= 0.5), (ay *= 0.5), (m *= 0.5), ae++;
        while (m < 0.5) (ax *= 2), (ay *= 2), (m *= 2), ae--;
        la += xla;
      }
      bx = tx;
      by = ty;
      be = te;
      m = Math.max(Math.abs(bx), Math.abs(by));
      if (m === 0) {
        be = 0;
        lb = -Infinity;
      } else {
        while (m >= 1) (bx *= 0.5), (by *= 0.5), (m *= 0.5), be++;
        while (m < 0.5) (bx *= 2), (by *= 2), (m *= 2), be--;
        lb = be + 0.5 * Math.log2(bx * bx + by * by);
      }
      lr = nlr;
      lc = nlc;

      level++;
      index >>= 1;
      if (level >= BLA_MIN_LEVEL) this.store(level, index, ax, ay, bx, by, ae, be, lr, lc);
    }
    this.ax[level] = ax;
    this.ay[level] = ay;
    this.bx[level] = bx;
    this.by[level] = by;
    this.ae[level] = ae;
    this.be[level] = be;
    this.la[level] = la;
    this.lb[level] = lb;
    this.lr[level] = lr;
    this.lc[level] = lc;
  }

  /** Replace everything by a table built elsewhere. */
  adopt(table: Float32Array): void {
    this.table = table;
    this.slots = table.length / 8;
  }

  private store(
    level: number, index: number, ax: number, ay: number, bx: number, by: number,
    ae: number, be: number, lr: number, lc: number,
  ): void {
    const l = level - BLA_MIN_LEVEL;
    const slot = (2 * index + 1) * 2 ** l - 1;
    if (l === 0) this.reserve(slot + 2);
    const t = this.table;
    const o = slot * 8;
    t[o] = ax;
    t[o + 1] = ay;
    t[o + 2] = bx;
    t[o + 3] = by;
    t[o + 4] = ae;
    t[o + 5] = be;
    t[o + 6] = lr > BLA_INVALID ? lr : BLA_INVALID;
    t[o + 7] = lc < 1e30 ? lc : 1e30;
    if (slot < this.flushed) this.late.push(slot);
  }

  private reserve(slots: number): void {
    if (slots * 8 > this.table.length) {
      const next = new Float32Array(Math.max(8192, slots * 16));
      next.set(this.table);
      for (let i = this.slots * 8 + 6; i < next.length; i += 8) next[i] = BLA_INVALID;
      this.table = next;
    }
    this.slots = Math.max(this.slots, slots);
  }
}
