import { describe, expect, it } from 'vitest';
import { coffset, cpoint, precisionFor } from '../../src/math/bigfixed';
import { escapeExact } from '../../src/math/escape';
import { solveNucleus } from '../../src/math/nucleus';
import { ReferenceOrbit } from '../../src/math/orbit';
import { complete } from '../../src/math/task';
import { judge, meter, renderPreview, SOLID, UNDECIDED } from '../../src/explore/preview';
import { CENTRE } from '../../src/explore/scout';
import { explorer, OrbitCache, type Sky } from '../../src/explore/service';
import { residualLog2 } from '../support/exact';

const HOME: Sky = { center: cpoint(-0.62, 0, 128), radiusLog2: 0.43, aspect: 1.6, guide: null, depth: 2000, hints: [] };

describe('orbit cache', () => {
  it('hands out one and the same orbit for one and the same place', () => {
    const cache = new OrbitCache();
    const c = complete(solveNucleus(cpoint(-1.7549, 0, 128), 3, 128, -8))!;
    const a = complete(cache.get(c, 3));
    expect(complete(cache.get({ ...c }, 3))).toBe(a);
    expect(cache.peek(c, 3)).toBe(a);
    expect(cache.peek(c, 6)).toBeNull();
  });

  it('forgets old ones', () => {
    const cache = new OrbitCache();
    const first = cpoint(-1, 0, 128);
    complete(cache.get(first, 2));
    for (let k = 0; k < 12; k++) complete(cache.get(cpoint(-0.1 - k * 0.01, 0, 128), 0, 50));
    expect(cache.peek(first, 2)).toBeNull();
  });
});

describe('small pictures', () => {
  it('show what plain iteration at full precision shows', () => {
    const c = complete(solveNucleus(cpoint(-1.7549, 0, 256), 3, 256, -8))!;
    const orbit = new ReferenceOrbit(c, 256, 3);
    orbit.advance(4);
    const [w, h, r] = [24, 16, -6.2];
    const p = complete(renderPreview(orbit, CENTRE, r, { w, h, maxIter: 5000, maxSteps: 5000, roll: 0.7 }));
    const px = r + 1 - Math.log2(h);
    let seen = 0;
    for (let k = 0; k < w * h; k++) {
      const [x, y] = [(k % w) + 0.5 - w / 2, h / 2 - Math.floor(k / w) - 0.5];
      const at = coffset(c, x * Math.cos(0.7) + y * Math.sin(0.7), y * Math.cos(0.7) - x * Math.sin(0.7), 0);
      const d = { re: at.re - c.re, im: at.im - c.im };
      const scale = 2 ** (px + 40);
      const point = { re: c.re + ((d.re * BigInt(Math.round(scale * 2 ** 12))) >> 52n), im: c.im + ((d.im * BigInt(Math.round(scale * 2 ** 12))) >> 52n), prec: 256 };
      const want = complete(escapeExact(point, 256, 5000));
      if (!want.escaped) expect(p.nu[k]).toBeLessThan(0);
      else if (want.logDE - px > -4) {
        expect(p.nu[k]).toBeCloseTo(want.nu, 1);
        expect(p.de[k]).toBeCloseTo(want.logDE - px, 1);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(100);
  });

  it('are judged by their composition', () => {
    const flat = { w: 40, h: 25, nu: new Float32Array(1000).fill(50), de: new Float32Array(1000).fill(8), angle: new Float32Array(1000) };
    const solid = { ...flat, nu: new Float32Array(1000).fill(SOLID) };
    const lost = { ...flat, nu: new Float32Array(1000).fill(UNDECIDED) };
    for (const p of [flat, solid, lost]) expect(judge(p).score).toBeLessThan(0.05);
    expect(judge(solid).solid).toBe(1);
    expect(judge(lost).undecided).toBe(1);
    expect(meter(solid).spread).toBeGreaterThan(0);
    // Seahorse valley beats all of them.
    const c = cpoint(-0.7453, 0.1127, 128);
    const orbit = new ReferenceOrbit(c, 128);
    orbit.advance(20000);
    const p = complete(renderPreview(orbit, CENTRE, -8, { w: 44, h: 28, maxIter: 20000, maxSteps: 3000 }));
    expect(judge(p).score).toBeGreaterThan(0.2);
  });
});

describe('exploration service', () => {
  it('finds the well-known copies of the set in the home view, and nothing but copies', () => {
    const service = explorer(new OrbitCache());
    const finds = complete(service.scan({ ...HOME, limit: 8 }));
    expect(finds.length).toBeGreaterThan(2);
    for (const f of finds) {
      const n = complete(service.resolve(f))!;
      expect(n).not.toBeNull();
      expect(residualLog2(n.center, n.period)).toBeLessThan(-40);
      // Discs that sit on the cardioid are far larger than any copy of that period.
      expect(n.sizeLog2).toBeLessThan(-3);
    }
    expect(finds.map((f) => f.period)).toEqual([...finds.map((f) => f.period)].sort((a, b) => a - b));
  });

  it('starts a dive from any view', () => {
    const service = explorer(new OrbitCache());
    const from: Sky = { ...HOME, center: cpoint(-0.7436, 0.1318, 128), radiusLog2: -9 };
    const leg = complete(service.leg({ from, seed: 4, recent: [], budgetMs: 3000 }))!;
    expect(leg).not.toBeNull();
    expect(leg.nucleus.sizeLog2).toBeLessThan(-17);
    expect(residualLog2(leg.nucleus.center, leg.nucleus.period)).toBeLessThan(-30);
  });

  it('discovers a different place with every seed, and the same one with the same seed', () => {
    const service = explorer(new OrbitCache());
    const a = complete(service.discover({ seed: 1, legs: 1, w: 48, h: 30 }))!;
    const b = complete(service.discover({ seed: 2, legs: 1, w: 48, h: 30 }))!;
    const again = complete(explorer(new OrbitCache()).discover({ seed: 1, legs: 1, w: 48, h: 30 }))!;
    expect(a.center).not.toEqual(b.center);
    expect(again.center).toEqual(a.center);
    for (const d of [a, b]) {
      expect(d.path.at(-1)!.nucleus.center).toEqual(d.center);
      expect(d.radiusLog2).toBeGreaterThan(d.nucleus.sizeLog2);
      expect(d.center.prec).toBeGreaterThanOrEqual(precisionFor(-d.nucleus.sizeLog2));
      expect(judge(d.preview).undecided).toBeLessThan(0.1);
    }
  });
});
