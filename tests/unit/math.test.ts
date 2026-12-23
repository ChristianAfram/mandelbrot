import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  bigFromNumber, bigToFloatExp, bigToNumber, bitLength, coffset, cparse, crescale, csub, formatBig, parseBig,
} from '../../src/math/bigfixed';
import { BAILOUT_SQ } from '../../src/math/constants';
import { escapeExact, Perturbation, Status } from '../../src/math/escape';
import { exponentOf, feNormalize, feToNumber } from '../../src/math/floatexp';
import { solveNucleus } from '../../src/math/nucleus';
import { ReferenceOrbit } from '../../src/math/orbit';
import { complete } from '../../src/math/task';
import { findPeriod, nucleusShape } from '../support/exact';

const truth = JSON.parse(readFileSync(new URL('../fixtures/ground-truth.json', import.meta.url), 'utf8')) as {
  orbit: { n: number; re: string; im: string }[];
  escape: { re: string; im: string; n: number }[];
  nuclei: { period: number; seed: [string, string]; re: string; im: string }[];
};

/** Small deterministic generator so failures are reproducible. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('fixed point', () => {
  it('round-trips decimal strings at hundreds of digits', () => {
    const s = '-1.' + '7490863748149414250'.repeat(16);
    const prec = 1200;
    expect(formatBig(parseBig(s, prec), prec, s.length - 3)).toBe(s);
  });
  it('parses exponents and rejects junk', () => {
    expect(bigToNumber(parseBig('1.5e-3', 128), 128)).toBeCloseTo(0.0015, 18);
    expect(bigToNumber(parseBig('-12e2', 64), 64)).toBe(-1200);
    expect(() => parseBig('abc', 64)).toThrow();
    expect(() => parseBig('', 64)).toThrow();
  });
  it('converts doubles exactly', () => {
    for (const x of [1, -1, 0.1, -0.7436438870371587, 1e-300, 3.5e10, 2 ** -1060]) {
      expect(bigToNumber(bigFromNumber(x, 1200), 1200)).toBe(x);
    }
  });
  it('extracts mantissas far below double range', () => {
    const f = bigToFloatExp(3n, 100000);
    expect(f.m).toBe(0.75);
    expect(f.e).toBe(2 - 100000);
    expect(bitLength(255n)).toBe(8);
    expect(bitLength(-256n)).toBe(9);
  });
  it('keeps offsets exact at 10^-1000', () => {
    const p = cparse('-0.75', '0.1', 4000);
    const q = coffset(p, 0.5, -0.25, -3322);
    const d = csub(q, p);
    expect(bigToFloatExp(d.re, 4000)).toEqual({ m: 0.5, e: -3322 });
    expect(bigToFloatExp(d.im, 4000)).toEqual({ m: -0.5, e: -3323 });
    expect(crescale(q, 3000).prec).toBe(3000);
  });
  it('normalises exponents', () => {
    expect(exponentOf(1)).toBe(1);
    expect(exponentOf(0.75)).toBe(0);
    expect(exponentOf(2 ** -1070)).toBe(-1069);
    expect(feToNumber(feNormalize(12, 3))).toBe(96);
  });
});

describe('reference orbit', () => {
  it('matches independently computed values', () => {
    const o = new ReferenceOrbit(cparse('-0.743643887037158704752191506114774', '0.131825904205311970493132056385139', 256), 256);
    o.advance(400);
    for (const t of truth.orbit) {
      expect(o.x[t.n]!).toBeCloseTo(Number(t.re), 14);
      expect(o.y[t.n]!).toBeCloseTo(Number(t.im), 14);
    }
  });
  it('is identical whether computed in one go or in slices', () => {
    const c = cparse('-0.7436438870371587', '0.1318259042053119', 256);
    const a = new ReferenceOrbit(c, 256);
    const b = new ReferenceOrbit(c, 256);
    a.advance(1 << 20);
    while (b.end === 'open') b.advance(b.length + 37);
    expect(b.length).toBe(a.length);
    expect(b.end).toBe('escaped');
    expect(Array.from(b.x.subarray(0, b.length))).toEqual(Array.from(a.x.subarray(0, a.length)));
    expect(Array.from(b.bla.table.subarray(0, b.bla.slots * 8))).toEqual(Array.from(a.bla.table.subarray(0, a.bla.slots * 8)));
    const last = a.length - 1;
    expect(a.x[last]! ** 2 + a.y[last]! ** 2).toBeGreaterThan(BAILOUT_SQ);
  });
});

describe('brute-force escape time', () => {
  it('agrees with the Python ground truth at every depth', () => {
    for (const t of truth.escape) {
      const r = complete(escapeExact(cparse(t.re, t.im, 320), 320, 20000));
      expect(r.escaped ? r.n : -1).toBe(t.n);
    }
  });
});

describe('nuclei', () => {
  it('converges to the independently computed centres', () => {
    for (const t of truth.nuclei) {
      const c = complete(solveNucleus(cparse(t.seed[0], t.seed[1], 400), t.period, 400, 0))!;
      expect(c).not.toBeNull();
      expect(formatBig(c.re, 400, 95)).toBe(Number(t.re) === 0 ? formatBig(0n, 400, 95) : t.re.slice(0, t.re.indexOf('.') + 96).replace(/.{0}$/, ''));
    }
  });
  it('knows the size of the period-2 disc and the period-3 island', () => {
    expect(2 ** complete(nucleusShape(cparse('-1', '0', 128), 2)).sizeLog2).toBeCloseTo(0.5, 10);
    const c = complete(solveNucleus(cparse('-1.75', '0', 128), 3, 128, 0))!;
    expect(2 ** complete(nucleusShape(c, 3)).sizeLog2).toBeCloseTo(0.01903, 3);
  });
  it('finds the lowest period inside a disc', () => {
    expect(complete(findPeriod(cparse('-1.7548', '0.0001', 128), 128, Math.log2(0.001), 1000))?.period).toBe(3);
    expect(complete(findPeriod(cparse('0.1', '0.1', 128), 128, -1, 1000))?.period).toBe(1);
  });
});

/**
 * Compare perturbation against brute force on random pixels around a point.
 *
 * A pixel's iteration count is only defined up to its position, and positions
 * carry rounding error. The exterior distance estimate says how much that can
 * matter: if the boundary is d pixels away, a displacement ≪ d cannot change the
 * result by more than a small smooth amount. So every pixel further than 1/64 px
 * from the boundary must agree to within a few hundredths of an iteration, and
 * no exterior point may ever be reported as interior.
 */
