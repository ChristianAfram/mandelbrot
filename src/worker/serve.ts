/**
 * The compute service. Runs inside a worker, or — if workers are unavailable —
 * on the main thread in the same short slices.
 */

import { escapeExact } from '../math/escape';
import { ReferenceOrbit } from '../math/orbit';
import { slice, type Task } from '../math/task';
import type { Calls, FromWorker, OrbitChunk, OrbitRequest, ToWorker, VerifyArgs, VerifyResult } from './protocol';
import { Scheduler } from './tasks';

type Post = (message: FromWorker, transfer: Transferable[]) => void;

function takeChunk(id: number, orbit: ReferenceOrbit, from: number, ms: number): OrbitChunk {
  const { bla } = orbit;
  const slotFrom = bla.flushed;
  const slotTo = bla.slots;
  const lateSlots = Int32Array.from(bla.late);
  const lateBla = new Float32Array(lateSlots.length * 8);
  lateSlots.forEach((s, i) => lateBla.set(bla.table.subarray(s * 8, s * 8 + 8), i * 8));
  bla.late.length = 0;
  bla.flushed = slotTo;
  return {
    id, from, to: orbit.length, orbit: orbit.packTexels(from, orbit.length),
    slotFrom, slotTo, bla: bla.table.slice(slotFrom * 8, slotTo * 8),
    lateSlots, lateBla, end: orbit.end, ms,
  };
}

function* verify(args: VerifyArgs): Task<VerifyResult[]> {
  const out: VerifyResult[] = [];
  for (const p of args.points) out.push(yield* escapeExact({ re: p.re, im: p.im, prec: args.prec }, args.prec, args.maxIter));
  return out;
}

const calls: { [K in keyof Calls]: (args: Calls[K][0]) => Task<Calls[K][1]> } = { verify };

export function serve(post: Post): (message: ToWorker) => void {
  const scheduler = new Scheduler();
  const orbits = new Map<number, { orbit: ReferenceOrbit; target: number; sent: number }>();

  function* stream(id: number): Task<void> {
    const entry = orbits.get(id)!;
    const { orbit } = entry;
    let ms = 0;
    while (orbit.end === 'open' && orbit.length < entry.target) {
      const t0 = performance.now();
      orbit.advance(entry.target, slice.deadline);
      ms += performance.now() - t0;
      // First data as early as possible, then in growing chunks.
      const fresh = orbit.length - entry.sent;
      if (orbit.end !== 'open' || orbit.length >= entry.target || fresh >= Math.max(1024, entry.sent * 0.3)) {
        const chunk = takeChunk(id, orbit, entry.sent, ms);
        ms = 0;
        entry.sent = orbit.length;
        post({ type: 'chunk', chunk }, [chunk.orbit.buffer, chunk.bla.buffer, chunk.lateBla.buffer, chunk.lateSlots.buffer]);
      }
      yield;
    }
    if (orbit.end !== 'open') orbits.delete(id);
  }

  const resume = (id: number): void => {
    if (!scheduler.has(id)) scheduler.add(id, 10, stream(id), () => {}, (e) => fail(id, e));
  };
  const fail = (id: number, e: unknown): void => post({ type: 'error', id, message: e instanceof Error ? e.message : String(e) }, []);
  const open = (r: OrbitRequest): void => {
    orbits.set(r.id, { orbit: new ReferenceOrbit(r.center, r.prec, r.period), target: r.target, sent: 0 });
    resume(r.id);
  };

  return (m) => {
    switch (m.type) {
      case 'orbit':
        open(m.request);
        break;
      case 'extend': {
        const entry = orbits.get(m.id);
        if (entry && m.target > entry.target) {
          entry.target = m.target;
          resume(m.id);
        }
        break;
      }
      case 'cancel':
        scheduler.cancel(m.id);
        orbits.delete(m.id);
        break;
      case 'call':
        scheduler.add(
          m.id, m.priority, (calls[m.name] as (a: unknown) => Task<unknown>)(m.args),
          (value) => post({ type: 'result', id: m.id, value }, []),
          (e) => fail(m.id, e),
        );
        break;
    }
  };
}
