/** Main-thread handle to the compute service. */

import type { Assistant } from '../math/assist';
import type { Calls, FromWorker, OrbitChunk, OrbitRequest, ToWorker, VerifyArgs, VerifyResult } from './protocol';
import { serve } from './serve';
import ComputeWorker from './worker?worker&inline';

let nextId = 1;
/** Ids are unique across all clients, so they double as cache keys. */
export const allocateId = (): number => nextId++;

/** Native code that takes over the loops with big integers. */
export interface NativeCore extends Assistant {
  stream(request: OrbitRequest, onChunk: (chunk: OrbitChunk) => void): void;
  extend(id: number, target: number): void;
  cancel(id: number): void;
  verify(args: VerifyArgs): Promise<VerifyResult[]>;
}

export interface Pending<T> {
  promise: Promise<T>;
  cancel(): void;
}

export class ComputeClient {
  readonly threaded: boolean;
  private send: (m: ToWorker) => void;
  private readonly orbits = new Map<number, (chunk: OrbitChunk) => void>();
  private readonly calls = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();

  constructor(private readonly native: NativeCore | null = null) {
    try {
      const worker = new ComputeWorker();
      worker.onmessage = (e: MessageEvent<FromWorker>) => this.receive(e.data);
      // A blocked worker (strict CSP) reports asynchronously: fall back then too.
      worker.onerror = () => this.fallBack();
      this.send = (m) => worker.postMessage(m);
      this.threaded = true;
    } catch {
      this.send = () => {};
      this.threaded = false;
      this.fallBack();
    }
    if (native) this.post({ type: 'assist' });
  }

  private readonly log: ToWorker[] = [];
  private inline = false;
  private heard = false;

  private fallBack(): void {
    if (this.inline || this.heard) return;
    this.inline = true;
    const handle = serve((m) => queueMicrotask(() => this.receive(m)));
    this.send = handle;
    for (const m of this.log.splice(0)) handle(m);
  }

  private post(m: ToWorker): void {
    if (!this.heard && !this.inline) this.log.push(m);
    this.send(m);
  }

  private receive(m: FromWorker): void {
    if (!this.heard) {
      this.heard = true;
      this.log.length = 0;
    }
    switch (m.type) {
      case 'chunk':
        this.orbits.get(m.chunk.id)?.(m.chunk);
        if (m.chunk.end !== 'open') this.orbits.delete(m.chunk.id);
        break;
      case 'result':
        this.calls.get(m.id)?.resolve(m.value);
        this.calls.delete(m.id);
        break;
      case 'error':
        this.calls.get(m.id)?.reject(new Error(m.message));
        this.calls.delete(m.id);
        break;
      case 'ask': {
        const { id } = m;
        const favour = (this.native![m.name] as (a: unknown) => Promise<unknown>)(m.args);
        favour.then(
          (value) => this.send({ type: 'favour', id, value }),
          (e: unknown) => this.send({ type: 'favour', id, error: String(e) }),
        );
        break;
      }
    }
  }

  orbit(request: OrbitRequest, onChunk: (chunk: OrbitChunk) => void): void {
    if (this.native) {
      this.native.stream(request, onChunk);
      return;
    }
    this.orbits.set(request.id, onChunk);
    this.post({ type: 'orbit', request });
  }

  extend(id: number, target: number): void {
    if (this.native) this.native.extend(id, target);
    else this.post({ type: 'extend', id, target });
  }

  cancel(id: number): void {
    this.native?.cancel(id);
    this.orbits.delete(id);
    this.calls.get(id)?.reject(new Error('cancelled'));
    this.calls.delete(id);
    this.post({ type: 'cancel', id });
  }

  call<K extends keyof Calls>(name: K, args: Calls[K][0], priority = 1): Pending<Calls[K][1]> {
    if (this.native && name === 'verify') {
      return { promise: this.native.verify(args as VerifyArgs) as Promise<Calls[K][1]>, cancel: () => {} };
    }
    const id = allocateId();
    const promise = new Promise<Calls[K][1]>((resolve, reject) => {
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject });
    });
    this.post({ type: 'call', id, priority, name, args });
    return { promise, cancel: () => this.cancel(id) };
  }
}
