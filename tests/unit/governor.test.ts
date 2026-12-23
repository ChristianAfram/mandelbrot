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
      getQueryParameter: (q: { ms: number; at: number }, what: number) => (what === 10 ? performance.now() >= q.at : q.ms * 1e6),
    } as unknown as GL;
  }

  spend(ms: number): void {
    this.pending += ms;
    if (this.query) this.query.ms += ms;
  }
}

/** Run frames at 60 Hz; the governor decides how much work each one does. */
function run(gpu: SimulatedGpu, g: Governor, frames: number, each?: (ms: number) => void): void {
  for (let k = 0; k < frames; k++) {
    g.tick(performance.now());
    g.plan(true);
    // Work comes in whole passes, and some frames have less to do.
    const work = Math.floor(g.budget * (k % 5 === 0 ? 0.3 : 1));
    let ms = (work / 1e6) * gpu.perMillion;
    g.iterate(() => {
      gpu.spend((work / 1e6) * gpu.perMillion);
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
