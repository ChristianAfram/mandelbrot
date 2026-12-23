/**
 * Exploration service, worker side: plans dives, finds destinations and renders
 * small pictures. Orbits are shared with the renderer through a common cache, so
 * nothing is computed twice.
 */

import { crescale, precisionFor, type CPoint } from '../math/bigfixed';
import { ReferenceOrbit } from '../math/orbit';
import { slice, type Task } from '../math/task';
import {
  arrivalLog2, ORIGIN, pin, planLeg, randomizer, relative, sight, type Leg, type Nucleus, type Station,
} from './planner';
import { judge, renderPreview, type Preview } from './preview';
import { offsetLog2, type Offset, type Sighting } from './scout';

/** Orbits of nuclei and of recently visited places. */
export class OrbitCache {
  private readonly list: { key: string; orbit: ReferenceOrbit }[] = [];

  private static key(c: CPoint, period: number): string {
    return `${period}/${c.prec}/${c.re.toString(36)}/${c.im.toString(36)}`;
  }

  /** The complete orbit of a nucleus, or at least `length` entries of any other. */
  *get(center: CPoint, period: number, length = 0): Task<ReferenceOrbit> {
    const key = OrbitCache.key(center, period);
    let hit = this.list.find((h) => h.key === key);
    if (hit) this.list.splice(this.list.indexOf(hit), 1);
    else hit = { key, orbit: new ReferenceOrbit(center, center.prec, period) };
    this.list.unshift(hit);
    const { orbit } = hit;
    const target = period > 0 ? period + 1 : length;
    while (orbit.end === 'open' && orbit.length < target) {
      orbit.advance(target, slice.deadline);
      yield;
    }
    let total = 0;
    for (let i = 0; i < this.list.length; i++) {
      total += this.list[i]!.orbit.length;
      if (i > 0 && (i >= 6 || total > 3e6)) {
        this.list.length = i;
        break;
      }
    }
    return orbit;
  }

  /** A finished orbit, if there is one. */
  peek(center: CPoint, period: number): ReferenceOrbit | null {
    const key = OrbitCache.key(center, period);
    const orbit = this.list.find((h) => h.key === key)?.orbit;
    return orbit && orbit.end !== 'open' ? orbit : null;
  }
}

export interface LegArgs {
  station: Station;
  seed: number;
  recent: string[];
  budgetMs: number;
  /** Promising points in the current view, for a start from an arbitrary place. */
  hints?: Offset[];
}

export interface ScanArgs {
  center: CPoint;
  radiusLog2: number;
  /** Width over height of the view. */
  aspect: number;
  hints: Offset[];
  /** Most finds to return. */
  limit: number;
}

export interface Find extends Sighting {
  /** Reference point that `at` refers to. */
  center: CPoint;
}

export interface DiscoverArgs {
  seed: number;
  /** Number of course changes on the way down. */
  legs: number;
  w: number;
  h: number;
}

export interface Destination {
  center: CPoint;
  radiusLog2: number;
  roll: number;
  nucleus: Nucleus;
  /** The complete way from home. */
  path: Leg[];
  gateway: string;
  preview: Preview;
}

export interface PreviewArgs {
  center: CPoint;
  /** Period when the centre is a nucleus, else 0. */
  period: number;
  radiusLog2: number;
  roll: number;
  w: number;
  h: number;
}

