import { describe, expect, it } from 'vitest';
import type { TileIterator } from '../../src/gpu/iterator';
import { cparse, type CPoint } from '../../src/math/bigfixed';
import type { View } from '../../src/view/camera';
import { Grid, keyOf, Pyramid, type Tile } from '../../src/view/pyramid';
import type { References } from '../../src/view/references';

/** A pyramid in which only the level needed for the view is there, as after a jump. */
function arrived(view: View): Pyramid {
  const pyramid = new Pyramid({} as TileIterator, {} as References, 8, 8);
  const level = pyramid.targetLevel(view);
  const grid = Grid.at(level, view.center);
  for (let j = -5; j <= 5; j++) {
    for (let i = -5; i <= 5; i++) {
      const tile: Tile = { grid, i, j, slot: 0, born: 0, final: true, used: 0, wanted: 0, priority: 0, summary: null, job: null };
      grid.tiles.set(keyOf(i, j), tile);
    }
  }
  pyramid.grids.set(level, grid);
  return pyramid;
}

const view = (center: CPoint, scale: number, roll = 0): View => ({ center, scale, roll, w: 800, h: 600 });

describe('the tiles of a view', () => {
  // Such points lie on the edge between two tiles, at some levels or at all of them.
  const points: [string, string][] = [
    ['-2', '0'], ['0.25', '0'], ['-0.75', '0'], ['0', '1'], ['-1.75487766624669276', '0'], ['0', '0'],
    ['-1.99999999999999999999999999999', '0'], ['-0.75', '0.00000000000000000000000000001'], ['-0.743643887', '0.131825904'],
  ];

  it.each(points)('are found around %s %s i at any depth', (re, im) => {
    for (const scale of [12, 40, 62, 75, 100, 400, 3000]) {
      for (const roll of [0, 0.7]) {
        const v = view(cparse(re, im, scale + 64), scale, roll);
        const pyramid = arrived(v);
        const tiles = pyramid.paint(1e6, v, false);
        expect(pyramid.hole, `nothing to show at 2^${scale}`).toBe(0);
        expect(pyramid.lag).toBe(0);
        if (roll !== 0) continue;
        // Together they fill the view.
        const across = (a: number, size: number, whole: number): number => Math.max(0, Math.min(a + size, whole / 2) - Math.max(a, -whole / 2));
        const area = tiles.reduce((sum, t) => sum + across(t.x, t.size, v.w) * across(t.y, t.size, v.h), 0);
        expect(area).toBeCloseTo(v.w * v.h, 3);
      }
    }
  });
});
