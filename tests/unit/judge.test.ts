import { describe, expect, it } from 'vitest';
import { cparse, type CPoint } from '../../src/math/bigfixed';
import { escapeExact } from '../../src/math/escape';
import { judge, TOLERANCE, type Sample } from '../../src/math/judge';
import { complete } from '../../src/math/task';

const PREC = 200;
/** Neighbouring pixels lie 2^-LEVEL apart. */
const LEVEL = 40;

const exact = (c: CPoint) => complete(escapeExact(c, PREC, 30_000));
/** The point `x`, `y` pixels away. */
const moved = (c: CPoint, x: number, y: number): CPoint => {
  const by = (v: number): bigint => BigInt(Math.round(v * 2 ** 30)) << BigInt(PREC - LEVEL - 30);
  return { re: c.re + by(x), im: c.im + by(y), prec: PREC };
};
/** What a picture shows that has the value of the wrong point. */
const sample = (c: CPoint): Sample => {
  const { escaped, nu, logDE } = exact(c);
  return { verdict: escaped ? 'escaped' : 'interior', nu: Math.floor(nu * 4096) / 4096, logDE: logDE + LEVEL };
};

// Around a spiral, where some pixels lie far from the boundary and others very close to it.
const middle = cparse('-0.743643887037158704752191506114774', '0.131825904205311970493132056385139', PREC);
const points = Array.from({ length: 260 }, (_, k) => moved(middle, 37.5 * Math.cos(k * 2.4) * Math.sqrt(k), 37.5 * Math.sin(k * 2.4) * Math.sqrt(k)));

describe('the comparison with exact results', () => {
  it('accepts what rounding does, and finds any larger shift', () => {
    let judged = 0;
    let found = 0;
    for (const p of points) {
      const truth = exact(p);
      expect(judge(sample(p), truth, LEVEL).verdict).not.toBe('wrong');
      // Moved in some direction by a third of the tolerance …
      expect(judge(sample(moved(p, TOLERANCE / 4, -TOLERANCE / 4)), truth, LEVEL).verdict).not.toBe('wrong');
      // … and by a tenth of a pixel in two directions, one of which must change the value.
      const far = [judge(sample(moved(p, 0.1, 0)), truth, LEVEL), judge(sample(moved(p, 0, 0.1)), truth, LEVEL)];
      if (far[0]!.verdict === 'undecidable') continue;
      judged++;
      if (far.some((j) => j.verdict === 'wrong')) found++;
    }
    expect(judged).toBeGreaterThan(80);
    expect(found).toBe(judged);
  });

  it('measures the shift', () => {
    let seen = 0;
    for (const p of points) {
      const truth = exact(p);
      // Close to the boundary the change is not linear, and far from it less than what a picture can store.
      if (!truth.escaped || Math.abs(truth.logDE + LEVEL) > 1) continue;
      const shifts = [0, 1].map((k) => judge(sample(moved(p, k === 0 ? 0.01 : 0, k === 1 ? 0.01 : 0)), truth, LEVEL).shift);
      // The two components of a move along the axes make up the whole.
      expect(Math.abs(Math.hypot(shifts[0]!, shifts[1]!) - 0.01)).toBeLessThan(0.001);
      seen++;
    }
    expect(seen).toBeGreaterThan(20);
  });

  it('is strict about the interior', () => {
    const inside = exact(cparse('-0.1', '0.1', PREC));
    const outside = exact(cparse('0.3', '0.6', PREC));
    expect(inside.escaped).toBe(false);
    expect(judge({ verdict: 'interior', nu: 0, logDE: 0 }, inside, LEVEL).verdict).toBe('right');
    expect(judge({ verdict: 'interior', nu: 0, logDE: 0 }, outside, LEVEL).verdict).toBe('wrong');
    // Far from the boundary according to the picture, but it does not escape.
    expect(judge({ verdict: 'escaped', nu: 50, logDE: 3 }, inside, LEVEL).verdict).toBe('wrong');
    // On the boundary itself: the slightest move decides.
    expect(judge({ verdict: 'escaped', nu: 5e4, logDE: -9 }, inside, LEVEL).verdict).toBe('undecidable');
  });
});
