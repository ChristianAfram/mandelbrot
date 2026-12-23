/**
 * Exploration service, worker side: plans dives, finds destinations and renders
 * small pictures. Orbits are shared with the renderer through a common cache, so
 * nothing is computed twice.
 */

import { crescale, precisionFor, type CPoint } from '../math/bigfixed';
import { ReferenceOrbit } from '../math/orbit';
import { slice, type Task } from '../math/task';
import {
  arrivalLog2, ORIGIN, pin, planLeg, randomizer, sight, type Guide, type Leg, type Nucleus, type Station,
} from './planner';
import { judge, renderPreview, type Preview } from './preview';
import { addOffsets, CENTRE, offset, relative, type Offset, type Sighting } from './scout';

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

/** A view to look around in. */
export interface Sky {
  center: CPoint;
  radiusLog2: number;
  /** Width over height of the view. */
  aspect: number;
  /** A nucleus in or near the view, if one is known. */
  guide: Guide | null;
  /** Without a guide: how many iterations the view takes. Orbits must be at least that long. */
  depth: number;
  /** Promising points, relative to the centre. */
  hints: Offset[];
}

export interface LegArgs {
  /** Where the journey stands, or the view from which to start one. */
  from: Station | Sky;
  seed: number;
  recent: string[];
  budgetMs: number;
}

export interface ScanArgs extends Sky {
  /** Most finds to return. */
  limit: number;
}

export interface Find extends Sighting {
  /** Reference point that `at` refers to. */
  center: CPoint;
  /** log2 of how far the exact nucleus may lie from `at`. */
  leashLog2: number;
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
  /** A nucleus in or near the view, if one is known. */
  guide: Guide | null;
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

  /** An orbit that serves a view, and where the view lies relative to it. */
  function* survey(s: Pick<Sky, 'center' | 'radiusLog2' | 'guide' | 'depth'>): Task<{ orbit: ReferenceOrbit; at: Offset }> {
    const { center, guide } = s;
    if (guide) return { orbit: yield* cache.get(guide.center, guide.period), at: relative(center, guide.center) };
    const point = crescale(center, precisionFor(64 - s.radiusLog2));
    return { orbit: yield* cache.get(point, 0, Math.max(4096, Math.ceil(s.depth))), at: CENTRE };
  }

  function* leg(a: LegArgs): Task<Leg | null> {
    const random = randomizer(a.seed);
    const { from } = a;
    if ('nucleus' in from) {
      const orbit = yield* nucleusOrbit(from.nucleus);
      return yield* planLeg(orbit, from, { random, recent: a.recent, budgetMs: a.budgetMs });
    }
    // An ordinary view: head for the most promising minibrot in it.
    const r = from.radiusLog2;
    const finds = (yield* scan({ ...from, limit: 6 })).filter((f) => r - f.sizeLog2 > 8);
    const { orbit } = yield* survey(from);
    let best: { f: Find; score: number } | null = null;
    for (const f of finds.slice(0, 5)) {
      const view = yield* renderPreview(orbit, f.at, r - 4, { w: 44, h: 28, maxIter: f.period * 40 + 4000, maxSteps: 2500 });
      const score = judge(view).score - 0.1 * Math.log2(f.period / finds[0]!.period) + 0.1 * random();
      if (!best || score > best.score) best = { f, score };
    }
    const nucleus = best && (yield* resolve(best.f));
    return nucleus && { nucleus, departLog2: r, fromCopy: false, gateway: null };
  }

  /** The most prominent minibrots in a view. */
  function* scan(a: ScanArgs): Task<Find[]> {
    const { radiusLog2: r, aspect } = a;
    const { orbit, at } = yield* survey(a);
    const finds: (Find & { x: number; y: number })[] = [];
    const probes: Offset[] = [...a.hints];
    for (let k = 0; k < 14; k++) {
      const t = k * 2.39996 + 0.7;
      const d = 0.85 * Math.sqrt((k + 0.5) / 14);
      probes.push(offset(d * Math.cos(t) * Math.max(1, aspect), d * Math.sin(t) * Math.max(1, 1 / aspect), r));
    }
    const leashLog2 = r - 3.2;
    let limit = 400000;
    for (const probe of probes) {
      const s = yield* sight(orbit, addOffsets(at, probe), leashLog2, limit, 3);
      if (!s || s.sizeLog2 > r - 1.5) continue;
      // Position in the view, in units of half its height.
      const seen = addOffsets(s.at, { x: -at.x, y: -at.y, e: at.e });
      const f = 2 ** (seen.e - r);
      const x = seen.x * f;
      const y = seen.y * f;
      if (Math.abs(x) > aspect * 0.94 || Math.abs(y) > 0.9) continue;
      const near = finds.findIndex((q) => Math.hypot(q.x - x, q.y - y) < 0.24);
      if (near >= 0) {
        if (finds[near]!.period <= s.period) continue;
        finds.splice(near, 1);
      }
      finds.push({ ...s, center: orbit.center, leashLog2, x, y });
      if (finds.length >= a.limit) limit = Math.min(limit, Math.max(...finds.map((q) => q.period)) * 4);
    }
    return finds.sort((p, q) => p.period - q.period).slice(0, a.limit);
  }

  const resolve = (f: Find): Task<Nucleus | null> => pin(f.center, f, f.leashLog2);

  function* discover(a: DiscoverArgs): Task<Destination | null> {
    const random = randomizer(a.seed);
    const path: Leg[] = [];
    let station: Station = { nucleus: ORIGIN, fromLog2: arrivalLog2(ORIGIN), onward: 'enter' };
    for (let k = 0; k <= a.legs; k++) {
      const orbit = yield* nucleusOrbit(station.nucleus);
      const next = yield* planLeg(orbit, station, { random, budgetMs: 1500 });
      if (!next) break;
      path.push(next);
      station = { nucleus: next.nucleus, fromLog2: next.departLog2, onward: 'turn' };
    }
    if (path.length === 0) return null;
    const { nucleus } = station;
    const orbit = yield* nucleusOrbit(nucleus);
    const room = station.fromLog2 - nucleus.sizeLog2;
    let best = { r: station.fromLog2 - room * 0.5, score: -1 };
    for (let k = 0; k < 7; k++) {
      const r = station.fromLog2 - room * (0.22 + (0.72 * (k + random())) / 7);
      const view = yield* renderPreview(orbit, CENTRE, r, { w: 44, h: 28, maxIter: nucleus.period * 40 + 4000, maxSteps: 2500 });
      const { score } = judge(view);
      if (score > best.score) best = { r, score };
    }
    const roll = (random() - 0.5) * 1.2;
    const preview = yield* picture(orbit, CENTRE, nucleus.period, best.r, roll, a.w, a.h);
    return { center: nucleus.center, radiusLog2: best.r, roll, nucleus, path, gateway: path[0]!.gateway ?? '', preview };
  }

  const picture = (
    orbit: ReferenceOrbit, at: Offset, period: number, r: number, roll: number, w: number, h: number,
  ): Task<Preview> => renderPreview(orbit, at, r, { w, h, roll, maxIter: period > 0 ? period * 60 + 8000 : 60000, maxSteps: 6000 });

  function* preview(a: PreviewArgs): Task<Preview> {
    const { orbit, at } = yield* survey({ ...a, depth: 60000 });
    return yield* picture(orbit, at, a.guide?.period ?? 0, a.radiusLog2, a.roll, a.w, a.h);
  }

  return { leg, scan, resolve, discover, preview };
}
