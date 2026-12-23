/**
 * The engine off its clock.
 *
 * On the screen a picture has to be there in time, and gets better while one looks at
 * it. In a file it has to be complete, however long that takes. The stage borrows the
 * engine to compute such pictures, in any size, and gives it back afterwards.
 */

import type { Engine } from '../engine';
import type { Output, Part } from '../gpu/compositor';
import { coffset } from '../math/bigfixed';
import { HOME, type Place, type View } from '../view/camera';
import { CORE } from '../view/pyramid';

/** Tiles kept free for whatever is being replaced. */
const SPARE = 24;
/** Most tiles worth reserving graphics memory for: half a gigabyte. */
const MOST = 1024;
/** Octaves over which a new level of detail blends in. */
const BLEND = 0.35;
/** Half-width of the filter, px. It has to stay the same while a film changes from one level to the next. */
const FILTER = 0.83;
/** Octaves by which work may run ahead of a film. More would need more memory. */
export const LEAD = 0.3;

/** Tiles that cover a picture at the given number of samples per pixel, wherever it lies and however it is turned. */
export const tilesFor = (w: number, h: number, density: number): number => (w * density / CORE + 2) * (h * density / CORE + 2);

/** Tiles in use at the busiest moment of a film: a level that is about to appear, and the two before it. */
export const filmTiles = (w: number, h: number, density: number): number =>
  tilesFor(w, h, density) + tilesFor(w, h, density * 2 ** (LEAD - 1)) + tilesFor(w, h, density * 2 ** (LEAD - 2));

const channel = new MessageChannel();
const waiting: (() => void)[] = [];
channel.port1.onmessage = () => waiting.shift()?.();

/** Let the browser do whatever else there is to do. */
export const breath = (): Promise<void> => new Promise((r) => {
  waiting.push(r);
  channel.port2.postMessage(0);
});

/** Wait for the GPU. In the background timers are slowed down, there the loop has to keep spinning. */
export const pause = (): Promise<void> => (document.hidden ? breath() : new Promise((r) => window.setTimeout(r, 1)));

/** A part of a view as a view of its own. `x`, `y` is its lower-left corner within the whole, px. */
export function crop(view: View, x: number, y: number, w: number, h: number): View {
  const dx = x + (w - view.w) / 2;
  const dy = y + (h - view.h) / 2;
  const c = Math.cos(view.roll);
  const s = Math.sin(view.roll);
  const e = Math.floor(-view.scale);
  const f = 2 ** (-view.scale - e);
  return { center: coffset(view.center, (dx * c + dy * s) * f, (dy * c - dx * s) * f, e), scale: view.scale, roll: view.roll, w, h };
}

/** A place as it looks on a picture of the given size. */
export const viewOf = ({ center, zoom, roll }: Place, w: number, h: number): View =>
  ({ center, scale: Math.log2(Math.min(w / HOME.width, h / HOME.height)) + zoom, roll, w, h });

export class Stage {
  /** Samples per pixel along each axis at the finest. The graphics memory may allow less than was asked for. */
  density = 1;
  private film = false;
  private readonly phase: number;
  private readonly losses: number;
  private readonly restore: () => void;

  constructor(private readonly engine: Engine) {
    engine.claimed = true;
    this.phase = engine.look.phase;
    this.losses = engine.losses;
    engine.look.echo = 0;
    // Whatever is still adapting or fading ends here.
    engine.exposure.snap();
    this.restore = engine.exposure.keep();
    engine.compositor.tick(Infinity);
  }

  /** @param film the pictures follow one another, so levels of detail have to blend */
  set(w: number, h: number, density: number, film: boolean): void {
    const { engine } = this;
    const need = (d: number): number => SPARE + (film ? filmTiles(w, h, d) : 2 * tilesFor(w, h, d));
    engine.furnish(Math.min(MOST, need(density)));
    let d = density;
    while (d > 0.5 && need(d) > engine.pyramid.capacity) d *= 0.97;
    this.density = d;
    this.film = film;
    // The finest level has between half and all of the density, the one below it follows.
    engine.pyramid.detail = { floor: (d / 4) * 1.0001, ceiling: d };
    engine.compositor.resize(w, h);
  }

  /** Give the engine back. */
  release(): void {
    const { engine } = this;
    engine.look.phase = this.phase;
    this.restore();
    engine.claimed = false;
    if (engine.lost) return;
    engine.furnish();
    // Forget the size of the stage, so that everything is set up anew.
    engine.canvas.width = 1;
    engine.resize();
    engine.stir();
  }

  /** Whether everything on the graphics card is still there. */
  get intact(): boolean {
    const { lost, losses, gl } = this.engine;
    return !lost && losses === this.losses && !gl.isContextLost();
  }

  /** A lost context draws nothing and says nothing: ask before trusting what was drawn. */
  check(): void {
    if (!this.intact) throw new Error('The graphics driver was reset.');
  }

  /** Resolves once everything is computed, with false if `stopped` says so before. */
  async complete(view: View, ahead: View | null, stopped: () => boolean): Promise<boolean> {
    const { engine, film } = this;
    const start = performance.now();
    for (;;) {
      this.check();
      if (stopped()) return false;
      // Should memory be short after all, the present picture comes first.
      if (engine.work(view, film, performance.now() - start < 5000 ? ahead : null)) return true;
      await pause();
    }
  }

  /** Adapt the colours to a complete picture, as if `dt` seconds had passed since the last one. */
  expose(view: View, dt: number): void {
    const { exposure, pyramid, look, drift } = this.engine;
    exposure.measure(pyramid, view);
    exposure.tick(dt, 0.55);
    look.phase = (look.phase + drift * dt) % 1;
  }

  /** Keep the colours of the screen for a picture of another size, unless the screen was still looking for them. */
  inherit(view: View): void {
    const { exposure, pyramid } = this.engine;
    const { base, spread, sure } = exposure;
    // How crowded the picture is depends on its size, though.
    exposure.reset();
    exposure.measure(pyramid, view);
    if (!sure) return;
    exposure.base = base;
    exposure.spread = spread;
  }

  draw(view: View, out: Output, part: Part | null = null): void {
    const { engine, density, film } = this;
    const { pyramid, compositor } = engine;
    const top = pyramid.finestLevel(view);
    const blend = film ? Math.min(1, (Math.log2(density) + view.scale - top) / BLEND) : 1;
    const tiles = pyramid.paint(0, view, false, blend * blend * (3 - 2 * blend));
    const taps = Math.max(3, Math.ceil(2 * FILTER * 2 ** (top - view.scale) - 1e-3));
    compositor.draw(tiles, engine.dress(), view.roll, { taps, width: FILTER }, out, Math.random() * 100, part);
    this.check();
  }
}
