import { describe, expect, it } from 'vitest';
import { ATLAS, UNREACHED, WONDERS, type Place } from '../../src/app/atlas';
import { digitsFor } from '../../src/explore/places';
import type { CPoint } from '../../src/math/bigfixed';
import { HOME } from '../../src/view/camera';

const all = [...ATLAS, ...WONDERS, UNREACHED];
const depth = (p: Place): number => (Math.log2(HOME.height / 2) - p.spot.radiusLog2) * Math.log10(2);

/** log2 of the distance from c to the nucleus of this period: one step of Newton's method, |z| / |dz/dc|. */
function offCentre({ re, im, prec }: CPoint, period: number): number {
  const p = BigInt(prec);
  const short = BigInt(prec - 60);
  let x = 0n;
  let y = 0n;
  // The derivative needs no precision, but its size grows beyond any double.
  let dx = 0;
  let dy = 0;
  let e = 0;
  for (let k = 0; k < period; k++) {
    const a = Number(x >> short) / 2 ** 59;
    const b = Number(y >> short) / 2 ** 59;
    [dx, dy] = [a * dx - b * dy + 2 ** -e, a * dy + b * dx];
    const scale = Math.floor(Math.log2(Math.hypot(dx, dy)));
    dx *= 2 ** -scale;
    dy *= 2 ** -scale;
    e += scale;
    [x, y] = [((x * x - y * y) >> p) + re, ((2n * x * y) >> p) + im];
  }
  const size = (v: bigint): number => (v < 0n ? -v : v).toString(2).length - prec;
  return Math.max(size(x), size(y)) - Math.log2(Math.hypot(dx, dy)) - e;
}

describe('the collection of places', () => {
  it('has a name of its own and a picture for each of them', () => {
    expect(ATLAS).toHaveLength(28);
    expect(WONDERS).toHaveLength(10);
    expect(new Set(all.map((p) => p.spot.name)).size).toBe(39);
    for (const p of all) expect(p.picture, p.spot.name).toMatch(/^data:image\/webp;base64,/);
  });

  it('is ordered by depth', () => {
    for (const shelf of [ATLAS, WONDERS]) {
      const depths = shelf.map(depth);
      expect(depths).toEqual([...depths].sort((a, b) => a - b));
    }
  });

  it('says in one sentence what is special about the wonders and the unreached place', () => {
    for (const { spot, note } of [...WONDERS, UNREACHED]) {
      expect(note, spot.name).toMatch(/^[A-Z0-9].{30,90}\.$/u);
    }
  });

  it('keeps its word on the unreached place: the deepest of all, with more than 4,000 digits', () => {
    expect(Math.floor(depth(UNREACHED))).toBe(2026);
    expect(depth(UNREACHED)).toBeGreaterThan(Math.max(...[...ATLAS, ...WONDERS].map(depth)));
    expect(2 * digitsFor(UNREACHED.spot.radiusLog2)).toBeGreaterThan(4000);
  });

  it('is centred on true nuclei, to less than a millionth of a pixel', () => {
    for (const { spot } of [...WONDERS, UNREACHED]) {
      if (!spot.guide) continue;
      expect(offCentre(spot.guide.center, spot.guide.period), spot.name).toBeLessThan(spot.radiusLog2 - 10 - 20);
    }
  });
});
