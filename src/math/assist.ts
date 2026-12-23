/**
 * Help with the loops that work on big integers.
 *
 * The desktop application runs them in native code. Everything around them stays the
 * same, and so do the results, to the last bit. A browser offers no such help; there
 * the loops run in TypeScript.
 */

import type { CPoint } from './bigfixed';
import type { OrbitEnd } from './orbit';

export interface ArriveArgs {
  /** The point, already at the precision to work with. */
  center: CPoint;
  period: number;
  /** Significant bits of the derivative. */
  bits: number;
  /** Follow the derivative in high precision, not just in doubles. */
  long: boolean;
}

/** An orbit after one period: z, and z′ = (Dr + i·Di)·2^(De − bits) or (x + iy)·2^e. */
export interface Arrival {
  zr: bigint;
  zi: bigint;
  Dr: bigint;
  Di: bigint;
  De: number;
  x: number;
  y: number;
  e: number;
}

/** A reference orbit in double precision with its table of approximations. */
export interface OrbitData {
  end: OrbitEnd;
  x: Float64Array;
  y: Float64Array;
  e: Int32Array;
  table: Float32Array;
}

export interface OrbitArgs {
  center: CPoint;
  period: number;
  /** Entries needed, unless the orbit ends before. */
  length: number;
}

export interface Assistant {
  /** Null if the point escapes on the way. */
  arrive(args: ArriveArgs): Promise<Arrival | null>;
  orbit(args: OrbitArgs): Promise<OrbitData>;
}

export const help: { assistant: Assistant | null } = { assistant: null };
