/**
 * Comparing a sample of the picture with the exact result.
 *
 * A sample is right if its value is the exact value of a point less than 1/64 of a
 * pixel away. That is what rounding does: it moves points a little. A tolerance in
 * iterations would not do, because the same tiny move changes the count by next to
 * nothing out in the open, and by whole iterations right at the boundary.
 */

import type { ExactResult } from './escape';

/** Largest tolerable shift, in pixels: the distance between neighbouring samples. */
export const TOLERANCE = 1 / 64;
/** The picture stores fractions of an iteration in steps of this size. */
const STEP = 1 / 4096;

export interface Sample {
  verdict: 'escaped' | 'interior' | 'open';
  nu: number;
  /** log2 of the estimated distance from the boundary, in pixels. */
  logDE: number;
}

export interface Judgement {
  /** Undecidable: a shift within the tolerance could cross the boundary. */
  verdict: 'right' | 'wrong' | 'undecidable';
  /** How far away the nearest point with this value lies, in pixels. */
  shift: number;
  /** The difference in iterations. */
  off: number;
}

/** @param level log2 of the number of pixels per unit of the plane */
export function judge(sample: Sample, truth: ExactResult, level: number): Judgement {
  const undecidable: Judgement = { verdict: 'undecidable', shift: 0, off: 0 };
  const wrong: Judgement = { verdict: 'wrong', shift: Infinity, off: Infinity };
  const edge = Math.log2(TOLERANCE);
  // Interior points need proof, so even close to the boundary there is no excuse.
  if (sample.verdict === 'interior') return truth.escaped ? wrong : { verdict: 'right', shift: 0, off: 0 };
  // The exact orbit has not escaped yet, and may never do so.
  if (!truth.escaped) return sample.logDE < edge ? undecidable : wrong;
  if (truth.logDE + level < edge) return undecidable;
  // The count changes by 1/(ln 2 · distance) per pixel in the direction of its steepest change.
  const off = Math.abs(truth.nu - sample.nu);
  const shift = Math.max(0, off - STEP) * 2 ** (truth.logDE + level) * Math.LN2;
  return { verdict: shift <= TOLERANCE ? 'right' : 'wrong', shift, off };
}
