/**
 * A double mantissa with a separate integer exponent: value = m · 2^e.
 * Normalised so that 0.5 ≤ |m| < 1 (or m = 0). Gives double-precision accuracy
 * with an exponent range that no zoom depth can exhaust.
 */
export interface FloatExp {
  readonly m: number;
  readonly e: number;
}

export const FE_ZERO: FloatExp = { m: 0, e: 0 };

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

/** Binary exponent x such that 0.5 ≤ |v|·2^-x < 1, for finite non-zero v. */
export function exponentOf(v: number): number {
  f64[0] = v;
  const bits = (u32[1]! >>> 20) & 0x7ff;
  if (bits !== 0) return bits - 1022;
  if (v === 0) return 0;
  f64[0] = v * 2 ** 64; // subnormal
  return ((u32[1]! >>> 20) & 0x7ff) - 1022 - 64;
}

/** 2^e for |e| within double range, 0 below it. */
export function pow2(e: number): number {
  return e < -1074 ? 0 : 2 ** e;
}

export function feNormalize(m: number, e: number): FloatExp {
  if (m === 0) return FE_ZERO;
  const x = exponentOf(m);
  // Two-step scaling keeps the multiplication exact for extreme inputs.
  const scaled = x > 1000 ? m * 2 ** -1000 * 2 ** (1000 - x) : m * 2 ** -x;
  return { m: scaled, e: e + x };
}

export function feMul(a: FloatExp, b: FloatExp): FloatExp {
  return feNormalize(a.m * b.m, a.e + b.e);
}

export function feToNumber(a: FloatExp): number {
  if (a.m === 0 || a.e < -1074) return 0;
  return a.e < -1000 ? a.m * 2 ** (a.e + 100) * 2 ** -100 : a.m * 2 ** a.e;
}

/** log2 |a|; −Infinity for zero. */
export function feLog2(a: FloatExp): number {
  return a.m === 0 ? -Infinity : Math.log2(Math.abs(a.m)) + a.e;
}
