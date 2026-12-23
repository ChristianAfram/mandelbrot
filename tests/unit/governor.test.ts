import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Governor } from '../../src/gpu/governor';
import type { GL } from '../../src/gpu/gl';

/**
 * A graphics processor that takes a known time per unit of work, finishes frames in
 * order, and reports back the way browsers do: through fences, and optionally
 * through timer queries.
 */
class SimulatedGpu {
  /** ms per million units of work, ms per picture. */
  perMillion = 1;
  perPicture = 2;
  /** ms it takes to start a pass, however little there is to do. */
  perPass = 0;
  /** Steps in which the timers count, ms. Infinite: they always say zero. */
  tick = 1e-6;
  /** Does everything while it is called, as some software renderers do, so that nothing is left to wait for. */
  blocking = false;
  private busyUntil = 0;
  private pending = 0;
  private query: { ms: number } | null = null;

  readonly gl: GL;

  constructor(timers: boolean) {
    const ext = { TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 };
    this.gl = {
      SYNC_GPU_COMMANDS_COMPLETE: 0, SYNC_STATUS: 0, SIGNALED: 1, UNSIGNALED: 0, QUERY_RESULT_AVAILABLE: 10, QUERY_RESULT: 11,
      getExtension: () => (timers ? ext : null),
      fenceSync: () => {
        this.busyUntil = Math.max(this.busyUntil, performance.now()) + this.pending;
        this.pending = 0;
        return { at: this.busyUntil };
      },
      flush: () => {},
      deleteSync: () => {},
      getSyncParameter: (s: { at: number }) => (performance.now() >= s.at ? 1 : 0),
      createQuery: () => ({ ms: 0, at: 0 }),
      beginQuery: (_: number, q: { ms: number }) => {
        this.query = q;
        q.ms = 0;
      },
      endQuery: () => {
        const q = this.query as { ms: number; at: number };
        q.at = Math.max(this.busyUntil, performance.now()) + this.pending;
        this.query = null;
      },
      getParameter: () => false,
      getQueryParameter: (q: { ms: number; at: number }, what: number) =>
        (what === 10 ? performance.now() >= q.at : this.tick === Infinity ? 0 : Math.floor(q.ms / this.tick) * this.tick * 1e6),
    } as unknown as GL;
  }

  spend(ms: number): void {
    if (this.blocking) vi.advanceTimersByTime(ms);
    else this.pending += ms;
    if (this.query) this.query.ms += ms;
  }
}

/** Work comes in whole passes, and some frames have less to do. */
const usual = (k: number): number => (k % 5 === 0 ? 0.3 : 1);

/** Run frames at 60 Hz; the governor decides how much work each one does. */
function run(gpu: SimulatedGpu, g: Governor, frames: number, each?: (ms: number) => void, share = usual): void {
  for (let k = 0; k < frames; k++) {
    g.tick(performance.now());
    g.plan(true);
    const work = Math.floor(g.budget * share(k));
    let ms = (work / 1e6) * gpu.perMillion + gpu.perPass;
    g.iterate(() => {
      gpu.spend(ms);
      return work;
    });
    const painted = k % 4 !== 3;
    if (painted) {
      g.draw(() => gpu.spend(gpu.perPicture));
      ms += gpu.perPicture;
    }
    g.submit(work, painted);
    each?.(ms);
    vi.advanceTimersByTime(1000 / 60);
  }
}

