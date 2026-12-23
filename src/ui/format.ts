/** Numbers for human eyes. */

import { formatBig } from '../math/bigfixed';
import { decimal } from '../explore/places';

const plain = new Intl.NumberFormat('en');
export const count = (n: number): string => plain.format(Math.round(n));

/** A length of time: "42 s", "3 min 5 s", "1 h 12 min". */
export function period(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) return s % 60 === 0 ? `${s / 60} min` : `${Math.floor(s / 60)} min ${s % 60} s`;
  const m = Math.round(s / 60);
  return m % 60 === 0 ? `${count(m / 60)} h` : `${count(Math.floor(m / 60))} h ${m % 60} min`;
}

/** Round to two significant digits, but keep whole numbers whole. */
const rough = (x: number): string => plain.format(x >= 10 ? Math.round(x) : Number(x.toPrecision(2)));

/** Magnification 2^octaves: plain while short, else mantissa and exponent. */
export function magnification(octaves: number): { mantissa: string; exponent: number | null } {
  if (octaves < 16.6) {
    const m = 2 ** octaves;
    return { mantissa: m < 10 ? m.toFixed(m < 1.05 ? 1 : 2) : count(m), exponent: null };
  }
  const { mantissa, exponent } = decimal(octaves);
  // 9.999 must not be shown as 10.00, but 1.9999999999 is a 2.
  return { mantissa: (Math.floor(mantissa * 100 + 1e-6) / 100).toFixed(2), exponent };
}

const powers = new Map<number, bigint>();
function ten(n: number): bigint {
  let v = powers.get(n);
  if (v === undefined) {
    if (powers.size > 16) powers.clear();
    powers.set(n, (v = 10n ** BigInt(n)));
  }
  return v;
}

/** The first and the last decimals of a number with `digits` decimals. */
export function excerpt(v: bigint, prec: number, digits: number, head: number, tail: number): string {
  if (digits <= head + tail + 1) return formatBig(v, prec, digits).replace('-', '\u2212');
  const all = ((v < 0n ? -v : v) * ten(digits) + (1n << BigInt(prec - 1))) >> BigInt(prec);
  // Dividing by a number of similar length is cheap; writing out all the digits is not.
  const front = (all / ten(digits - head)).toString().padStart(head + 1, '0');
  const back = (all % ten(tail)).toString().padStart(tail, '0');
  return `${v < 0n ? '\u2212' : ''}${front.slice(0, -head)}.${front.slice(-head)}\u2026${back}`;
}

/** Diameters in metres. */
const YARDSTICKS: readonly (readonly [size: number, name: string, plural: string | null])[] = [
  [105, 'a football pitch', 'football pitches'],
  [21600, 'Manhattan is long', null],
  [3.474e6, 'the Moon', null],
  [1.2742e7, 'the Earth', null],
  [1.3927e9, 'the Sun', null],
  [2.992e11, 'the orbit of the Earth', null],
  [9.0e12, 'the orbit of Neptune', null],
  [9.461e15, 'a light-year', 'light-years'],
  [9.5e20, 'the Milky Way', null],
  [8.8e26, 'the observable universe', null],
];
/** Width of the set on screen at the start, metres. */
export const OPENING_WIDTH = 0.3;

/** How large the whole set would be by now. */
export function analogy(octaves: number): (string | { mantissa: string; exponent: number })[] {
  const size = Math.log10(OPENING_WIDTH) + octaves * Math.log10(2);
  let k = YARDSTICKS.length - 1;
  while (k >= 0 && size < Math.log10(YARDSTICKS[k]![0]) - 0.02) k--;
  if (k < 0) return [];
  const [length, name, plural] = YARDSTICKS[k]!;
  const ratio = size - Math.log10(length);
  if (ratio < 0.17) return [`The whole set would be ${plural === 'light-years' ? `${name} wide` : `as wide as ${name}`}`];
  const often = ratio < 4 ? rough(10 ** ratio) : { mantissa: (10 ** (ratio % 1)).toFixed(1), exponent: Math.floor(ratio) };
  if (plural) return ['The whole set would be ', often, ` ${plural} wide`];
  return ['The whole set would be ', often, ` times as wide as ${name}`];
}
