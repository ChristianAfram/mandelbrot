/**
 * Planning a descent without end.
 *
 * The camera always heads for the nucleus of a minibrot: everything on the way to
 * one is rich in structure, and its orbit is exactly periodic, so a single
 * reference of that length serves the whole leg. Well before the minibrot is
 * reached, the course changes to another nucleus off to the side, and so on for
 * ever. Turning early lets periods grow by addition instead of multiplication,
 * which keeps even a dive of thousands of orders of magnitude affordable.
 *
 * Now and then a leg runs all the way, and a complete copy of the set fills the
 * screen. The set itself is just the first such copy, of period 1, so the same
 * code plans the departure from home and from any minibrot.
 */

import {
  bigFromFloatExp, bigToFloatExp, cpoint, crescale, csub, precisionFor, type CPoint,
} from '../math/bigfixed';
import { feNormalize } from '../math/floatexp';
import { solveNucleus } from '../math/nucleus';
import type { ReferenceOrbit } from '../math/orbit';
import type { Task } from '../math/task';
import { judge, renderPreview } from './preview';
import { addOffsets, lowestPeriod, measure, offsetLog2, polish, type Offset, type Sighting } from './scout';

export interface Nucleus {
  center: CPoint;
  period: number;
  /** log2 of the size of the minibrot around it, relative to the whole set. */
  sizeLog2: number;
  /** Its orientation, radians. */
  angle: number;
}

/** The whole set. */
export const ORIGIN: Nucleus = { center: cpoint(0, 0, 128), period: 1, sizeLog2: 0, angle: 0 };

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

/** Places on the edge of the set where structure of a particular character begins. */
export interface Gateway {
  name: string;
  x: number;
  y: number;
  /** log2 radius of the neighbourhood to search. */
  r: number;
}

export const GATEWAYS: readonly Gateway[] = [
  { name: 'Seahorse Valley', x: -0.7453, y: 0.1127, r: -8.5 },
  { name: 'Elephant Valley', x: 0.2925, y: 0.0149, r: -8.5 },
  { name: 'Triple Spiral', x: -0.088, y: 0.654, r: -8 },
  { name: 'Quad Spiral', x: 0.274, y: 0.482, r: -8 },
  { name: 'Double Scepter', x: -0.1002, y: 0.8383, r: -8 },
  { name: 'Scepter Valley', x: -1.257, y: 0.03, r: -7.5 },
  { name: 'Starfish', x: -0.374, y: 0.6598, r: -8 },
  { name: 'Sun Coast', x: -0.7766, y: 0.1366, r: -8.5 },
  { name: 'Tendrils', x: -0.2262, y: 1.1161, r: -8 },
  { name: 'Dendrites', x: -0.1592, y: 1.033, r: -7.5 },
  { name: 'Fivefold Shore', x: -0.506, y: 0.5625, r: -7.5 },
];

export interface Leg {
  nucleus: Nucleus;
  /** log2 of half the view height at which to turn towards the nucleus. */
  departLog2: number;
  /** Name of the region this leg leads into, when it starts at a copy of the set. */
  gateway: string | null;
}

/** From where a leg is planned. */
export interface Station {
  nucleus: Nucleus;
  /** log2 of half the view height when the camera set course for this nucleus. */
  fromLog2: number;
  /** Go all the way to the minibrot before looking for the next destination. */
  arrive: boolean;
}

/** Half the view height at which a minibrot fills the screen comfortably. */
export const arrivalLog2 = (n: Nucleus): number => n.sizeLog2 + 1.1;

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
  const center = yield* solveNucleus(start, s.period, prec, leashLog2, s.sizeLog2);
  return center ? { center, period: s.period, sizeLog2: s.sizeLog2, angle: s.angle } : null;
}

/** Microseconds per iteration of a reference orbit, measured on a typical laptop. */
export const orbitCost = (prec: number): number => 0.35 + 3 * (prec / 2048) ** 1.62;

const PREVIEW = { w: 44, h: 28 };

/** Preview effort: enough to judge the composition, bounded for awkward places. */
const effort = (period: number): { w: number; h: number; maxIter: number; maxSteps: number } =>
  ({ ...PREVIEW, maxIter: period * 40 + 4000, maxSteps: 2500 });

export interface LegOptions {
  random: () => number;
  /** Gateways used recently, most recent last. */
  recent?: readonly string[];
  /** Worker time that the orbit of the next nucleus may take, ms. */
  budgetMs?: number;
}

/**
 * Choose where to turn on the way to a nucleus, and what to head for next.
 * `orbit` is the orbit of the station's nucleus.
 */
export function* planLeg(orbit: ReferenceOrbit, station: Station, o: LegOptions): Task<Leg | null> {
  const { nucleus, fromLog2, arrive } = station;
  const room = fromLog2 - nucleus.sizeLog2;
  if (!arrive && room > 11) {
    // Compare the view at several depths and leave at the most beautiful one.
    const stops: { r: number; score: number }[] = [];
    const n = 5;
    for (let k = 0; k < n; k++) {
      const f = 0.28 + (0.36 * (k + o.random())) / n;
      const r = fromLog2 - Math.max(5, room * f);
      const view = yield* renderPreview(orbit, { x: 0, y: 0, e: 0 }, r, effort(nucleus.period));
      stops.push({ r, score: judge(view).score + 0.15 * o.random() });
    }
    stops.sort((a, b) => b.score - a.score);
    for (const { r } of stops.slice(0, 3)) {
      const leg = yield* depart(orbit, nucleus, r, o);
      if (leg) return leg;
    }
  }
  return yield* departFromCopy(orbit, nucleus, o);
}

