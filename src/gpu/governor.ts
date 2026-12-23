/**
 * Keeps GPU work inside the frame budget.
 *
 * Every frame ends with two fences: one after the iteration passes, one after
 * the image has been drawn. Their completion times yield the cost of a unit of
 * iteration work and of drawing, from which the next budget follows. This works
 * on every browser; no timer-query extension is needed.
 */

import type { GL } from './gl';

interface Frame {
  issued: number;
  work: number;
  iterated: WebGLSync | null;
  drawn: WebGLSync;
  iterMs: number;
}

export class Governor {
  /** Weighted pixel·steps the next frame may spend. */
  budget = 4e6;
  /** Smoothed GPU time per frame for iterating and for drawing, ms. */
  iterMs = 0;
  drawMs = 0;
  /** Display refresh interval, ms. */
  refresh = 1000 / 60;
  /** Smoothed interval between frames, ms. */
  interval = 1000 / 60;

  private readonly frames: Frame[] = [];
  private finished = 0;
  /** Milliseconds per unit of work. */
  private unit = 0;
  private timer = 0;
  private lastTick = 0;
  private recent: number[] = [];

  constructor(private readonly gl: GL) {}

  /** Frames submitted to the GPU that it has not finished yet. */
  get backlog(): number {
    return this.frames.length;
  }

  /** Call once per animation frame. */
  tick(now: number): void {
    const dt = now - this.lastTick;
    this.lastTick = now;
    if (dt > 0 && dt < 250) {
      this.interval += (dt - this.interval) * 0.08;
      this.recent.push(dt);
      if (this.recent.length >= 90) {
        // The display's own pace shows in the fastest frames.
        const sorted = this.recent.sort((a, b) => a - b);
        this.refresh = Math.min(17, Math.max(4, sorted[Math.floor(sorted.length * 0.15)]!));
        this.recent = [];
      }
    }
    this.poll();
  }

  /** Marks the end of the iteration passes. */
  iterated(): WebGLSync | null {
    return this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  }

  /** Marks the end of the frame. */
  submit(iterated: WebGLSync | null, work: number): void {
    const { gl } = this;
    const drawn = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!drawn) return;
    this.frames.push({ issued: performance.now(), work, iterated, drawn, iterMs: 0 });
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      this.poll();
      if (this.frames.length > 0) this.schedule();
    }, 3);
  }

  private done(sync: WebGLSync): boolean {
    return this.gl.getSyncParameter(sync, this.gl.SYNC_STATUS) === this.gl.SIGNALED;
  }

  private poll(): void {
    const { gl } = this;
    while (this.frames.length > 0) {
      const f = this.frames[0]!;
      const now = performance.now();
      if (f.iterated && this.done(f.iterated)) {
        gl.deleteSync(f.iterated);
        f.iterated = null;
        const from = Math.max(f.issued, this.finished);
        f.iterMs = Math.max(0.2, now - from);
        this.finished = now;
        if (f.work > 0) {
          const unit = f.iterMs / f.work;
          // React at once when work gets dearer, relax slowly when it gets cheaper.
          this.unit = this.unit === 0 ? unit : this.unit + (unit - this.unit) * (unit > this.unit ? 0.5 : 0.15);
          this.iterMs += (f.iterMs - this.iterMs) * 0.15;
        }
      }
      if (!this.done(f.drawn)) return;
      gl.deleteSync(f.drawn);
      const drawMs = Math.max(0, now - Math.max(f.issued, this.finished));
      this.finished = now;
      this.drawMs += (drawMs - this.drawMs) * 0.1;
      if (f.work === 0) this.iterMs *= 0.9;
      this.frames.shift();
    }
  }

  /**
   * Set the budget of the next frame.
   * @param moving true while the picture has to stay fluid
   */
  plan(moving: boolean): void {
    const target = this.refresh * (moving ? 0.62 : 1.5);
    // Slow hardware still has to make progress: grant a share of the draw time.
    const allow = Math.max(target - this.drawMs, this.drawMs * (moving ? 0.5 : 1.5), 2);
    const wanted = this.unit > 0 ? allow / this.unit : this.budget;
    const next = Math.min(wanted, this.budget * 1.35);
    this.budget = Math.min(6e8, Math.max(4e5, next));
    if (this.frames.length > 2) this.budget = Math.max(4e5, this.budget * 0.5);
  }

  reset(): void {
    this.frames.length = 0;
    this.finished = 0;
  }
}
