import { describe, expect, it } from 'vitest';
import { bigToFloatExp, cparse, cpoint, csub } from '../../src/math/bigfixed';
import { feLog2 } from '../../src/math/floatexp';
import { coordinates, decimal, describe as write, digitsFor, parseLocation, regionOf, restore, store, type Spot } from '../../src/explore/places';
import { analogy, excerpt, magnification } from '../../src/ui/format';

const DEEP = cparse(`-1.${'7490863748149414250'.repeat(30)}`, `0.${'0000000000000000098765432109'.repeat(18)}`, 2000);

describe('writing places down', () => {
  it('stores and restores a view exactly', () => {
    const spot: Spot = {
      name: 'Somewhere <b>deep</b>', center: DEEP, radiusLog2: -1500.25, roll: 0.3,
      guide: { center: cparse('-1.75', '1e-300', 1800), period: 12345 },
    };
    const back = restore(JSON.parse(JSON.stringify(store(spot))));
    expect(back).toEqual(spot);
  });

  it('writes a guide in the middle of the view only once', () => {
    const spot: Spot = { name: '', center: DEEP, radiusLog2: -10, roll: 0, guide: { center: DEEP, period: 7 } };
    expect(store(spot).guide).toEqual({ period: 7 });
    expect(restore(store(spot))).toEqual(spot);
    expect(restore(store({ ...spot, guide: null })).guide).toBeNull();
  });

  it('reads back its own description, down to a fraction of a pixel', () => {
    for (const r of [0, -10, -50, -1500]) {
      const text = write(DEEP, r, 1.4 - r, 0.25);
      const got = parseLocation(text)!;
      const d = csub(got.center, DEEP);
      const off = Math.max(feLog2(bigToFloatExp(d.re, d.prec)), feLog2(bigToFloatExp(d.im, d.prec)));
      expect(off).toBeLessThan(r - 12);
      expect(got.zoom).toBeCloseTo(1.4 - r, 3);
      expect(got.roll).toBeCloseTo(0.25, 3);
    }
  });

  it('reads coordinates the way people write them', () => {
    const near = (text: string, re: number, im: number, zoom = 0): void => {
      const got = parseLocation(text)!;
      expect(got, text).not.toBeNull();
      const { re: a, im: b } = coordinates(got.center, 12);
      expect(Number(a.replace('\u2212', '-'))).toBeCloseTo(re, 11);
      expect(Number(b.replace('\u2212', '-'))).toBeCloseTo(im, 11);
      expect(got.zoom).toBeCloseTo(zoom, 6);
    };
    near('-0.75, 0.1', -0.75, 0.1);
    near('-0.75 + 0.1i', -0.75, 0.1);
    near('\u22120.75 \u2212 0.1i', -0.75, -0.1);
    near('Re: -7.5e-1\nIm: 1e-1\nMagnification 1.0e3', -0.75, 0.1, Math.log2(1000));
    near('-.75 .1 2.5 \u00d7 10^6', -0.75, 0.1, Math.log2(2.5e6));
    near('x=-0.75 y=0.1 zoom=1e40', -0.75, 0.1, 40 * Math.log2(10));
  });

  it('refuses what is no place', () => {
    for (const text of ['', 'hello', '0.5', '7 8', '-0.75 abc', '1e400 0']) expect(parseLocation(text), text).toBeNull();
  });

  it('is not kept busy by absurd exponents', () => {
    const start = performance.now();
    expect(parseLocation('1e-100000000 -3.5e-99999999999999999999 1e9 roll 1e999')).toMatchObject({ center: { re: 0n, im: 0n }, roll: 0 });
    expect(parseLocation('0e100000000 0.25')!.center.re).toBe(0n);
    expect(parseLocation('1e100000000 0')).toBeNull();
    // Many digits, on the other hand, are nothing unusual.
    expect(parseLocation(`-0.75 0.${'0'.repeat(400)}1e401 1e500`)!.center.im).toBe(1n << BigInt(parseLocation('0 0 1e500')!.center.prec));
    expect(performance.now() - start).toBeLessThan(200);
  });

  it('knows the parts of the set', () => {
    expect(regionOf(cpoint(-0.62, 0, 128), 0.4)).toBe('The Mandelbrot set');
    expect(regionOf(cpoint(-0.7453, -0.1127, 128), -20)).toBe('Seahorse Valley');
    expect(regionOf(cpoint(-1.9, 0, 128), -20)).toBe('The Needle');
  });

  it('keeps enough digits to tell neighbouring pixels apart', () => {
    for (const r of [0, -100, -3322]) expect(10 ** -(digitsFor(r) + r * Math.LOG10E * Math.LN2)).toBeLessThan(2 ** -11);
  });
});

describe('numbers for human eyes', () => {
  it('writes magnifications', () => {
    expect(magnification(0)).toEqual({ mantissa: '1.0', exponent: null });
    expect(magnification(Math.log2(4493))).toEqual({ mantissa: '4,493', exponent: null });
    expect(magnification(Math.log2(10) * 1000 + 1)).toEqual({ mantissa: '2.00', exponent: 1000 });
    // Never 10.00.
    expect(magnification(Math.log2(9.9999e30)).mantissa).toBe('9.99');
    expect(decimal(Math.log2(10) * 300).exponent).toBe(300);
  });

  it('shortens long coordinates in the middle, not at the end', () => {
    const v = cparse('-0.123456789012345678901234567890', '0', 256);
    expect(excerpt(v.re, 256, 30, 8, 5)).toBe('\u22120.12345678\u202667890');
    expect(excerpt(cpoint(-0.62, 0, 128).re, 128, 6, 8, 5)).toBe('\u22120.620000');
    expect(excerpt(cparse('1.9999999999999999999999999', '0', 256).re, 256, 20, 6, 4)).toBe('2.000000\u20260000');
    expect(excerpt(cparse('0.0000000000000000000000001', '0', 256).re, 256, 25, 6, 4)).toBe('0.000000\u20260001');
  });

  it('compares the size of the set with things people know', () => {
    const text = (octaves: number): string => analogy(octaves).map((p) => (typeof p === 'string' ? p : `${p.mantissa}e${p.exponent}`)).join('');
    expect(text(0)).toBe('');
    expect(text(Math.log2(1.2742e7 / 0.3))).toBe('The whole set would be as wide as the Earth');
    expect(text(Math.log2(10) * 100)).toMatch(/^The whole set would be \d\.\de\d+ times as wide as the observable universe$/);
  });
});
