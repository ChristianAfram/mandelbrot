/**
 * Arbitrary-precision fixed-point numbers on top of BigInt.
 *
 * A value v with precision p represents the real number v / 2^p. Coordinates in
 * the explorer are never held in a JavaScript number: a 64-bit double runs out of
 * bits at a magnification of roughly 10^13, a CPoint simply grows `prec`.
 */

import { type FloatExp, feNormalize, FE_ZERO } from './floatexp';

export interface CPoint {
  readonly re: bigint;
  readonly im: bigint;
  /** Number of fractional bits shared by both components. */
  readonly prec: number;
}

const HEX_BITS = [0, 1, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4];

/** Number of significant bits of |v| (0 for 0). */
export function bitLength(v: bigint): number {
  if (v === 0n) return 0;
  const h = (v < 0n ? -v : v).toString(16);
  return (h.length - 1) * 4 + HEX_BITS[parseInt(h[0]!, 16)]!;
}

/** v · 2^k, rounding to nearest when bits are dropped. */
export function shiftBig(v: bigint, k: number): bigint {
  if (k === 0) return v;
  if (k > 0) return v << BigInt(k);
  const s = BigInt(-k);
  return (v + (1n << (s - 1n))) >> s;
}

/** Exact conversion of a finite double into fixed point (rounded to `prec` bits). */
export function bigFromNumber(x: number, prec: number): bigint {
  if (x === 0) return 0n;
  if (!Number.isFinite(x)) throw new RangeError(`cannot convert ${x} to fixed point`);
  let e = 0;
  // Scale the double to a 53-bit integer; both steps are exact.
  const mag = Math.floor(Math.log2(Math.abs(x)));
  e = mag - 52;
  let m = x;
  // Split the scaling so that 2^-e never overflows for subnormal inputs.
  if (e < -1000) {
    m *= 2 ** 500;
    m *= 2 ** (-e - 500);
  } else {
    m *= 2 ** -e;
  }
  return shiftBig(BigInt(Math.round(m)), e + prec);
}

/** m · 2^e as fixed point. */
export function bigFromFloatExp(f: FloatExp, prec: number): bigint {
  if (f.m === 0) return 0n;
  return shiftBig(BigInt(Math.round(f.m * 2 ** 60)), f.e - 60 + prec);
}

/** Fixed point to mantissa/exponent. Never over- or underflows. */
export function bigToFloatExp(v: bigint, prec: number): FloatExp {
  if (v === 0n) return FE_ZERO;
  const bl = bitLength(v);
  const drop = bl - 60;
  if (drop <= 0) return feNormalize(Number(v), -prec);
  return feNormalize(Number(v >> BigInt(drop)), drop - prec);
}

/** Fixed point to double (0 when it underflows, ±Infinity when it overflows). */
export function bigToNumber(v: bigint, prec: number): number {
  const f = bigToFloatExp(v, prec);
  if (f.m === 0) return 0;
  if (f.e < -1070) return 0;
  if (f.e > 1024) return f.m > 0 ? Infinity : -Infinity;
  return f.m * 2 ** Math.max(-1000, f.e) * (f.e < -1000 ? 2 ** (f.e + 1000) : 1);
}

/** Parse a decimal literal ("-0.7436438…", "1.5e-30") to fixed point. */
export function parseBig(text: string, prec: number): bigint {
  const t = text.trim().replace(/[_\s\u2009\u202f]/g, '').replace('−', '-');
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(t);
  if (!match || (!match[2] && !match[3])) throw new SyntaxError(`not a number: "${text}"`);
  const frac = match[3] ?? '';
  const digits = (match[2] ?? '') + frac;
  const exp10 = Number(match[4] ?? 0) - frac.length;
  let v = BigInt(digits);
  // An exponent of a few letters can ask for a power of ten that takes hours.
  if (v === 0n || digits.length + exp10 < -Math.LOG10E * Math.LN2 * (prec + 2)) return 0n;
  if (exp10 > 400) throw new RangeError(`too large: "${text}"`);
  if (exp10 >= 0) {
    v = (v * 10n ** BigInt(exp10)) << BigInt(prec);
  } else {
    const den = 10n ** BigInt(-exp10);
    v = ((v << BigInt(prec)) + den / 2n) / den;
  }
  return match[1] === '-' ? -v : v;
}

/** Decimal expansion with a fixed number of fractional digits. */
export function formatBig(v: bigint, prec: number, digits: number): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const scaled = shiftBig(a * 10n ** BigInt(digits), -prec);
  let s = scaled.toString();
  if (digits > 0) {
    s = s.padStart(digits + 1, '0');
    s = `${s.slice(0, -digits)}.${s.slice(-digits)}`;
  }
  return (neg && scaled !== 0n ? '-' : '') + s;
}

// ---------------------------------------------------------------------------
// Complex points
// ---------------------------------------------------------------------------

export function cpoint(re: number, im: number, prec = 64): CPoint {
  return { re: bigFromNumber(re, prec), im: bigFromNumber(im, prec), prec };
}

export function cparse(re: string, im: string, prec: number): CPoint {
  return { re: parseBig(re, prec), im: parseBig(im, prec), prec };
}

export function crescale(p: CPoint, prec: number): CPoint {
  if (p.prec === prec) return p;
  const d = prec - p.prec;
  return { re: shiftBig(p.re, d), im: shiftBig(p.im, d), prec };
}

/** a − b, evaluated at the larger of the two precisions. */
export function csub(a: CPoint, b: CPoint): CPoint {
  const prec = Math.max(a.prec, b.prec);
  const x = crescale(a, prec);
  const y = crescale(b, prec);
  return { re: x.re - y.re, im: x.im - y.im, prec };
}

/** p + (dx + i·dy)·2^exp, keeping p's precision. */
export function coffset(p: CPoint, dx: number, dy: number, exp: number): CPoint {
  return {
    re: p.re + bigFromFloatExp(feNormalize(dx, exp), p.prec),
    im: p.im + bigFromFloatExp(feNormalize(dy, exp), p.prec),
    prec: p.prec,
  };
}

/** Fractional bits needed to address pixels of size 2^-pxLog2 with ample guard. */
export function precisionFor(pxLog2: number): number {
  return Math.max(96, Math.ceil(pxLog2 / 32) * 32 + 64);
}
