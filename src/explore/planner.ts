/**
 * Planning a descent without end.
 *
 * The camera always heads for the nucleus of a minibrot: everything on the way to
 * one is rich in structure, and its orbit is exactly periodic, so a single
 * reference of that length serves the whole leg. Before the minibrot is reached,
 * the course is changed to another nucleus off to the side, and so on for ever.
 * Turning early lets periods grow by addition instead of multiplication, which
 * keeps even a dive of thousands of orders of magnitude affordable.
 */

import {
  bigFromFloatExp, crescale, precisionFor, type CPoint,
} from '../math/bigfixed';
import { feNormalize } from '../math/floatexp';
import { solveNucleus } from '../math/nucleus';
import type { ReferenceOrbit } from '../math/orbit';
import type { Task } from '../math/task';
import { addOffsets, lowestPeriod, measure, offsetLog2, polish, type Offset, type Sighting } from './scout';

export interface Nucleus {
  center: CPoint;
  period: number;
  /** log2 of the size of the minibrot around it. */
  sizeLog2: number;
  angle: number;
}

/** Deterministic pseudo-random numbers, so that journeys can be replayed. */
export function randomizer(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Look for the dominant minibrot in a disc. */
export function* sight(orbit: ReferenceOrbit, at: Offset, radiusLog2: number, maxPeriod: number): Task<Sighting | null> {
  const period = yield* lowestPeriod(orbit, at, radiusLog2, maxPeriod);
  if (period === 0) return null;
  const c = yield* polish(orbit, at, period, radiusLog2 + 0.6);
  if (!c) return null;
  const { sizeLog2, angle } = yield* measure(orbit, c, period);
  if (!Number.isFinite(sizeLog2)) return null;
  return { period, at: c, sizeLog2, angle };
}

/**
 * Bring a sighting to full precision. The sighting itself can be off by more than
 * rounding when the orbit passes close to zero on the way, hence the leash.
 */
export function* pin(reference: CPoint, s: Sighting, leashLog2: number): Task<Nucleus | null> {
  const prec = precisionFor(-s.sizeLog2 + 48);
  const base = crescale(reference, prec);
  const start: CPoint = {
    re: base.re + bigFromFloatExp(feNormalize(s.at.x, s.at.e), prec),
    im: base.im + bigFromFloatExp(feNormalize(s.at.y, s.at.e), prec),
    prec,
  };
  const center = yield* solveNucleus(start, s.period, prec, leashLog2);
  return center ? { center, period: s.period, sizeLog2: s.sizeLog2, angle: s.angle } : null;
}

export { addOffsets, offsetLog2 };
