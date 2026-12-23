/** Escape radius B = 2^10. Large enough that smooth colouring has no visible seams. */
export const BAILOUT_LOG2 = 10;
export const BAILOUT_SQ = 2 ** (2 * BAILOUT_LOG2);

/** Orbit values smaller than this are stored as mantissa + exponent. */
export const TINY_LOG2 = -48;
export const TINY = 2 ** TINY_LOG2;

/** Exponent marking an exact zero in the orbit (z₀, or the end of a period). */
export const ZERO_EXP = -(2 ** 29);

/**
 * Tolerance of the bivariate linear approximation. A block of iterations is
 * skipped only while the neglected δ² term is below 2^BLA_EPS_LOG2 of the kept
 * terms, i.e. at the rounding noise of the 24-bit floats the GPU works in.
 */
export const BLA_EPS_LOG2 = -23;

/** Smallest stored block: 2^BLA_MIN_LEVEL iterations. */
export const BLA_MIN_LEVEL = 2;
export const BLA_MAX_LEVEL = 24;

/** Marks a table slot that must never be taken. */
export const BLA_INVALID = -1e30;
