import { bigToFloatExp, csub, type CPoint } from '../../src/math/bigfixed';
import { feLog2 } from '../../src/math/floatexp';

/** log2 |a − b|, −∞ when equal. */
export function distanceLog2(a: CPoint, b: CPoint): number {
  const d = csub(a, b);
  const x = feLog2(bigToFloatExp(d.re, d.prec));
  const y = feLog2(bigToFloatExp(d.im, d.prec));
  const hi = Math.max(x, y);
  if (hi === -Infinity) return hi;
  const lo = Math.min(x, y);
  return hi + 0.5 * Math.log2(1 + 4 ** Math.max(lo - hi, -200));
}