/** Candidates for the next destination, with an estimate of what they offer. */
function* appraise(orbit: ReferenceOrbit, s: Sighting, fromLog2: number, known: number, o: LegOptions): Task<number> {
  const leg = fromLog2 - s.sizeLog2;
  let score = 0;
  for (const down of [3.5, Math.min(9, leg * 0.35)]) {
    const view = yield* renderPreview(orbit, s.at, fromLog2 - down, effort(s.period));
    score += judge(view).score;
  }
  // Long orbits cost time here and on the GPU; very short legs feel restless.
  const ms = 3e-3 * s.period * orbitCost(precisionFor(-s.sizeLog2 + 48));
  const dear = Math.max(0, Math.log2(s.period / (known + 300))) * 0.22 + (ms / (o.budgetMs ?? 4000)) * 0.8;
  const brief = Math.max(0, 14 - leg) * 0.08;
  return score / 2 - dear - brief + 0.18 * o.random();
}

/** Turn towards a nucleus beside the current course. */
function* depart(orbit: ReferenceOrbit, from: Nucleus, r: number, o: LegOptions): Task<Leg | null> {
  const found: Sighting[] = [];
  const maxPeriod = from.period * 12 + 4000;
  const turn = o.random() * 2 * Math.PI;
  for (let k = 0; k < 16 && found.length < 6; k++) {
    // Golden-angle spiral: well spread over the picture, never the same twice.
    const a = turn + k * 2.39996;
    const d = 0.28 + 0.5 * Math.sqrt((k + o.random()) / 16);
    const s = yield* sight(orbit, { x: d * Math.cos(a), y: d * Math.sin(a), e: r }, r - 3, maxPeriod);
    if (!s || r - s.sizeLog2 < 9) continue;
    if (offsetLog2(s.at) < r - 3 || offsetLog2(s.at) > r + 0.2) continue;
    if (found.some((f) => f.period === s.period && Math.abs(f.sizeLog2 - s.sizeLog2) < 1e-6)) continue;
    found.push(s);
  }
  return yield* best(orbit, found, r, from, null, o);
}

/** Enter one of the valleys of a copy of the set that fills the screen. */
function* departFromCopy(orbit: ReferenceOrbit, from: Nucleus, o: LegOptions): Task<Leg | null> {
  const r = arrivalLog2(from);
  const recent = o.recent ?? [];
  const order = [...GATEWAYS]
    .map((g) => ({ g, key: o.random() + (recent.includes(g.name) ? 1 + recent.lastIndexOf(g.name) * 0.1 : 0) }))
    .sort((a, b) => a.key - b.key);
  for (const { g } of order.slice(0, 4)) {
    const found: Sighting[] = [];
    const mirror = o.random() < 0.5 ? -1 : 1;
    for (let k = 0; k < 10 && found.length < 4; k++) {
      const a = o.random() * 2 * Math.PI;
      const d = 2 ** g.r * Math.sqrt(o.random());
      const at = place(from, g.x + d * Math.cos(a), mirror * (g.y + d * Math.sin(a)));
      const s = yield* sight(orbit, at, from.sizeLog2 + g.r - 2, from.period * 400 + 2000);
      if (!s || r - s.sizeLog2 < 12) continue;
      if (found.some((f) => f.period === s.period && Math.abs(f.sizeLog2 - s.sizeLog2) < 1e-6)) continue;
      found.push(s);
    }
    const leg = yield* best(orbit, found, r, from, g.name, o);
    if (leg) return leg;
  }
  return null;
}

/** A point given in the coordinates of the whole set, transferred to one of its copies. */
export function place(copy: Nucleus, x: number, y: number): Offset {
  const e = Math.floor(copy.sizeLog2);
  const s = 2 ** (copy.sizeLog2 - e);
  const c = Math.cos(copy.angle) * s;
  const q = Math.sin(copy.angle) * s;
  return { x: x * c - y * q, y: x * q + y * c, e };
}

function* best(
  orbit: ReferenceOrbit, found: Sighting[], r: number, from: Nucleus, gateway: string | null, o: LegOptions,
): Task<Leg | null> {
  const ranked: { s: Sighting; score: number }[] = [];
  const known = gateway ? from.period * 60 : from.period;
  for (const s of found) ranked.push({ s, score: yield* appraise(orbit, s, gateway ? s.sizeLog2 + (r - s.sizeLog2) * 0.75 : r, known, o) });
  ranked.sort((a, b) => b.score - a.score);
  for (const { s } of ranked) {
    const nucleus = yield* pin(orbit.center, s, gateway ? r - 8 : r - 2);
    if (nucleus) return { nucleus, departLog2: r, gateway };
  }
  return null;
}

/** Offset of a point from a reference, with about 50 significant bits. */
export function relative(p: CPoint, reference: CPoint): Offset {
  const d = csub(p, reference);
  const x = bigToFloatExp(d.re, d.prec);
  const y = bigToFloatExp(d.im, d.prec);
  const e = Math.max(x.m === 0 ? -(2 ** 40) : x.e, y.m === 0 ? -(2 ** 40) : y.e);
  if (e === -(2 ** 40)) return { x: 0, y: 0, e: 0 };
  const f = (v: { m: number; e: number }): number => (v.m === 0 || v.e - e < -1000 ? 0 : v.m * 2 ** (v.e - e));
  return { x: f(x), y: f(y), e };
}

export { addOffsets, offsetLog2 };
