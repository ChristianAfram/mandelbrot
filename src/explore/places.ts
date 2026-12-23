/** Places: naming them, writing them down, reading them back. */

import { bigToNumber, crescale, formatBig, parseBig, precisionFor, type CPoint } from '../math/bigfixed';
import { GATEWAYS, type Guide, type Leg } from './planner';

export interface Spot {
  name: string;
  center: CPoint;
  /** log2 of half the shorter side of the view. */
  radiusLog2: number;
  roll: number;
  /** A nucleus in or near the view, if one is known. */
  guide: Guide | null;
  /** The way there from home, if it was planned. */
  path?: readonly Leg[];
}

interface StoredPoint {
  re: string;
  im: string;
  prec: number;
}

/** JSON-safe form of a spot. Coordinates are exact, in base 36. */
export interface StoredSpot {
  name: string;
  at: StoredPoint;
  r: number;
  roll: number;
  /** Without a position of its own, the guide is the centre itself. */
  guide?: { at?: StoredPoint; period: number };
}

const big36 = (text: string): bigint => {
  const negative = text.startsWith('-');
  let v = 0n;
  // Ten digits at a time stay exact in a double.
  for (let i = negative ? 1 : 0; i < text.length; i += 10) {
    const part = text.slice(i, i + 10);
    v = v * 36n ** BigInt(part.length) + BigInt(parseInt(part, 36));
  }
  return negative ? -v : v;
};

const storePoint = (p: CPoint): StoredPoint => ({ re: p.re.toString(36), im: p.im.toString(36), prec: p.prec });
const restorePoint = (p: StoredPoint): CPoint => ({ re: big36(p.re), im: big36(p.im), prec: p.prec });
const same = (a: CPoint, b: CPoint): boolean => a.prec === b.prec && a.re === b.re && a.im === b.im;

export function store(s: Spot): StoredSpot {
  const { center, guide } = s;
  return {
    name: s.name, at: storePoint(center), r: s.radiusLog2, roll: s.roll,
    ...(guide && { guide: { ...(!same(guide.center, center) && { at: storePoint(guide.center) }), period: guide.period } }),
  };
}

export function restore(s: StoredSpot): Spot {
  const center = restorePoint(s.at);
  const g = s.guide;
  return {
    name: s.name, center, radiusLog2: s.r, roll: s.roll,
    guide: g ? { center: g.at ? restorePoint(g.at) : center, period: g.period } : null,
  };
}

/** The part of the set that a point belongs to. */
export function regionOf(center: CPoint, radiusLog2: number): string {
  if (radiusLog2 > -1.2) return 'The Mandelbrot set';
  const c = crescale(center, 64);
  const x = bigToNumber(c.re, 64);
  const y = Math.abs(bigToNumber(c.im, 64));
  let best = '';
  let least = 0.075;
  for (const g of GATEWAYS) {
    const d = Math.hypot(g.x - x, g.y - y);
    if (d < least) {
      least = d;
      best = g.name;
    }
  }
  if (best) return best;
  if (x < -1.41) return 'The Needle';
  if (Math.hypot(x + 1, y) < 0.27) return 'The period-2 disc';
  return 'The outer shore';
}

/** Significant decimals needed to tell neighbouring pixels apart. */
export const digitsFor = (radiusLog2: number): number => Math.max(6, Math.ceil((-radiusLog2 + 12) * Math.LOG10E * Math.LN2) + 2);

const minus = (text: string): string => text.replace('-', '\u2212');

export function coordinates(center: CPoint, digits: number): { re: string; im: string } {
  return { re: minus(formatBig(center.re, center.prec, digits)), im: minus(formatBig(center.im, center.prec, digits)) };
}

/** Magnification 2^octaves in the form mantissa·10^exponent. */
export function decimal(octaves: number): { mantissa: number; exponent: number } {
  const l = octaves * Math.LOG10E * Math.LN2;
  const exponent = Math.floor(l + 1e-9);
  return { mantissa: 10 ** (l - exponent), exponent };
}

/** A view as text that parseLocation understands. */
export function describe(center: CPoint, radiusLog2: number, zoom: number, roll: number): string {
  const { re, im } = coordinates(center, digitsFor(radiusLog2));
  const { mantissa, exponent } = decimal(Math.max(0, zoom));
  const lines = [`Re ${re}`, `Im ${im}`, `Magnification ${mantissa.toFixed(4)}e${exponent}`];
  if (Math.abs(roll) > 1e-3) lines.push(`Roll ${roll.toFixed(3)}`);
  return lines.join('\n').replaceAll('\u2212', '-');
}

export interface Location {
  center: CPoint;
  /** Octaves relative to the home view. */
  zoom: number;
  roll: number;
}

/** Reads two coordinates, a magnification and optionally a roll angle from free text. */
export function parseLocation(text: string): Location | null {
  const clean = text.replaceAll('\u2212', '-').replace(/[×x]\s*10\s*\^?\s*/gi, 'e').replace(/(\d)\s+(?=e[-+]?\d)/gi, '$1');
  const found = [...clean.matchAll(/([-+]?)\s*(\d+(?:\.\d*)?|\.\d+)(?:e([-+]?\d+))?\s*(i?)/gi)];
  if (found.length < 2) return null;
  const read = (m: RegExpMatchArray): string => `${m[1] === '-' ? '-' : ''}${m[2]}${m[3] ? `e${m[3]}` : ''}`;
  const [a, b, c, d] = found as [RegExpMatchArray, RegExpMatchArray, RegExpMatchArray?, RegExpMatchArray?];
  let zoom = 0;
  if (c) zoom = Math.log2(Number(c[2])) + Number(c[3] ?? 0) * Math.log2(10);
  if (!Number.isFinite(zoom) || zoom < 0) zoom = 0;
  zoom = Math.min(zoom, 2 ** 20);
  try {
    const prec = precisionFor(zoom + 48);
    const center = { re: parseBig(read(a), prec), im: parseBig(read(b), prec), prec };
    const size = Math.max(Math.abs(bigToNumber(center.re, prec)), Math.abs(bigToNumber(center.im, prec)));
    if (!(size <= 4)) return null;
    const roll = d ? Number(read(d)) % (2 * Math.PI) : 0;
    return { center, zoom, roll: roll || 0 };
  } catch {
    return null;
  }
}
