/**
 * Planning a descent without end.
 *
 * The camera always heads for the nucleus of a minibrot: everything on the way to
 * one is rich in structure, and its orbit is exactly periodic, so a single
 * reference of that length serves the whole leg. From there the journey goes on in
 * one of three ways:
 *
 *   turn   leave the course early, for another nucleus off to the side
 *   visit  fly on until the copy of the set fills the screen, then leave through
 *          the filaments that surround it
 *   enter  fly on, and into one of the valleys of the copy itself
 *
 * What limits an endless dive is the length of the orbits. Everything inside a copy
 * of period p repeats with multiples of p, so entering one makes the rest of the
 * journey p times as expensive. Outside, periods only add up: they grow roughly
 * like depth^1.6, which stays affordable for thousands of orders of magnitude.
 * A visit is in between: orbits close to a copy circle it several times before they
 * get away.
 *
 * The set itself is just the copy of period 1, so the same code plans the departure
 * from home and from any minibrot.
 */

import { bigFromFloatExp, cpoint, crescale, precisionFor, type CPoint } from '../math/bigfixed';
import { feNormalize } from '../math/floatexp';
import { solveNucleus } from '../math/nucleus';
import type { ReferenceOrbit } from '../math/orbit';
import type { Task } from '../math/task';
import { judge, renderPreview } from './preview';
import { CENTRE, lowestPeriod, measure, offset, offsetLog2, polish, type Offset, type Sighting } from './scout';

/** A point whose orbit is exactly periodic: the ideal reference for everything around it. */
export interface Guide {
  center: CPoint;
  period: number;
}

/** The centre of a minibrot. */
export interface Nucleus extends Guide {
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
  /** The leg starts where the previous copy of the set fills the screen. */
  fromCopy: boolean;
  /** Name of the valley it leads into, when it enters that copy. */
  gateway: string | null;
}

export type Onward = 'turn' | 'visit' | 'enter';

/** From where a leg is planned. */
export interface Station {
  nucleus: Nucleus;
  /** log2 of half the view height when the camera set course for this nucleus. */
  fromLog2: number;
  onward: Onward;
}

/** Half the view height at which a minibrot fills the screen comfortably. */
export const arrivalLog2 = (n: Nucleus): number => n.sizeLog2 + 1.1;

/** Longest flight without a change of course, octaves. */
const LONG_LEG = 110;

/** Orbit length per octave of depth, the running cost of a journey. */
const burden = (period: number, sizeLog2: number): number => (period + 10) / (12 - sizeLog2);

/** The burden at which a journey still has hours ahead of it, given its natural growth. */
const affordable = (sizeLog2: number): number => 7 * (12 - sizeLog2) ** 0.6;

/** How often an orbit from the edge of the view circles a copy before it gets away. */
const laps = (n: Nucleus): number => 1 + Math.log2(Math.max(4, -n.sizeLog2) / 2);

/** Decide how to go on at the end of a path: see a copy now and then, where it is not too dear. */
export function choose(path: readonly Leg[], random: () => number): Onward {
  const last = path[path.length - 1];
  if (!last) return 'enter';
  let since = 0;
  for (const l of path) since = l.fromCopy ? 0 : since + 1;
  // Deep down the next copy can be hundreds of octaves away.
  if (since === 0 || last.departLog2 - arrivalLog2(last.nucleus) > LONG_LEG) return 'turn';
  const { period, sizeLog2 } = last.nucleus;
  const now = burden(period, sizeLog2);
  if (period * 3 < affordable(sizeLog2 - 14) && random() < 0.5) return 'enter';
  return now * laps(last.nucleus) * 0.5 < affordable(2 * sizeLog2) && random() < 0.35 * since ? 'visit' : 'turn';
}

