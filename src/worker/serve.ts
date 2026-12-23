/**
 * The compute service. Runs inside a worker, or — if workers are unavailable —
 * on the main thread in the same short slices.
 */

import { explorer, OrbitCache } from '../explore/service';
import { help } from '../math/assist';
import { crescale } from '../math/bigfixed';
import { escapeExact } from '../math/escape';
import { ReferenceOrbit } from '../math/orbit';
import { slice, type Task } from '../math/task';
import type { Calls, Favours, FromWorker, OrbitChunk, OrbitRequest, ToWorker, VerifyArgs, VerifyResult } from './protocol';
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

/** A finished orbit in one piece. */
function wholeChunk(id: number, orbit: ReferenceOrbit): OrbitChunk {
  const { bla, length } = orbit;
  return {
    id, from: 0, to: length, orbit: orbit.packTexels(0, length),
    slotFrom: 0, slotTo: bla.slots, bla: bla.table.slice(0, bla.slots * 8),
    lateSlots: new Int32Array(0), lateBla: new Float32Array(0), end: orbit.end, ms: 0,
  };
}

function* verify(args: VerifyArgs): Task<VerifyResult[]> {
  const { points, prec, maxIter, budgetMs } = args;
  const out: VerifyResult[] = [];
  const end = performance.now() + budgetMs;
  for (const { re, im } of points) {
    out.push(yield* escapeExact({ re, im, prec }, prec, maxIter));
    if (performance.now() > end) break;
  }
  return out;
}

export function serve(post: Post): (message: ToWorker) => void {
  const scheduler = new Scheduler();
  const cache = new OrbitCache();
  const calls: { [K in keyof Calls]: (args: Calls[K][0]) => Task<Calls[K][1]> } = { verify, ...explorer(cache) };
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
    // The planner may have computed this very orbit already.
    const ready = r.period > 0 ? cache.peek(crescale(r.center, r.prec), r.period) : null;
    if (ready) {
      const chunk = wholeChunk(r.id, ready);
      post({ type: 'chunk', chunk }, [chunk.orbit.buffer, chunk.bla.buffer]);
      return;
    }
    orbits.set(r.id, { orbit: new ReferenceOrbit(r.center, r.prec, r.period), target: r.target, sent: 0 });
    resume(r.id);
  };

  const favours = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  let asked = 0;
  const ask = <K extends keyof Favours>(name: K) => (args: Favours[K][0]): Promise<Favours[K][1]> => new Promise((resolve, reject) => {
    const id = ++asked;
    favours.set(id, { resolve: resolve as (v: unknown) => void, reject });
    post({ type: 'ask', id, name, args }, []);
  });

  return (m) => {
    switch (m.type) {
      case 'assist':
        help.assistant = { arrive: ask('arrive'), orbit: ask('orbit') };
        break;
      case 'favour': {
        const f = favours.get(m.id);
        favours.delete(m.id);
        if (m.error === undefined) f?.resolve(m.value);
        else f?.reject(new Error(m.error));
        break;
      }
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
