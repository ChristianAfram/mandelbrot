/** Worker-side scheduler: runs prioritised tasks in short slices. */

import { slice, type Task } from '../math/task';

interface Entry {
  id: number;
  priority: number;
  order: number;
  task: Task<unknown>;
  done(value: unknown): void;
  failed(error: unknown): void;
  /** Cannot go on before a promise is settled. */
  waiting: boolean;
}

const SLICE_MS = 10;

export class Scheduler {
  private readonly entries = new Map<number, Entry>();
  private order = 0;
  private running = false;
  private readonly channel = new MessageChannel();

  constructor() {
    this.channel.port1.onmessage = () => this.turn();
  }

  /** Higher priority runs first; equal priorities run newest first. */
  add<T>(id: number, priority: number, task: Task<T>, done: (value: T) => void, failed: (error: unknown) => void): void {
    this.entries.set(id, { id, priority, order: this.order++, task, done: done as (v: unknown) => void, failed, waiting: false });
    this.kick();
  }

  cancel(id: number): void {
    this.entries.delete(id);
  }

  has(id: number): boolean {
    return this.entries.has(id);
  }

  private kick(): void {
    if (this.running || ![...this.entries.values()].some((e) => !e.waiting)) return;
    this.running = true;
    this.channel.port2.postMessage(0);
  }

  private turn(): void {
    this.running = false;
    let next: Entry | null = null;
    for (const e of this.entries.values()) {
      if (e.waiting) continue;
      if (!next || e.priority > next.priority || (e.priority === next.priority && e.order > next.order)) next = e;
    }
    if (!next) return;
    slice.deadline = performance.now() + SLICE_MS;
    try {
      const r = next.task.next();
      if (r.done) {
        this.entries.delete(next.id);
        next.done(r.value);
      } else if (r.value) {
        const entry = next;
        entry.waiting = true;
        void r.value.then(() => {
          entry.waiting = false;
          this.kick();
        });
      }
    } catch (error) {
      this.entries.delete(next.id);
      next.failed(error);
    }
    this.kick();
  }
}