function compare(re: string, im: string, radiusLog2: number, samples: number, maxIter: number, seed: number, period = 0) {
  const prec = Math.max(128, Math.ceil(-radiusLog2) + 96);
  let c = cparse(re, im, prec);
  if (period) c = complete(solveNucleus(c, period, prec, 0))!;
  const orbit = new ReferenceOrbit(c, prec, period);
  orbit.advance(maxIter + 2);
  const p = new Perturbation(orbit);
  const rand = rng(seed);
  const e = Math.floor(radiusLog2);
  const f = 2 ** (radiusLog2 - e);
  const out = { wrong: 0, falseInterior: 0, chaotic: 0, interior: 0, steps: 0, iterations: 0 };
  for (let i = 0; i < samples; i++) {
    const dx = (rand() * 2 - 1) * f;
    const dy = (rand() * 2 - 1) * f;
    const got = p.run(dx, dy, e, radiusLog2 - 9, maxIter);
    const want = complete(escapeExact(coffset(c, dx, dy, e), prec + 32, maxIter));
    out.steps += got.steps;
    out.iterations += got.n;
    if (got.status === Status.Interior) out.interior++;
    if (want.escaped) {
      // Distance to the boundary in pixels, according to the ground truth.
      const chaotic = want.logDE - (radiusLog2 - 9) < -6;
      if (got.status === Status.Interior) out.falseInterior++;
      if (got.status === Status.Escaped && Math.abs(got.nu - want.nu) < 0.05) {
        if (!chaotic && Math.abs(got.logDE - (want.logDE - (radiusLog2 - 9))) > 0.05) out.wrong++;
      } else if (chaotic) out.chaotic++;
      else out.wrong++;
    } else if (got.status === Status.Escaped) out.wrong++;
  }
  return out;
}

describe('perturbation with rebasing and block skipping', () => {
  it('reproduces brute force around a non-periodic reference', () => {
    for (const r of [-2, -10, -20, -30, -60, -90]) {
      const res = compare('-0.743643887037158704752191506114774', '0.131825904205311970493132056385139', r, 150, 6000, 7);
      expect(res).toMatchObject({ wrong: 0, falseInterior: 0 });
      if (r <= -60) expect(res.steps / res.iterations).toBeLessThan(0.05);
    }
  });
  it('reproduces brute force around periodic references', () => {
    const cases: [string, string, number][] = [['-1.7548776662466927', '0', 3], ['-0.1225611668766536', '0.7448617666197442', 3], ['-1', '0', 2]];
    for (const [re, im, period] of cases) {
      for (const r of [0, -1, -4, -8, -14]) {
        const res = compare(re, im, r, 100, 3000, 11, period);
        expect(res).toMatchObject({ wrong: 0, falseInterior: 0 });
      }
    }
  });
  it('proves interior points without exhausting the budget', () => {
    const res = compare('-1.7548776662466927', '0', -8, 50, 100000, 3, 3);
    expect(res.interior).toBe(50);
    expect(res.iterations / 50).toBeLessThan(2000);
  });
  it('never mistakes slow parabolic passages for interior points', () => {
    // Just outside the main cardioid's cusp: escape takes ~π/√ε iterations.
    for (const eps of [1e-4, 1e-6, 1e-8]) {
      const c = cparse((0.25 + eps).toFixed(20), '0', 128);
      const o = new ReferenceOrbit(cparse('0', '0', 128), 128, 1);
      o.advance(4);
      const got = new Perturbation(o).run(0.25 + eps, 0, 0, -20, 1e6);
      expect(got.status).toBe(Status.Escaped);
      expect(got.n).toBe(complete(escapeExact(c, 128, 1e6)).n);
    }
  });
});
