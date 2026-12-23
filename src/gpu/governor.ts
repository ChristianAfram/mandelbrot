/**
 * Keeps GPU work inside the frame budget.
 *
 * Two numbers matter: what a unit of iteration work costs, and what it costs to
 * draw the picture. Timer queries deliver both directly. Browsers without them
 * only reveal when a whole frame is finished; there, the two are separated by
 * regression over recent frames, which contain different amounts of work.
 */

import type { GL } from './gl';

interface TimerExtension {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

interface Frame {
  /** When its first command was given. */
  began: number;
  work: number;
  painted: boolean;
  done: WebGLSync;
}

const enum Kind {
  Iterate,
  Draw,
}

/** Timers count in steps. What takes less than one of them reads as zero, but is not free. */
const TICK = 0.02;
/** A pass this short, ms, is over before it has really begun. */
const BRIEF = 0.25;
/** Least and largest budget. The largest is out of reach for today's hardware within a frame. */
const LEAST = 4e5;
const MOST = 2e10;
/** After a rest this long, ms, a card may have slowed its clock down. */
const REST = 1000;

export class Governor {
  /** Weighted pixel·steps the next frame may spend. */
  budget = 4e6;
  /** Smoothed GPU time for the iteration passes of a frame and for drawing one, ms. */
  iterMs = 0;
  drawMs = 0;
  /** Display refresh interval, ms. */
  refresh = 1000 / 60;

  /** Milliseconds per unit of work. */
  private unit = 0;
  /** When work was last handed out; infinite while a rest has been taken into account. */
  private worked = Infinity;
  private readonly frames: Frame[] = [];
  /**
   * When the first command of the present frame was given. That counts, not when the last
   * one was: some renderers do the work while they are called, and are done by then.
   */
  private began = Infinity;
  private finished = 0;
  private timer = 0;
  private lastTick = 0;
  private recent: number[] = [];

  private readonly ext: TimerExtension | null;
  private readonly spare: WebGLQuery[] = [];
  private readonly queries: { query: WebGLQuery; kind: Kind; work: number }[] = [];
  private open: WebGLQuery | null = null;

  /** Normal equations of the regression: time = unit·work + draw·painted. */
  private ww = 0;
  private wp = 0;
  private pp = 0;
  private wt = 0;
  private pt = 0;

  constructor(private readonly gl: GL, useTimers = true) {
    this.ext = useTimers ? (gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExtension | null) : null;
  }

  /** GPU times are measured, not inferred. */
  get timed(): boolean {
    return this.ext !== null;
  }

  /** Call once per animation frame. */
  tick(now: number): void {
    const dt = now - this.lastTick;
    this.lastTick = now;
    if (dt > 0 && dt < 250) {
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

  /** Time the commands issued by `fn`. */
  iterate(fn: () => number): number {
    const start = performance.now();
    this.begin();
    const work = fn();
    this.end(Kind.Iterate, work);
    if (work > 0) {
      this.began = Math.min(this.began, start);
      this.worked = performance.now();
    }
    return work;
  }

  draw(fn: () => void): void {
    this.began = Math.min(this.began, performance.now());
    this.begin();
    fn();
    this.end(Kind.Draw, 1);
  }

  private begin(): void {
    if (!this.ext || this.queries.length > 24) return;
    this.open = this.spare.pop() ?? this.gl.createQuery();
    if (this.open) this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.open);
  }

  private end(kind: Kind, work: number): void {
    if (!this.ext || !this.open) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.queries.push({ query: this.open, kind, work });
    this.open = null;
  }

  /** Marks the end of the frame. */
  submit(work: number, painted: boolean): void {
    const { gl } = this;
    const done = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const began = Math.min(this.began, performance.now());
    this.began = Infinity;
    if (!done) return;
    this.frames.push({ began, work, painted, done });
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

  /** Learn from whatever the GPU has finished. */
  poll(): void {
    const { gl } = this;
    while (this.frames.length > 0) {
      const f = this.frames[0]!;
      if (gl.getSyncParameter(f.done, gl.SYNC_STATUS) !== gl.SIGNALED) break;
      gl.deleteSync(f.done);
      const now = performance.now();
      const ms = Math.max(0.1, now - Math.max(f.began, this.finished));
      this.finished = now;
      this.frames.shift();
      if (!this.ext) this.regress(ms, f.work, f.painted ? 1 : 0);
    }
    if (!this.ext || this.queries.length === 0) return;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean;
    while (this.queries.length > 0) {
      const { query, kind, work } = this.queries[0]!;
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break;
      const ms = Math.max(TICK, (gl.getQueryParameter(query, gl.QUERY_RESULT) as number) / 1e6);
      this.queries.shift();
      this.spare.push(query);
      if (disjoint) continue;
      if (kind === Kind.Draw) this.drawMs += (ms - this.drawMs) * 0.12;
      else if (work > 0) this.learn(work, ms);
    }
  }

  private learn(work: number, ms: number): void {
    this.iterMs += (ms - this.iterMs) * 0.15;
    // A pass with next to nothing to do shows what it costs to start one, not what work costs.
    if (ms < BRIEF && work < this.budget / 20) return;
    const unit = ms / work;
    // React at once when work gets dearer, relax slowly when it gets cheaper.
    this.unit = this.unit === 0 ? unit : this.unit + (unit - this.unit) * (unit > this.unit ? 0.4 : 0.15);
  }

  private regress(ms: number, work: number, painted: number): void {
    const w = work / 1e6;
    const keep = 0.93;
    this.ww = this.ww * keep + w * w;
    this.wp = this.wp * keep + w * painted;
    this.pp = this.pp * keep + painted;
    this.wt = this.wt * keep + w * ms;
    this.pt = this.pt * keep + painted * ms;
    // Where the data cannot tell the two apart, stay close to the last estimate.
    const old = this.unit * 1e6;
    const a = this.ww * 1.03 + 1e-9;
    const d = this.pp * 1.03 + 1e-9;
    const u = this.wt + this.ww * 0.03 * old;
    const v = this.pt + this.pp * 0.03 * this.drawMs;
    const det = a * d - this.wp * this.wp;
    let unit = (u * d - v * this.wp) / det;
    let draw = (v * a - u * this.wp) / det;
    if (unit < 0) (unit = 0), (draw = v / d);
    if (draw < 0) (draw = 0), (unit = u / a);
    if (this.pp > 0.5) this.drawMs = draw;
    if (work > 0) this.learn(work, Math.max(unit, 1e-3) * w);
  }

  /** The context is gone, and all fences and queries with it. */
  dispose(): void {
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.frames.length = 0;
    this.queries.length = 0;
  }

  /** Submissions the GPU has not finished yet. */
  get inFlight(): number {
    return this.frames.length;
  }

  /**
   * Set the budget of the next frame.
   * @param moving true while the picture has to stay fluid
   */
  plan(moving: boolean): void {
    const target = this.refresh * (moving ? 0.62 : 1.5);
    // Slow hardware still has to make progress: grant a share of the draw time.
    this.grant(Math.max(target - this.drawMs, this.drawMs * (moving ? 0.5 : 1.5), 2));
  }

  /** Set the next budget so that it takes about `allow` milliseconds. */
  grant(allow: number): void {
    if (performance.now() - this.worked > REST) {
      this.budget /= 4;
      this.worked = Infinity;
    }
    const wanted = this.unit > 0 ? allow / this.unit : this.budget;
    this.budget = Math.min(MOST, Math.max(LEAST, Math.min(wanted, this.budget * 1.35)));
    if (this.frames.length > 2) this.budget = Math.max(LEAST, this.budget * 0.5);
  }
}
