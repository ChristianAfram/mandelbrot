import { describe, expect, it, vi } from 'vitest';
import type { GL } from '../../src/gpu/gl';
import { cparse, crescale, type CPoint } from '../../src/math/bigfixed';
import { References } from '../../src/view/references';
import type { ComputeClient } from '../../src/worker/client';

const HALF = 128;

function setup(level: number) {
  const compute = { orbit: vi.fn(), extend: vi.fn(), cancel: vi.fn() };
  const refs = new References({} as GL, compute as unknown as ComputeClient, 1e8);
  const middle = crescale(cparse('-1.2561', '0.3802', level + 64), level);
  /** The point `x`, `y` texels away. */
  const at = (x: number, y = 0): CPoint => ({ re: middle.re + BigInt(x), im: middle.im + BigInt(y), prec: level });
  /** Pretend that everything requested has arrived. */
  const arrive = (): void => {
    for (const r of refs.all) {
      if (r.length > 0) continue;
      r.length = 5000;
      r.end = 'escaped';
    }
  };
  return { refs, compute, at, arrive };
}

describe('the choice of a reference orbit', () => {
  it('has a nearby one computed rather than use a distant one', () => {
    for (const level of [43, 3000]) {
      const { refs, compute, at, arrive } = setup(level);
      refs.request(at(0), level + 64, 0, 4096);
      expect(refs.pick(at(0), level, HALF)).toBeNull();
      arrive();
      const first = refs.pick(at(0), level, HALF);
      expect(first).not.toBeNull();
      // A full HD screen at twice its resolution fits around one orbit.
      expect(refs.pick(at(1920 - HALF, -1080 + HALF), level, HALF)).toBe(first);
      expect(refs.pick(at(4000), level, HALF)).toBeNull();
      refs.cover(at(4000), level, HALF, false);
      expect(compute.orbit).toHaveBeenCalledTimes(2);
      // Asking again does not start it twice.
      refs.cover(at(4000), level, HALF, false);
      expect(compute.orbit).toHaveBeenCalledTimes(2);
      arrive();
      const second = refs.pick(at(4000), level, HALF);
      expect(second).not.toBeNull();
      expect(second).not.toBe(first);
    }
  });

  it('makes do with a distant one only on the move and at great depth', () => {
    const use = (level: number, moving: boolean, x: number) => {
      const { refs, compute, at, arrive } = setup(level);
      refs.request(at(0), level + 64, 0, 4096);
      arrive();
      refs.cover(at(x), level, HALF, moving);
      return { found: refs.pick(at(x), level, HALF, moving) !== null, orbits: compute.orbit.mock.calls.length };
    };
    expect(use(3000, true, 4000)).toEqual({ found: true, orbits: 1 });
    expect(use(3000, false, 4000)).toEqual({ found: false, orbits: 2 });
    expect(use(300, true, 4000)).toEqual({ found: false, orbits: 2 });
    // Too far is too far.
    expect(use(3000, true, 5000)).toEqual({ found: false, orbits: 2 });
  });

  it('serves every tile of a cell with one orbit, on either side of zero', () => {
    const level = 43;
    for (const [x, y] of [[0, 0], [-3 * 4096, 5 * 4096], [244 * 4096, -245 * 4096]] as const) {
      const { refs, compute, arrive } = setup(level);
      const spot = (i: number, j: number): CPoint => ({ re: BigInt(x + i), im: BigInt(y + j), prec: level });
      refs.cover(spot(100, 4000), level, HALF, false);
      arrive();
      for (const i of [0, 1700, 4095]) {
        for (const j of [0, 2300, 4095]) {
          expect(refs.pick(spot(i, j), level, HALF)).toBe(refs.all[0]);
          expect(refs.cell(spot(i, j), level)).toBe(refs.cell(spot(0, 0), level));
        }
      }
      expect(refs.cell(spot(-1, 0), level)).not.toBe(refs.cell(spot(0, 0), level));
      expect(compute.orbit).toHaveBeenCalledTimes(1);
    }
  });
});
