/** The binary and textual forms in which the native core hands over its results. */

import type { Arrival, OrbitData } from '../math/assist';
import type { OrbitEnd } from '../math/orbit';
import type { OrbitChunk } from '../worker/protocol';

const ENDS: readonly OrbitEnd[] = ['open', 'escaped', 'periodic', 'limit'];

/** See `Orbit::chunk` in desktop/core/src/orbit.rs. */
export function readChunk(id: number, data: ArrayBuffer): OrbitChunk {
  const [from, to, slotFrom, slotTo, late, end] = new Uint32Array(data, 0, 6) as unknown as [number, number, number, number, number, number];
  const [ms] = new Float32Array(data, 24, 1);
  let at = 32;
  const floats = (n: number): Float32Array => {
    const part = new Float32Array(data, at, n);
    at += n * 4;
    return part;
  };
  return {
    id, from, to, orbit: floats((to - from) * 4), slotFrom, slotTo, bla: floats((slotTo - slotFrom) * 8),
    lateBla: floats(late * 8), lateSlots: new Int32Array(data, at, late), end: ENDS[end]!, ms: ms!,
  };
}

/** See `Orbit::whole`. */
export function readWhole(data: ArrayBuffer): OrbitData {
  const [length, slots, end] = new Uint32Array(data, 0, 3) as unknown as [number, number, number];
  const table = 16 + length * 16;
  return {
    end: ENDS[end]!,
    x: new Float64Array(data, 16, length),
    y: new Float64Array(data, 16 + length * 8, length),
    table: new Float32Array(data, table, slots * 8),
    e: new Int32Array(data, table + slots * 32, length),
  };
}

export const hex = (v: bigint): string => v.toString(16);
export const unhex = (t: string): bigint => (t.startsWith('-') ? -BigInt(`0x${t.slice(1)}`) : BigInt(`0x${t}`));

/** zr zi Dr Di De x y e */
export function readArrival(text: string): Arrival {
  const w = text.split(' ') as [string, string, string, string, string, string, string, string];
  return { zr: unhex(w[0]), zi: unhex(w[1]), Dr: unhex(w[2]), Di: unhex(w[3]), De: Number(w[4]), x: Number(w[5]), y: Number(w[6]), e: Number(w[7]) };
}
