import type { Leg, Nucleus } from '../explore/planner';
import type { Destination, DiscoverArgs, Find, LegArgs, ScanArgs } from '../explore/service';
import type { ArriveArgs, Arrival, OrbitArgs, OrbitData } from '../math/assist';
import type { CPoint } from '../math/bigfixed';
import type { OrbitEnd } from '../math/orbit';

/** A freshly computed stretch of reference orbit together with its BLA slots. */
export interface OrbitChunk {
  id: number;
  /** Orbit entries [from, to) as RGBA32F texels. */
  from: number;
  to: number;
  orbit: Float32Array;
  /** BLA slots [slotFrom, slotTo), 8 floats each. */
  slotFrom: number;
  slotTo: number;
  bla: Float32Array;
  /** Higher-level slots inside the already transmitted range that completed only now. */
  lateSlots: Int32Array;
  lateBla: Float32Array;
  end: OrbitEnd;
  /** Worker time spent on this chunk, ms. */
  ms: number;
}

export interface OrbitRequest {
  id: number;
  center: CPoint;
  prec: number;
  /** Known period when the centre is a nucleus, else 0. */
  period: number;
  /** The orbit pauses at this many entries until extended. */
  target: number;
}

export interface VerifyPoint {
  re: bigint;
  im: bigint;
}

export interface VerifyArgs {
  points: VerifyPoint[];
  prec: number;
  maxIter: number;
  /** Leave the remaining points out once this much time has passed. */
  budgetMs: number;
}

export interface VerifyResult {
  n: number;
  nu: number;
  escaped: boolean;
  logDE: number;
}

/** Remote calls: name → [arguments, result]. */
export interface Calls {
  /** Iterate points with plain arbitrary-precision arithmetic. */
  verify: [VerifyArgs, VerifyResult[]];
  /** Plan the next stretch of a dive. */
  leg: [LegArgs, Leg | null];
  /** Find the most prominent minibrots in a view. */
  scan: [ScanArgs, Find[]];
  /** Bring one of them to full precision. */
  resolve: [Find, Nucleus | null];
  /** Invent a destination. */
  discover: [DiscoverArgs, Destination | null];
}

/** Work that the service passes on if the platform offers something faster. */
export interface Favours {
  arrive: [ArriveArgs, Arrival | null];
  orbit: [OrbitArgs, OrbitData];
}

export type ToWorker =
  | { type: 'orbit'; request: OrbitRequest }
  | { type: 'extend'; id: number; target: number }
  | { type: 'cancel'; id: number }
  | { type: 'call'; id: number; priority: number; name: keyof Calls; args: unknown }
  /** Native code is available from now on. */
  | { type: 'assist' }
  | { type: 'favour'; id: number; value?: unknown; error?: string };

export type FromWorker =
  | { type: 'chunk'; chunk: OrbitChunk }
  | { type: 'result'; id: number; value: unknown }
  | { type: 'error'; id: number; message: string }
  | { type: 'ask'; id: number; name: keyof Favours; args: unknown };