describe.each([['timer queries', true], ['fences alone', false]] as const)('frame budget from %s', (_name, timers) => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([[0.02, 0.5], [0.5, 2], [4, 6]])('fits the work into the frame at %f ms per million steps and %f ms per picture', (perMillion, perPicture) => {
    const gpu = new SimulatedGpu(timers);
    gpu.perMillion = perMillion;
    gpu.perPicture = perPicture;
    const g = new Governor(gpu.gl);
    expect(g.timed).toBe(timers);
    run(gpu, g, 400);
    const spent: number[] = [];
    run(gpu, g, 200, (ms) => spent.push(ms));
    spent.sort((a, b) => a - b);
    // No frame takes longer than the display allows …
    expect(spent.at(-1)!).toBeLessThan(1000 / 60);
    // … and most of them make good use of it, unless there is a ceiling on the work.
    if (perMillion > 0.02) expect(spent[Math.floor(spent.length * 0.6)]!).toBeGreaterThan(1000 / 60 * 0.4);
  });

  it('backs off when work suddenly gets dearer, and recovers afterwards', () => {
    const gpu = new SimulatedGpu(timers);
    const g = new Governor(gpu.gl);
    run(gpu, g, 400);
    const before = g.budget;
    gpu.perMillion = 6;
    run(gpu, g, 60);
    const late: number[] = [];
    run(gpu, g, 60, (ms) => late.push(ms));
    expect(late.sort((a, b) => a - b)[30]!).toBeLessThan(1000 / 60);
    expect(g.budget).toBeLessThan(before / 3);
    gpu.perMillion = 1;
    run(gpu, g, 400);
    expect(g.budget).toBeGreaterThan(before * 0.6);
  });

  it('puts a fast card to work, even if its timers are coarse and passes cost something to start', () => {
    const gpu = new SimulatedGpu(timers);
    gpu.perMillion = 0.002;
    gpu.perPicture = 0.5;
    gpu.perPass = 0.05;
    gpu.tick = 0.1;
    const g = new Governor(gpu.gl);
    // The first portion is over before the timers have moved at all.
    expect((g.budget / 1e6) * gpu.perMillion).toBeLessThan(gpu.tick);
    run(gpu, g, 120);
    const spent: number[] = [];
    run(gpu, g, 200, (ms) => spent.push(ms));
    spent.sort((a, b) => a - b);
    expect(spent.at(-1)!).toBeLessThan(1000 / 60);
    if (timers) expect(spent[Math.floor(spent.length * 0.6)]!).toBeGreaterThan(1000 / 60 * 0.4);
  });

  it('is not misled by frames with next to nothing to do', () => {
    const gpu = new SimulatedGpu(timers);
    gpu.perPass = 0.05;
    const g = new Governor(gpu.gl);
    run(gpu, g, 400);
    const before = g.budget;
    run(gpu, g, 60, undefined, () => 0.0005);
    expect(g.budget).toBeGreaterThan(before / 2);
  });

  it.each([0.02, 1, 5])('sees the work of a renderer that is done before the call returns, at %f ms per million steps', (perMillion) => {
    const gpu = new SimulatedGpu(timers);
    gpu.blocking = true;
    gpu.perMillion = perMillion;
    const g = new Governor(gpu.gl);
    run(gpu, g, 400);
    const spent: number[] = [];
    run(gpu, g, 200, (ms) => spent.push(ms));
    expect(Math.max(...spent)).toBeLessThan(1000 / 60);
    // A picture for a file is made without drawing on the screen in between.
    for (let k = 0; k < 300; k++) {
      g.poll();
      g.grant(12);
      const { budget } = g;
      g.iterate(() => {
        gpu.spend((budget / 1e6) * perMillion);
        return budget;
      });
      g.submit(budget, false);
      if (k >= 100) expect((budget / 1e6) * perMillion).toBeLessThan(30);
      vi.advanceTimersByTime(4);
    }
  });

  it('starts with care after a rest, in which a card slows down', () => {
    const gpu = new SimulatedGpu(timers);
    const g = new Governor(gpu.gl);
    run(gpu, g, 400);
    const before = g.budget;
    vi.advanceTimersByTime(5000);
    g.plan(true);
    expect(g.budget).toBeLessThan(before / 2);
    // Waiting for longer does not take away any more.
    run(gpu, g, 1, undefined, () => 0);
    vi.advanceTimersByTime(5000);
    g.plan(true);
    expect(g.budget).toBeGreaterThan(before / 4);
    run(gpu, g, 30);
    expect(g.budget).toBeGreaterThan(before * 0.7);
  });

  it('keeps making progress on hardware that is too slow for a fluid picture', () => {
    const gpu = new SimulatedGpu(timers);
    gpu.perPicture = 40;
    gpu.perMillion = 20;
    const g = new Governor(gpu.gl);
    let total = 0;
    run(gpu, g, 300, () => (total += g.budget));
    expect(total / 300).toBeGreaterThanOrEqual(4e5);
  });
});

describe('timers that never report anything but zero', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('cannot bring the machine to its knees', () => {
    const gpu = new SimulatedGpu(true);
    gpu.tick = Infinity;
    const g = new Governor(gpu.gl);
    const spent: number[] = [];
    run(gpu, g, 600, (ms) => spent.push(ms));
    // Unfinished frames pile up, and that alone is reason enough to hold back.
    expect(Math.max(...spent)).toBeLessThan(150);
  });
});
