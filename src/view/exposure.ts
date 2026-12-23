/**
 * Automatic exposure for iteration counts.
 *
 * Escape counts grow without bound on the way down, so colour has to be relative
 * to what is on screen. The palette origin follows the quiet background of the
 * view and its scale follows the spread of counts, both smoothly, the way a
 * camera adapts to light. Only the mapping adapts — never the data.
 */

import type { Pyramid } from './pyramid';
import type { View } from './camera';

const MAX_SAMPLES = 6000;

export class Exposure {
  base = 3;
  spread = 6;
  /** log2 px of distance below which the closest fifth of the view lies, at most 0. */
  density = 0;
  /** Share of the view that belongs to the set. */
  solid = 0;
  private goalBase = 3;
  private goalSpread = 6;
  private goalDensity = 0;
  private readonly values = new Float64Array(MAX_SAMPLES);
  private readonly distances = new Float64Array(MAX_SAMPLES);
  private phase = 0;
  private known = false;

  /** Collect values from every `stride`th cell of the view. */
  private collect(pyramid: Pyramid, view: View, stride: number): number {
    let n = 0;
    let cells = 0;
    let solid = 0;
    this.phase = (this.phase + 1) % stride;
    pyramid.survey(view, (c) => {
      cells++;
      solid += c.solid;
      if (c.solid > 0.9 || (cells + this.phase) % stride !== 0 || n >= MAX_SAMPLES) return;
      this.distances[n] = c.meanDE;
      this.values[n++] = c.lo;
    });
    if (cells > 0) this.solid = solid / cells;
    return n;
  }

  /** Re-measure the view. */
  measure(pyramid: Pyramid, view: View): void {
    // A third of the cells tells enough, unless there are only coarse tiles yet.
    let n = this.collect(pyramid, view, 3);
    if (n < 150) n = this.collect(pyramid, view, 1);
    if (n < 6) return;
    const v = this.values.subarray(0, n).sort();
    const at = (q: number): number => v[Math.min(n - 1, Math.floor(q * n))]!;
    const low = at(0.015);
    const mid = at(0.5);
    const high = at(0.9);
    // Between the bulk of the picture and its busy part.
    const spread = Math.max(4.5, 0.75 * (mid - low) + 0.16 * (high - low));
    this.goalBase = low - spread * 0.12;
    this.goalSpread = spread;
    // In crowded views everything is close to the boundary; only the closest
    // parts may light up fully, or the picture would turn into uniform glare.
    const d = this.distances.subarray(0, n).sort();
    const unit = Math.max(0, Math.log2(view.h / 1000));
    this.goalDensity = Math.max(-7, Math.min(0, d[Math.floor(0.22 * n)]! - 0.7 - unit));
    if (!this.known) this.snap();
  }

  /** Follow the goals; returns true while still moving visibly. */
  tick(dt: number, tau: number): boolean {
    const k = 1 - Math.exp(-dt / tau);
    // Scale adapts in proportion, so it takes equally long in either direction.
    const ratio = Math.log(this.goalSpread / this.spread);
    this.spread *= Math.exp(ratio * k);
    const gap = this.goalBase - this.base;
    this.base += gap * k;
    const dense = this.goalDensity - this.density;
    this.density += dense * k;
    return Math.abs(dense) > 0.01 || Math.abs(ratio) > 0.002 || Math.abs(gap) > this.spread * 0.002;
  }

  snap(): void {
    this.base = this.goalBase;
    this.spread = this.goalSpread;
    this.density = this.goalDensity;
    this.known = true;
  }

  /** The next measurement takes effect at once. */
  reset(): void {
    this.known = false;
  }
}
