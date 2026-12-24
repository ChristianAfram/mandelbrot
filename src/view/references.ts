/**
 * Cache of reference orbits.
 *
 * One orbit serves every tile within some two thousand pixels of its centre, at any
 * depth its precision covers — on the way in and on the way out. The cache keeps
 * recently used orbits up to a memory limit and streams new ones in from the
 * worker; tiles start on an orbit as soon as its first entries have arrived.
 */

import { bigToFloatExp, crescale, csub, precisionFor, type CPoint } from '../math/bigfixed';
import { feLog2 } from '../math/floatexp';
import type { GL } from '../gpu/gl';
import { GpuReference } from '../gpu/reference';
import { allocateId, type ComputeClient } from '../worker/client';

/** log2 of the edge of a cell, in texels. An orbit in the middle serves all tiles of a cell. */
const CELL = 12n;

/**
 * How far from its centre an orbit may serve, in texels. Rounding in float32 moves a
 * pixel by up to a few millionths of that distance. Within 2304 texels this stays below
 * 1/64 of a texel (docs/VERIFICATION.md). Beyond 10^270 an orbit can take seconds. There,
 * a moving picture makes do with twice the distance.
 */
export function reach(level: number, moving = false): number {
  return moving && level > 900 ? 4608 : 2304;
}

export class References {
  private readonly list: GpuReference[] = [];
  /** Requested length of orbits that are still open. */
  private readonly targets = new Map<number, number>();

  constructor(
    private readonly gl: GL,
    private readonly compute: ComputeClient,
    private readonly maxBytes: number,
  ) {}

  get all(): readonly GpuReference[] {
    return this.list;
  }

  get bytes(): number {
    return this.list.reduce((n, r) => n + r.bytes, 0);
  }

  /**
   * Best orbit for a square region at the given level.
   * @param radius half the edge of the region, in texels
   * @param moving the camera is moving, which excuses a greater distance at great depth
   * @param pending also consider orbits without any data yet
   */
  pick(p: CPoint, level: number, radius: number, moving = false, pending = false): GpuReference | null {
    const limit = reach(level, moving);
    let best: GpuReference | null = null;
    let bestScore = Infinity;
    for (const r of this.list) {
      if (r.prec < level + 40 || (!pending && r.length < 2)) continue;
      const offset = offsetLog2(p, r.center) + level;
      if (offset > 14 || 2 ** offset + radius > limit) continue;
      // A periodic orbit never runs out, an escaping one does; then closer is better.
      const score = (r.period > 0 ? 0 : r.end === 'escaped' ? 6 : 3) + Math.max(0, offset - 7) * 0.5;
      if (score < bestScore) {
        bestScore = score;
        best = r;
      }
    }
    return best;
  }

  /** A name for the cell a point lies in. It need not be unique in the whole plane. */
  cell(p: CPoint, level: number): string {
    const { re, im } = crescale(p, level);
    return `${level}/${BigInt.asUintN(32, re >> CELL)}/${BigInt.asUintN(32, im >> CELL)}`;
  }

  /** Get an orbit under way for a tile that has none, and for all others in its cell. */
  cover(p: CPoint, level: number, radius: number, moving: boolean): void {
    if (this.pick(p, level, radius, moving, true)) return;
    const { re, im } = crescale(p, level);
    const middle = (v: bigint): bigint => ((v >> CELL) << CELL) + (1n << (CELL - 1n));
    this.request({ re: middle(re), im: middle(im), prec: level }, level + 64, 0, 4096);
  }

  /** Make sure the orbit of a nucleus is loaded or on its way, and keep it from being evicted. */
  hold(center: CPoint, period: number, now: number): GpuReference {
    let ref = this.list.find((r) => r.period === period && r.prec === center.prec && r.center.re === center.re && r.center.im === center.im);
    ref ??= this.start(center, period, 0);
    ref.lastUsed = now;
    return ref;
  }

  /** Start computing an orbit. `depth` is the deepest level it should serve. */
  request(point: CPoint, depth: number, period: number, length: number): GpuReference {
    // Offsets are measured from exactly the point whose orbit is computed.
    return this.start(crescale(point, Math.max(precisionFor(depth), 128)), period, length);
  }

  private start(center: CPoint, period: number, length: number): GpuReference {
    const { prec } = center;
    const id = allocateId();
    const ref = new GpuReference(this.gl, id, center, prec, period);
    ref.lastUsed = performance.now();
    this.list.push(ref);
    const target = period > 0 ? period + 1 : length;
    this.targets.set(id, target);
    this.compute.orbit({ id, center, prec, period, target }, (chunk) => {
      if (this.list.includes(ref)) ref.append(chunk);
    });
    return ref;
  }

  /** Make sure an open orbit will reach `length` entries. */
  extend(ref: GpuReference, length: number): void {
    if (ref.closed || (this.targets.get(ref.id) ?? 0) >= length) return;
    const target = Math.ceil(length * 1.25);
    this.targets.set(ref.id, target);
    this.compute.extend(ref.id, target);
  }

  /** Evict least recently used orbits beyond the memory limit. */
  trim(inUse: (ref: GpuReference) => boolean, now: number): void {
    let total = this.bytes;
    const old = this.list
      .filter((r) => !inUse(r) && now - r.lastUsed > 3000)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    for (const r of old) {
      if (total <= this.maxBytes && this.list.length <= 24) break;
      total -= r.bytes;
      this.drop(r);
    }
  }

  private drop(r: GpuReference): void {
    this.list.splice(this.list.indexOf(r), 1);
    this.targets.delete(r.id);
    if (!r.closed) this.compute.cancel(r.id);
    r.dispose();
  }

  /** Forget everything, e.g. after a lost context. */
  clear(): void {
    for (const r of [...this.list]) this.drop(r);
  }
}

/** log2 of the larger component of a − b. */
export function offsetLog2(a: CPoint, b: CPoint): number {
  const d = csub(a, b);
  return Math.max(feLog2(bigToFloatExp(d.re, d.prec)), feLog2(bigToFloatExp(d.im, d.prec)));
}
