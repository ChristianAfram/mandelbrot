import { describe, expect, it, vi } from 'vitest';
import type { GL } from '../../src/gpu/gl';
import { cparse, crescale, type CPoint } from '../../src/math/bigfixed';
import { CORNER } from '../../src/view/pyramid';
import { distance, REACH, References } from '../../src/view/references';
import type { ComputeClient } from '../../src/worker/client';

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
      expect(refs.pick(at(0), level, CORNER)).toBeNull();
      arrive();
      const first = refs.pick(at(0), level, CORNER);
      expect(first).not.toBeNull();
      // A full HD screen at twice its resolution fits around one orbit.
      expect(refs.pick(at(1920 - 128, -1080 + 128), level, CORNER)).toBe(first);
      // The limit is a circle: as far to the side and as far down would be too far.
      expect(refs.pick(at(1920 - 128, -1920 + 128), level, CORNER)).toBeNull();
      expect(refs.pick(at(4000), level, CORNER)).toBeNull();
      refs.cover(at(4000), level, CORNER, false);
      expect(compute.orbit).toHaveBeenCalledTimes(2);
      // Asking again does not start it twice.
      refs.cover(at(4000), level, CORNER, false);
      expect(compute.orbit).toHaveBeenCalledTimes(2);
      arrive();
      const second = refs.pick(at(4000), level, CORNER);
      expect(second).not.toBeNull();
      expect(second).not.toBe(first);
    }
  });

  it('does not order an orbit just for the fringe of a picture that moves at great depth', () => {
    const orders = (level: number, moving: boolean, x: number): number => {
      const { refs, compute, at, arrive } = setup(level);
      refs.request(at(0), level + 64, 0, 4096);
      arrive();
      refs.cover(at(x), level, CORNER, moving);
      return compute.orbit.mock.calls.length - 1;
    };
    expect(orders(3000, true, 4000)).toBe(0);
    expect(orders(3000, false, 4000)).toBe(1);
    expect(orders(300, true, 4000)).toBe(1);
    // Here the next coarser level would have none either.
    expect(orders(3000, true, 5000)).toBe(1);
  });

  it('serves every tile of a cell with one orbit, on either side of zero', () => {
    const level = 43;
    const size = 2048;
    for (const [x, y] of [[0, 0], [-3 * size, 5 * size], [244 * size, -245 * size]] as const) {
      const { refs, compute, arrive } = setup(level);
      const spot = (i: number, j: number): CPoint => ({ re: BigInt(x + i), im: BigInt(y + j), prec: level });
      refs.cover(spot(100, 2000), level, CORNER, false);
      arrive();
      for (const i of [0, 850, size - 1]) {
        for (const j of [0, 1150, size - 1]) {
          expect(refs.pick(spot(i, j), level, CORNER)).toBe(refs.all[0]);
          expect(refs.cell(spot(i, j), level)).toBe(refs.cell(spot(0, 0), level));
          expect(distance(spot(i, j), refs.all[0]!.center, level) + CORNER).toBeLessThan(REACH);
        }
      }
      expect(refs.cell(spot(-1, 0), level)).not.toBe(refs.cell(spot(0, 0), level));
      expect(compute.orbit).toHaveBeenCalledTimes(1);
    }
  });
});