export function explorer(cache: OrbitCache): {
  leg(a: LegArgs): Task<Leg | null>;
  scan(a: ScanArgs): Task<Find[]>;
  resolve(a: Find): Task<Nucleus | null>;
  discover(a: DiscoverArgs): Task<Destination | null>;
  preview(a: PreviewArgs): Task<Preview>;
} {
  const nucleusOrbit = (n: Nucleus): Task<ReferenceOrbit> => cache.get(n.center, n.period);

  function* leg(a: LegArgs): Task<Leg | null> {
    const random = randomizer(a.seed);
    const { station } = a;
    if (station.nucleus.period > 0) {
      const orbit = yield* nucleusOrbit(station.nucleus);
      return yield* planLeg(orbit, station, { random, recent: a.recent, budgetMs: a.budgetMs });
    }
    // An ordinary point: look around in the view itself.
    const { center } = station.nucleus;
    const r = station.fromLog2;
    const finds = yield* scan({ center, radiusLog2: r, aspect: 1.4, hints: a.hints ?? [], limit: 6 });
    const deep = finds.filter((f) => r - f.sizeLog2 > 8);
    const orbit = yield* cache.get(crescale(center, precisionFor(64 - r)), 0, 4096);
    let best: { f: Find; score: number } | null = null;
    for (const f of deep.slice(0, 5)) {
      const view = yield* renderPreview(orbit, f.at, r - 4, { w: 44, h: 28, maxIter: f.period * 40 + 4000, maxSteps: 2500 });
      const score = judge(view).score - 0.1 * Math.log2(f.period / deep[0]!.period) + 0.1 * random();
      if (!best || score > best.score) best = { f, score };
    }
    if (!best) return null;
    const nucleus = yield* pin(best.f.center, best.f, r - 2);
    return nucleus && { nucleus, departLog2: r, gateway: null };
  }

  /** The most prominent minibrots in a view. */
  function* scan(a: ScanArgs): Task<Find[]> {
    const { radiusLog2: r, aspect } = a;
    const center = crescale(a.center, precisionFor(64 - r));
    const orbit = yield* cache.get(center, 0, 4096);
    const finds: Find[] = [];
    const probes: Offset[] = [...a.hints];
    for (let k = 0; k < 14; k++) {
      const t = k * 2.39996 + 0.7;
      const d = 0.85 * Math.sqrt((k + 0.5) / 14);
      probes.push({ x: d * Math.cos(t) * Math.max(1, aspect), y: d * Math.sin(t) * Math.max(1, 1 / aspect), e: r });
    }
    let limit = 200000;
    for (const at of probes) {
      const s = yield* sight(orbit, at, r - 3.2, limit);
      if (!s || s.sizeLog2 > r - 1.5) continue;
      const f = 2 ** (s.at.e - r);
      if (Math.abs(s.at.x * f) > aspect * 0.94 || Math.abs(s.at.y * f) > 0.9) continue;
      const near = finds.findIndex((q) => {
        const g = 2 ** (q.at.e - r);
        return Math.hypot(q.at.x * g - s.at.x * f, q.at.y * g - s.at.y * f) < 0.24;
      });
      if (near >= 0) {
        if (finds[near]!.period <= s.period) continue;
        finds.splice(near, 1);
      }
      finds.push({ ...s, center });
      if (finds.length >= a.limit) limit = Math.min(limit, Math.max(...finds.map((q) => q.period)) * 4);
    }
    return finds.sort((p, q) => p.period - q.period).slice(0, a.limit);
  }

  function* resolve(f: Find): Task<Nucleus | null> {
    // The scan searched discs of an eighth of the view; stay well inside one.
    return yield* pin(f.center, f, Math.min(offsetLog2(f.at), 0) - 1);
  }

  function* discover(a: DiscoverArgs): Task<Destination | null> {
    const random = randomizer(a.seed);
    const path: Leg[] = [];
    let station: Station = { nucleus: ORIGIN, fromLog2: arrivalLog2(ORIGIN), arrive: true };
    for (let k = 0; k <= a.legs; k++) {
      const orbit = yield* nucleusOrbit(station.nucleus);
      const next = yield* planLeg(orbit, station, { random, budgetMs: 1500 });
      if (!next) break;
      path.push(next);
      station = { nucleus: next.nucleus, fromLog2: next.departLog2, arrive: false };
    }
    if (path.length === 0) return null;
    const { nucleus } = station;
    const orbit = yield* nucleusOrbit(nucleus);
    const room = station.fromLog2 - nucleus.sizeLog2;
    let best = { r: station.fromLog2 - room * 0.5, score: -1 };
    for (let k = 0; k < 7; k++) {
      const r = station.fromLog2 - room * (0.22 + (0.72 * (k + random())) / 7);
      const view = yield* renderPreview(orbit, { x: 0, y: 0, e: 0 }, r, { w: 44, h: 28, maxIter: nucleus.period * 40 + 4000, maxSteps: 2500 });
      const { score } = judge(view);
      if (score > best.score) best = { r, score };
    }
    const roll = (random() - 0.5) * 1.2;
    const preview = yield* picture(orbit, nucleus.period, best.r, roll, a.w, a.h);
    return { center: nucleus.center, radiusLog2: best.r, roll, nucleus, path, gateway: path[0]!.gateway ?? '', preview };
  }

  const picture = (orbit: ReferenceOrbit, period: number, r: number, roll: number, w: number, h: number): Task<Preview> =>
    renderPreview(orbit, { x: 0, y: 0, e: 0 }, r, { w, h, roll, maxIter: period > 0 ? period * 60 + 8000 : 60000, maxSteps: 6000 });

  function* preview(a: PreviewArgs): Task<Preview> {
    const center = a.period > 0 ? a.center : crescale(a.center, precisionFor(64 - a.radiusLog2));
    const orbit = yield* cache.get(center, a.period, 60000);
    return yield* picture(orbit, a.period, a.radiusLog2, a.roll, a.w, a.h);
  }

  return { leg, scan, resolve, discover, preview };
}

export { relative };
