/** Ground truth for many points at once: plain z² + c in arbitrary precision on all cores. */

import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { ExactResult } from '../../src/math/escape';
import type { BruteReply, BruteRequest } from './brute-worker';

export class Brute {
  private readonly idle: Worker[] = [];
  private readonly queue: BruteRequest[] = [];
  private readonly open = new Map<number, (r: ExactResult) => void>();
  private readonly workers: Worker[];
  private next = 0;

  constructor(threads = Math.max(1, availableParallelism() - 1)) {
    this.workers = Array.from({ length: threads }, () => {
      const w = new Worker(new URL('./brute-worker.ts', import.meta.url), { execArgv: ['--import', 'tsx'] });
      w.on('message', ({ id, result }: BruteReply) => {
        this.open.get(id)!(result);
        this.open.delete(id);
        this.idle.push(w);
        this.dispatch();
      });
      w.on('error', (e) => { throw e; });
      this.idle.push(w);
      return w;
    });
  }

  iterate(request: Omit<BruteRequest, 'id'>): Promise<ExactResult> {
    return new Promise((resolve) => {
      const id = this.next++;
      this.open.set(id, resolve);
      this.queue.push({ id, ...request });
      this.dispatch();
    });
  }

  private dispatch(): void {
    while (this.queue.length > 0 && this.idle.length > 0) this.idle.pop()!.postMessage(this.queue.shift()!);
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}
