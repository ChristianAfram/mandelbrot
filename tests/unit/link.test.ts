import { describe, expect, it } from 'vitest';
import { decodeLink, encodeLink, looksLikeLink, type SharedView } from '../../src/app/link';
import { restore, type StoredSpot } from '../../src/explore/places';
import places from '../../src/app/atlas/places.json';
import { precisionFor } from '../../src/math/bigfixed';

const view = (extra: Partial<SharedView> = {}): SharedView => ({
  center: { re: -(3n << 94n) + 12345n, im: (1n << 93n) - 7n, prec: 96 },
  radiusLog2: -41.734210986432, roll: 0.25, palette: 'observatory', name: 'Seahorse Valley', ...extra,
});

/** Digits that look like nothing in particular. */
function digits(bits: number, seed: number): bigint {
  let v = 0n;
  let s = BigInt(seed);
  for (let i = 0; i < bits; i += 64) {
    s = (s * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn;
    v = (v << 64n) | s;
  }
  return v >> BigInt(Math.ceil(bits / 64) * 64 - bits);
}

describe('links to a view', () => {
  it('bring back exactly what went in', () => {
    const v = view();
    expect(decodeLink(encodeLink(v))).toEqual(v);
  });

  it('work as a whole address, with blanks around it', () => {
    const v = view();
    expect(decodeLink(` https://example.org/explore/index.html?x=1${encodeLink(v)}\n`)).toEqual(v);
    expect(decodeLink(encodeLink(v).slice(1))).toEqual(v);
  });

  it('keep every digit at any depth, in a few kilobytes', () => {
    for (const depth of [0, 14, 100, 1000]) {
      const prec = precisionFor(depth * Math.log2(10) + 40);
      const v = view({ center: { re: -digits(prec, 3), im: digits(prec - 2, 7), prec }, radiusLog2: 0 - depth * Math.log2(10) });
      const link = encodeLink(v);
      expect(decodeLink(link)).toEqual(v);
      expect(link.length).toBeLessThan(prec / 2.5 + 120);
      if (depth === 1000) expect(link.length).toBeLessThan(2000);
    }
  });

  it('handle zero, the edges of the plane and small numbers of either sign', () => {
    for (const re of [0n, 1n, -1n, 127n, 128n, -128n, -129n, 4n << 96n, -(4n << 96n)]) {
      const v = view({ center: { re, im: -re, prec: 96 }, radiusLog2: 0.4, roll: -1e-7 });
      expect(decodeLink(encodeLink(v))).toEqual(v);
    }
  });

  it('carry any name, and survive having their punctuation trimmed', () => {
    for (const name of ['', 'Tal der Seepferdchen (tief)', 'a~b#c%d&e f.', '\u6df1\u6e0a \ud83c\udf00', '<img src=x onerror=alert(1)>']) {
      const link = encodeLink(view({ name }));
      expect(link).toMatch(/^#[A-Za-z0-9_~%+.-]*$/);
      expect(link.split('~')).toHaveLength(8);
      expect(decodeLink(link)?.name).toBe(name);
    }
    expect(decodeLink(encodeLink(view({ name: 'x'.repeat(500) })))?.name).toBe('x'.repeat(80));
    // Half of a character, cut apart at the limit, is left out.
    expect(decodeLink(encodeLink(view({ name: `${'x'.repeat(79)}\ud83c\udf00` })))?.name).toBe('x'.repeat(79));
  });

  it('carry every place of the atlas', () => {
    for (const p of places as StoredSpot[]) {
      const s = restore(p);
      const v = view({ center: s.center, radiusLog2: s.radiusLog2, roll: s.roll, name: s.name });
      expect(decodeLink(encodeLink(v))).toEqual(v);
    }
  });

  it('give null for anything damaged, and never throw', () => {
    const good = encodeLink(view());
    const fields = good.slice(1).split('~');
    const with_ = (i: number, text: string): string => `#${fields.map((f, k) => (k === i ? text : f)).join('~')}`;
    const bad = [
      '', '#', '#section-2', 'https://example.org/', '-0.75 0.1 1e6', '#m1~', good.replace('m1', 'm2'),
      fields.slice(0, 7).join('~'), `${good}~`,
      with_(1, '0'), with_(1, '-96'), with_(1, '96.5'), with_(1, '1e9'), with_(1, ''), with_(1, ' 96'),
      with_(2, ''), with_(2, 'a'), with_(2, 'ab+/'), with_(2, 'ab=='), with_(2, 'A'.repeat(40)), with_(3, '\u00e9t\u00e9'),
      with_(2, encodeLink(view({ center: { re: 5n << 96n, im: 0n, prec: 96 } })).split('~')[2]!),
      with_(4, ''), with_(4, 'NaN'), with_(4, 'Infinity'), with_(4, '-1000000'), with_(4, '9'), with_(4, '0x10'),
      with_(5, ''), with_(5, 'north'),
      with_(6, ''), with_(6, 'Observatory!'),
      with_(7, '%'), with_(7, '%E0%A4'), with_(7, 'x'.repeat(81)),
    ];
    for (const text of bad) expect(decodeLink(text), text).toBeNull();
    // Cut short anywhere before the name, it is not a link any more.
    for (let n = 0; n < good.lastIndexOf('~'); n++) expect(decodeLink(good.slice(0, n)), String(n)).toBeNull();
  });

  it('are told apart from typed coordinates', () => {
    expect(looksLikeLink(encodeLink(view()))).toBe(true);
    expect(looksLikeLink('https://example.org/#other')).toBe(true);
    expect(looksLikeLink('m1~96~cut')).toBe(false);
    expect(looksLikeLink('see #m1~96~cut')).toBe(true);
    expect(looksLikeLink('\u22120.7436 + 0.1318i, 1e6')).toBe(false);
  });
});