/** Look for the dominant minibrot in a disc. */
export function* sight(orbit: ReferenceOrbit, at: Offset, radiusLog2: number, maxPeriod: number, tries = 3): Task<Sighting | null> {
  let period = 0;
  for (let k = 0; k < tries; k++) {
    // To first order there can be a nucleus where there is none, above all next to a copy of the set.
    period = yield* lowestPeriod(orbit, at, radiusLog2, maxPeriod, period);
    if (period === 0) return null;
    const c = yield* polish(orbit, at, period, radiusLog2 + 0.6);
    if (!c) continue;
    const { sizeLog2, angle, copy } = yield* measure(orbit, c, period);
    if (copy && Number.isFinite(sizeLog2)) return { period, at: c, sizeLog2, angle };
  }
  return null;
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
/** Size of the picture in which filaments around a copy are looked for. */
const SURVEY = { w: 80, h: 50 };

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
 * Choose where to leave the course to a nucleus, and what to head for next.
 * `orbit` is the orbit of the station's nucleus.
 */
export function* planLeg(orbit: ReferenceOrbit, station: Station, o: LegOptions): Task<Leg | null> {
  const { nucleus, fromLog2, onward } = station;
  if (onward === 'enter') return yield* enter(orbit, nucleus, o);
  const room = fromLog2 - arrivalLog2(nucleus);
  if (onward === 'turn' && room > 9) {
    // Compare the view at several depths and leave at the most beautiful one.
    const stops: { r: number; score: number }[] = [];
    const n = 5;
    for (let k = 0; k < n; k++) {
      const u = (k + o.random()) / n;
      const r = fromLog2 - Math.max(5, Math.min(room * (0.28 + 0.4 * u), LONG_LEG * (0.45 + 0.55 * u)));
      const view = yield* renderPreview(orbit, CENTRE, r, effort(nucleus.period));
      stops.push({ r, score: judge(view).score + 0.15 * o.random() });
    }
    stops.sort((a, b) => b.score - a.score);
    for (const { r } of stops.slice(0, 3)) {
      const leg = yield* turn(orbit, nucleus, r, o);
      if (leg) return leg;
    }
  }
  return yield* visit(orbit, nucleus, o);
}

/** Candidates for the next destination, with an estimate of what they offer. */
function* appraise(orbit: ReferenceOrbit, s: Sighting, from: Nucleus, fromLog2: number, base: number, o: LegOptions): Task<number> {
  const leg = fromLog2 - s.sizeLog2;
  let score = 0;
  for (const down of [3.5, Math.min(9, leg * 0.35)]) {
    const view = yield* renderPreview(orbit, s.at, fromLog2 - down, effort(s.period));
    score += judge(view).score;
  }
  // Long orbits cost time here and on the GPU; very short legs feel restless.
  const growth = Math.log2(burden(s.period, s.sizeLog2) / burden(base, from.sizeLog2));
  const ms = 3e-3 * s.period * orbitCost(precisionFor(-s.sizeLog2 + 48));
  const dear = Math.max(0, growth - 0.3) * 0.3 + (ms / (o.budgetMs ?? 4000)) * 0.8;
  const brief = Math.max(0, 14 - leg) * 0.08;
  return score / 2 - dear - brief + 0.18 * o.random();
}

const known = (list: readonly Sighting[], s: Sighting): boolean =>
  list.some((f) => f.period === s.period && Math.abs(f.sizeLog2 - s.sizeLog2) < 1e-6);

/** Turn towards a nucleus beside the current course. */
function* turn(orbit: ReferenceOrbit, from: Nucleus, r: number, o: LegOptions): Task<Leg | null> {
  const found: Sighting[] = [];
  const start = o.random() * 2 * Math.PI;
  for (let k = 0; k < 16 && found.length < 6; k++) {
    // Golden-angle spiral: well spread over the picture, never the same twice.
    const a = start + k * 2.39996;
    const d = 0.28 + 0.5 * Math.sqrt((k + o.random()) / 16);
    const s = yield* sight(orbit, offset(d * Math.cos(a), d * Math.sin(a), r), r - 3, from.period * 12 + 4000);
    if (!s || r - s.sizeLog2 < 9 || known(found, s)) continue;
    if (offsetLog2(s.at) < r - 3 || offsetLog2(s.at) > r + 0.2) continue;
    found.push(s);
  }
  return yield* best(orbit, found, r, from, false, null, o);
}

/** Leave a copy that fills the screen through the filaments around it. */
function* visit(orbit: ReferenceOrbit, from: Nucleus, o: LegOptions): Task<Leg | null> {
  const r = arrivalLog2(from);
  const { w, h } = SURVEY;
  const view = yield* renderPreview(orbit, CENTRE, r, { ...effort(from.period), w, h });
  const spots: { x: number; y: number; key: number }[] = [];
  for (let j = 2; j < h - 2; j++) {
    for (let i = 2; i < w - 2; i++) {
      const k = j * w + i;
      const x = i + 0.5 - w / 2;
      const y = h / 2 - j - 0.5;
      if (view.nu[k]! >= 0 && view.de[k]! < 1 && Math.hypot(x, y) > 0.22 * h) spots.push({ x, y, key: o.random() });
    }
  }
  spots.sort((a, b) => a.key - b.key);
  const found: Sighting[] = [];
  const tried: { x: number; y: number }[] = [];
  const reach = 2 + laps(from);
  const maxPeriod = from.period * (reach + 6) + 4000;
  for (const { x, y } of spots) {
    if (found.length >= 5 || tried.length >= 24) break;
    if (tried.some((t) => Math.hypot(t.x - x, t.y - y) < 0.12 * h)) continue;
    tried.push({ x, y });
    // The disc must be small enough for an orbit to get away from the copy.
    const s = yield* sight(orbit, offset(x, y, r + 1 - Math.log2(h)), r - reach, maxPeriod);
    // Multiples of the period belong to the copy itself.
    if (!s || s.period % from.period === 0 || r - s.sizeLog2 < 12 || known(found, s)) continue;
    found.push(s);
  }
  return yield* best(orbit, found, r, from, true, null, o);
}

/** Enter one of the valleys of a copy of the set that fills the screen. */
function* enter(orbit: ReferenceOrbit, from: Nucleus, o: LegOptions): Task<Leg | null> {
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
      if (known(found, s)) continue;
      found.push(s);
    }
    const leg = yield* best(orbit, found, r, from, true, g.name, o);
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
  orbit: ReferenceOrbit, found: Sighting[], r: number, from: Nucleus, fromCopy: boolean, gateway: string | null, o: LegOptions,
): Task<Leg | null> {
  const ranked: { s: Sighting; score: number }[] = [];
  const base = gateway ? from.period * 40 : fromCopy ? from.period * laps(from) : from.period;
  for (const s of found) {
    // What matters inside a valley is the view further down.
    const at = gateway ? s.sizeLog2 + (r - s.sizeLog2) * 0.75 : r;
    ranked.push({ s, score: yield* appraise(orbit, s, from, at, base, o) });
  }
  ranked.sort((a, b) => b.score - a.score);
  for (const { s } of ranked) {
    const nucleus = yield* pin(orbit.center, s, gateway ? r - 8 : r - 2);
    if (nucleus) return { nucleus, departLog2: r, fromCopy, gateway };
  }
  return null;
}
