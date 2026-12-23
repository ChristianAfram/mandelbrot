import { describe, expect, it } from 'vitest';
import { cpoint } from '../../src/math/bigfixed';
import { componentTest, evaluate } from '../../src/math/components';

const inCardioid = (x: number, y: number): boolean => {
  const q = (x - 0.25) ** 2 + y * y;
  return q * (q + x - 0.25) < y * y * 0.25;
};
const inDisc = (x: number, y: number): boolean => (x + 1) ** 2 + y * y < 0.0625;

describe('closed-form components', () => {
  it('separates inside from outside exactly, at every level', () => {
    let near = 0;
    let decided = 0;
    for (const level of [10, 14, 16, 20, 26, 30]) {
      const px = 2 ** -level;
      for (let k = 0; k < 500; k++) {
        // Tiles scattered along both boundaries, some of them right at the cusp.
        const a = k % 7 === 0 ? k * 1e-4 : k * 0.731;
        const onDisc = k % 3 === 0;
        const bx = onDisc ? -1 + 0.25 * Math.cos(a) : 0.5 * Math.cos(a) - 0.25 * Math.cos(2 * a);
        const by = onDisc ? 0.25 * Math.sin(a) : 0.5 * Math.sin(a) - 0.25 * Math.sin(2 * a);
        const x = Math.round((bx - px * (40 + ((k * 37) % 180))) / px) * px;
        const y = Math.round((by - px * (30 + ((k * 53) % 190))) / px) * px;
        const b = componentTest(cpoint(x, y, 80), level, 256);
        for (const [i, j] of [[0, 0], [255, 3], [128, 128], [17, 240], [200, 100]] as const) {
          const u = x + i * px;
          const v = y + j * px;
          if (!b) {
            // Nothing of the component may be lost; the other one is found by iteration.
            if (x + 128 * px < -0.75) expect(inDisc(u, v)).toBe(false);
            else expect(inCardioid(u, v)).toBe(false);
            continue;
          }
          const f = evaluate(b, i, j);
          if (Math.abs(f) < 1e-3) continue; // the shader leaves these to the iteration
          if (Math.abs(f) < 4) near++;
          decided++;
          expect(f < 0).toBe(x + 128 * px < -0.75 ? inDisc(u, v) : inCardioid(u, v));
        }
      }
    }
    expect(near).toBeGreaterThan(50);
    expect(decided).toBeGreaterThan(5000);
  });
});
