/**
 * Automatic exposure for iteration counts.
 *
 * Escape counts grow without bound on the way down, so colour has to be relative
 * to what is on screen. The palette origin follows the quiet background of the
 * view and its scale follows the spread of counts, both smoothly, the way a
 * camera adapts to light. Only the mapping adapts — never the data.
 *
 * What counts is the smallest escape count in each patch of the picture. That
 * depends on how large the patches are, so they always have the same size in
 * relation to the view: a place then has the same colours in every window, at every
 * quality and in every file, and they do not pulse with the levels of a dive.
 */

import { CELLS } from '../gpu/shaders/resolve';
import { HOME, type View } from './camera';
import type { Pyramid } from './pyramid';

/** Edge of a patch, in plane units of the home view. */
const PATCH = 0.15;
const MAX_SAMPLES = 8192;

/** Quantiles: three of the escape counts, one of the distances. */
type Statistics = readonly [low: number, middle: number, high: number, near: number];

const alike = (a: View, b: View): boolean =>
  a.scale === b.scale && a.roll === b.roll && a.w === b.w && a.h === b.h
  && a.center.prec === b.center.prec && a.center.re === b.center.re && a.center.im === b.center.im;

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
  private known = false;
  /** The view that the goals belong to, and how many times too large its patches were. */
  private view: View | null = null;
  private excess = Infinity;

  private collect(pyramid: Pyramid, view: View, merge: number): Statistics | null {
    let n = 0;
    let patches = 0;
    let solid = 0;
    pyramid.survey(view, (p) => {
      patches++;
      solid += p.solid;
      if (p.solid > 0.9 || n >= MAX_SAMPLES) return;
      this.distances[n] = p.meanDE;
      this.values[n++] = p.lo;
    }, merge);
    if (patches > 0) this.solid = solid / patches;
    if (n < 6) return null;
    const v = this.values.subarray(0, n).sort();
    const d = this.distances.subarray(0, n).sort();
    const at = (a: Float64Array, q: number): number => a[Math.floor(q * n)]!;
    return [at(v, 0.015), at(v, 0.5), at(v, 0.9), at(d, 0.22)];
  }

  /** Re-measure the view. */
  measure(pyramid: Pyramid, view: View): void {
    const grain = pyramid.grain(view);
    if (grain === 0) return;
    // The wanted size lies between two that can be had.
    const wanted = PATCH * Math.min(view.w / HOME.width, view.h / HOME.height);
    // What finer data has shown stays valid for as long as the view does.
    const excess = Math.max(1, grain / wanted);
    if (this.known && excess > this.excess && this.view && alike(view, this.view)) return;
    const octaves = Math.min(Math.log2(CELLS), Math.max(0, Math.log2(wanted / grain)));
    const below = Math.floor(octaves);
    const t = octaves - below;
    const a = this.collect(pyramid, view, 2 ** below);
    const b = t > 0 ? this.collect(pyramid, view, 2 ** (below + 1)) ?? a : a;
    if (!a || !b) return;
    this.view = view;
    this.excess = excess;
    const [low, middle, high, near] = a.map((v, i) => v + (b[i]! - v) * t) as unknown as Statistics;
    // Between the bulk of the picture and its busy part.
    const spread = Math.max(4.5, 0.75 * (middle - low) + 0.16 * (high - low));
    this.goalBase = low - spread * 0.12;
    this.goalSpread = spread;
    // In crowded views everything is close to the boundary; only the closest
    // parts may light up fully, or the picture would turn into uniform glare.
    const unit = Math.max(0, Math.log2(view.h / 1000));
    this.goalDensity = Math.max(-7, Math.min(0, near - 0.7 - unit));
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

  /** Returns a function that brings the present state back. */
  keep(): () => void {
    const { base, spread, density, solid, goalBase, goalSpread, goalDensity, known, view, excess } = this;
    return () => Object.assign(this, { base, spread, density, solid, goalBase, goalSpread, goalDensity, known, view, excess });
  }

  /** Whether the goals rest on patches of the right size, not on a first rough picture. */
  get sure(): boolean {
    return this.known && this.excess === 1;
  }

  /** The next measurement takes effect at once. */
  reset(): void {
    this.known = false;
  }
}
