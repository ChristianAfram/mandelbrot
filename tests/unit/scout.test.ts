import { describe, expect, it } from 'vitest';
import { bigToFloatExp, cpoint, crescale, csub, type CPoint } from '../../src/math/bigfixed';
import { feLog2 } from '../../src/math/floatexp';
import { solveNucleus } from '../../src/math/nucleus';
import { ReferenceOrbit } from '../../src/math/orbit';
import { complete } from '../../src/math/task';
import { ORIGIN } from '../../src/explore/planner';
import { addOffsets, CENTRE, lowestPeriod, measure, offset, offsetLog2, polish, relative } from '../../src/explore/scout';
import { findPeriod, nucleusShape } from '../support/exact';
import { rng } from '../support/random';

const orbitOf = (c: CPoint, period: number, length = period + 1): ReferenceOrbit => {
  const o = new ReferenceOrbit(c, c.prec, period);
  o.advance(length);
  return o;
};
const home = orbitOf(ORIGIN.center, 1);

/** Centres of known components: position, period, and whether they are copies of the set. */
const COMPONENTS: readonly [number, number, number, boolean][] = [
  [-1, 0, 2, false], [-1.7549, 0, 3, true], [-0.1226, 0.7449, 3, false], [-1.3107, 0, 4, false], [-1.9408, 0, 4, true],
  [-0.1565, 1.0323, 4, true], [0.2823, 0.5301, 4, false], [-1.8607, 0, 5, true], [-1.2564, 0.3803, 5, true],
  [-0.5043, 0.5628, 5, false], [0.3795, 0.3349, 5, false], [0.3592, 0.6425, 5, true], [-1.476, 0, 6, true],
  [-1.138, 0.2403, 6, false], [-1.7728, 0, 6, false],
];

describe('scouting around a reference orbit', () => {
  it('adds offsets of very different size', () => {
    const a = offset(3, -4, -5000);
    expect(offsetLog2(a)).toBeCloseTo(Math.log2(5) - 5000, 9);
    expect(addOffsets(a, CENTRE)).toEqual(a);
    expect(offsetLog2(addOffsets(a, offset(1, 0, 0)))).toBeCloseTo(0, 12);
    const back = addOffsets(addOffsets(a, offset(1, 2, -4990)), offset(-1, -2, -4990));
    expect(offsetLog2(back)).toBeCloseTo(offsetLog2(a), 9);
  });

  it('finds the same lowest periods as full precision does', () => {
    const random = rng(5);
    let found = 0;
    for (let k = 0; k < 80; k++) {
      const a = 2 * Math.PI * random();
      // Along the edge of the main cardioid, where all periods occur.
      const x = Math.cos(a) / 2 - Math.cos(2 * a) / 4 + (random() - 0.5) * 0.1;
      const y = Math.sin(a) / 2 - Math.sin(2 * a) / 4 + (random() - 0.5) * 0.1;
      const r = -4 - 8 * random();
      const got = complete(lowestPeriod(home, offset(x, y, 0), r, 3000));
      const want = complete(findPeriod(cpoint(x, y, 256), 256, r, 3000));
      expect(got).toBe(want?.period ?? 0);
      if (got) found++;
    }
    expect(found).toBeGreaterThan(25);
  });

  it('polishes a sighting to the accuracy of a double', () => {
    for (const [x, y, period] of COMPONENTS) {
      const got = complete(polish(home, offset(x, y, 0), period, -8))!;
      const want = complete(solveNucleus(cpoint(x, y, 256), period, 256, -8))!;
      const off = addOffsets(got, (({ x: a, y: b, e }) => ({ x: -a, y: -b, e }))(relative(want, ORIGIN.center)));
      expect(offsetLog2(off)).toBeLessThan(-48);
    }
  });

  it('measures components like full precision does, and tells copies of the set from attached discs', () => {
    for (const [x, y, period, copy] of COMPONENTS) {
      const c = complete(solveNucleus(cpoint(x, y, 160), period, 160, -8))!;
      const want = complete(nucleusShape(c, period));
      for (const got of [complete(measure(orbitOf(c, period), CENTRE, period)), complete(measure(home, relative(c, ORIGIN.center), period))]) {
        expect(got.sizeLog2).toBeCloseTo(want.sizeLog2, 8);
        expect(Math.cos(got.angle - want.angle)).toBeCloseTo(1, 10);
        expect(got.copy).toBe(copy);
      }
    }
  });

  it('works as well with a reference far away as with one close by', () => {
    // One copy on the needle, seen from the centre of another.
    const near = complete(solveNucleus(cpoint(-1.8608, 0, 256), 5, 256, -8))!;
    const other = complete(solveNucleus(cpoint(-1.8848, 0, 256), 7, 256, -8))!;
    const start = addOffsets(relative(other, near), offset(1, 1, -20));
    const got = complete(polish(orbitOf(near, 5), start, 7, -16))!;
    const base = crescale(near, 256);
    const d = csub(other, base);
    expect(offsetLog2(got)).toBeCloseTo(feLog2(bigToFloatExp(d.re, 256)), 12);
  });
});
