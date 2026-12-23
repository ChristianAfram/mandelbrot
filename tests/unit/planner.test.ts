import { beforeAll, describe, expect, it } from 'vitest';
import { bigToFloatExp, crescale, csub, type CPoint } from '../../src/math/bigfixed';
import { feLog2 } from '../../src/math/floatexp';
import { solveNucleus } from '../../src/math/nucleus';
import { complete } from '../../src/math/task';
import { arrivalLog2, choose, ORIGIN, planLeg, randomizer, type Leg, type Station } from '../../src/explore/planner';
import { OrbitCache } from '../../src/explore/service';
import { findPeriod, nucleusShape, residualLog2 } from '../support/exact';

const distanceLog2 = (a: CPoint, b: CPoint): number => {
  const d = csub(a, b);
  return Math.max(feLog2(bigToFloatExp(d.re, d.prec)), feLog2(bigToFloatExp(d.im, d.prec)));
};

/** Plan a dive the way the autopilot does. */
function dive(seed: number, depthLog2: number): Leg[] {
  const cache = new OrbitCache();
  const path: Leg[] = [];
  let station: Station = { nucleus: ORIGIN, fromLog2: arrivalLog2(ORIGIN), onward: 'enter' };
  for (let k = 0; k < 60; k++) {
    const orbit = complete(cache.get(station.nucleus.center, station.nucleus.period));
    const leg = complete(planLeg(orbit, station, { random: randomizer(seed + k * 7919), budgetMs: 4000 }));
    expect(leg).not.toBeNull();
    path.push(leg!);
    if (leg!.departLog2 < depthLog2) break;
    station = { nucleus: leg!.nucleus, fromLog2: leg!.departLog2, onward: choose(path, randomizer(seed + k)) };
  }
  return path;
}

describe('planning an endless dive', () => {
  let path: Leg[];
  beforeAll(() => {
    path = dive(3, -340);
  }, 120_000);

  it('goes deeper with every leg, past 10^100', () => {
    for (let k = 1; k < path.length; k++) expect(path[k]!.departLog2).toBeLessThan(path[k - 1]!.departLog2 - 3);
    expect(path.at(-1)!.departLog2).toBeLessThan(-340);
    expect(path[0]!.gateway).not.toBeNull();
  });

  it('heads for true nuclei, exact to their full precision', () => {
    for (const { nucleus: n } of path) {
      // Rounding is all that keeps the orbit from closing. It grows with the derivative, 2^-size/2 or so.
      expect(residualLog2(n.center, n.period)).toBeLessThan(n.sizeLog2 * 0.5 - 16);
      expect(n.center.prec).toBeGreaterThan(-n.sizeLog2 + 40);
    }
  });

  it('knows their period and size, as full precision confirms', () => {
    for (const { nucleus: n } of path.slice(0, 7)) {
      const hit = complete(findPeriod(n.center, n.center.prec, n.sizeLog2 - 4, n.period + 1));
      expect(hit?.period).toBe(n.period);
      const shape = complete(nucleusShape(n.center, n.period));
      expect(shape.sizeLog2).toBeCloseTo(n.sizeLog2, 6);
      expect(Math.cos(shape.angle - n.angle)).toBeCloseTo(1, 8);
    }
  });

  it('keeps every nucleus within the view from which it sets course for it', () => {
    let from: CPoint = ORIGIN.center;
    for (const { nucleus, departLog2 } of path) {
      const far = distanceLog2(crescale(nucleus.center, nucleus.center.prec), from);
      // A copy that fills the screen can reach a little beyond its lower edge.
      expect(far).toBeLessThan(departLog2 + 1.2);
      from = nucleus.center;
    }
  });

  it('converges again from anywhere inside a minibrot, however deep', () => {
    const { center, period, sizeLog2 } = path.at(-1)!.nucleus;
    const prec = center.prec + 640;
    const start = crescale(center, prec);
    const step = 1n << BigInt(Math.round(prec + sizeLog2 - 3));
    const c = complete(solveNucleus({ re: start.re + step, im: start.im - step, prec }, period, prec, sizeLog2, sizeLog2))!;
    expect(c).not.toBeNull();
    expect(residualLog2(c, period)).toBeLessThan(sizeLog2 * 0.5 - 600);
    expect(distanceLog2(c, center)).toBeLessThan(sizeLog2 - 40);
  });

  it('is reproducible', () => {
    const again = dive(3, -60);
    again.forEach((l, k) => expect(l.nucleus.center).toEqual(path[k]!.nucleus.center));
  }, 60_000);

  it('starts by entering the set, and moves on after every copy', () => {
    const random = (): number => 0;
    expect(choose([], random)).toBe('enter');
    const leg = path[0]!;
    expect(choose([{ ...leg, fromCopy: true }], random)).toBe('turn');
    expect(choose([leg, { ...leg, fromCopy: false }], random)).not.toBe('turn');
    // Never where the next copy lies hundreds of octaves further down.
    const far = { ...leg, fromCopy: false, nucleus: { ...leg.nucleus, sizeLog2: leg.departLog2 - 400 } };
    expect(choose([leg, far], random)).toBe('turn');
  });
});
