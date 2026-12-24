/**
 * The tile pyramid: which pieces of the plane exist, which are missing, and in
 * what order to compute and paint them.
 *
 * Level ℓ samples the plane every 2^-ℓ units. Tiles hold raw mathematical
 * samples, so zooming, panning, rolling and recolouring reuse them; the engine
 * only ever computes what has never been seen at that resolution. Tile indices
 * are BigInt in principle, but every level keeps an anchor near the camera and
 * addresses its tiles relative to it with ordinary integers.
 */

import { bigToFloatExp, crescale, type CPoint } from '../math/bigfixed';
import { componentTest } from '../math/components';
import { feMul, feNormalize, feToNumber } from '../math/floatexp';
import { Strategy, type Job, type TileIterator, type TileSummary } from '../gpu/iterator';
import { CELLS } from '../gpu/shaders/resolve';
import type { DrawTile } from '../gpu/compositor';
import type { GpuReference } from '../gpu/reference';
import type { View } from './camera';
import type { References } from './references';

export const TILE = 256;
/** From the middle of a tile to its corners, texels. */
export const CORNER = TILE / Math.SQRT2;
export const GUTTER = 2;
/** Texels of a tile that are its own; the rest overlaps the neighbours for filtering. */
export const CORE = TILE - 2 * GUTTER;

/** Deepest level at which plain float32 iteration is still accurate. */
export const DIRECT_MAX = 13;
/** Deepest level that fits the float32 exponent range with room for products. */
export const PERTURBED_MAX = 58;
const MIN_LEVEL = 2;

const HALF = 2 ** 25;
const SPAN = 2 ** 26;
/** How far from the anchor of a grid its tiles may lie. */
const EXTENT = 2 ** 24;
/**
 * Tiles larger than this, in pixels, contain the whole view many times over, and their
 * position is rounded more coarsely than the size of the view. Where a view lies on the
 * edge between two of them, as every view of the real axis does, it would be found in
 * neither. So their edges are drawn a little wider, by a share of their size.
 */
const VAST = 2 ** 28;
const margin = (size: number): number => (size > VAST ? 2 ** -26 : 0);
export const keyOf = (i: number, j: number): number => (i + HALF) * SPAN + (j + HALF);

export interface Tile {
  readonly grid: Grid;
  readonly i: number;
  readonly j: number;
  /** Position in the sample atlas. */
  slot: number;
  /** When the first samples arrived; −1 before that. */
  born: number;
  /** All iterations are done and the summary is valid. */
  final: boolean;
  used: number;
  /** Serial of the plan that last asked for this tile, and with what priority. */
  wanted: number;
  priority: number;
  summary: TileSummary | null;
  job: Job | null;
}

export class Grid {
  readonly tiles = new Map<number, Tile>();
  /** Cached position of the last centre asked for. */
  private center: CPoint | null = null;
  private cx = 0;
  private cy = 0;

  constructor(readonly level: number, readonly ai: bigint, readonly aj: bigint) {}

  static at(level: number, center: CPoint): Grid {
    const p = center.prec < level ? crescale(center, level) : center;
    const s = BigInt(p.prec - level);
    return new Grid(level, (p.re >> s) / BigInt(CORE), (p.im >> s) / BigInt(CORE));
  }

  /** The point is close enough to the anchor to be addressed. */
  reaches(p: CPoint): boolean {
    const [x, y] = this.coords(p);
    return Math.abs(x) < EXTENT && Math.abs(y) < EXTENT;
  }

  /** Tile coordinates of a plane point relative to the anchor. */
  coords(p: CPoint): [number, number] {
    if (p !== this.center) {
      this.center = p;
      this.cx = this.axis(p.re, p.prec, this.ai);
      this.cy = this.axis(p.im, p.prec, this.aj);
    }
    return [this.cx, this.cy];
  }

  private axis(v: bigint, prec: number, anchor: bigint): number {
    const up = Math.max(0, this.level - prec);
    const d = (v << BigInt(up)) - ((anchor * BigInt(CORE)) << BigInt(prec + up - this.level));
    return feToNumber(feMul(bigToFloatExp(d, prec + up), feNormalize(1, this.level))) / CORE;
  }
}

/** A view expressed in the tile coordinates of one level. */
interface Slice {
  grid: Grid;
  cx: number;
  cy: number;
  /** Tile edge in screen pixels. */
  size: number;
}

export interface Detail {
  /** Fewest texels per pixel that count as sharp. */
  floor: number;
  /** Most texels per pixel worth computing once the camera rests. */
  ceiling: number;
}

/** What is known about a small square of the picture. */
export interface Patch {
  /** Smallest and largest escape count. */
  lo: number;
  hi: number;
  /** Share that does not escape. */
  solid: number;
  /** Mean of log2 of the distance to the boundary in px, where there is one. */
  meanDE: number;
  /** Screen position of the centre (px from the view centre, y up, before roll). */
  x: number;
  y: number;
  /** Edge on screen, px. */
  size: number;
}

const FADE = 260;
const COARSE = 3;
const CENTRE = { x: 0, y: 0 };

export class Pyramid {
  readonly grids = new Map<number, Grid>();
  /** Grids of a place the camera is about to jump to, where it is out of reach of the current ones. */
  private readonly outposts = new Map<number, Grid>();
  readonly paintList: DrawTile[] = [];
  detail: Detail = { floor: 0.71, ceiling: 2.9 };
  /** Mean number of levels by which the view lags behind the target sharpness. */
  lag = 8;
  /** Share of the view for which there is nothing at all to show. */
  hole = 1;
  /** Something is still fading in. */
  fading = false;
  /** Samples changed since the last paint. */
  dirty = true;
  /** A tile could not start for lack of a reference orbit near this point. */
  starved: { center: CPoint; level: number } | null = null;
  /** The cells without an orbit that this round has come across. */
  private readonly bare = new Set<string>();
  /** Everything wanted for the resting view is finished. */
  settled = false;
  /** Share of the tiles wanted right now that are finished. */
  progress = 0;
  /** Tiles finished since the start, for statistics. */
  finished = 0;
  /** Share of the tiles of the last demanded picture that are finished. */
  share = 0;

  private readonly owners: (Tile | null)[];
  private readonly free: number[] = [];
  private serial = 0;
  private wanted: Tile[] = [];
  private buckets: DrawTile[][] = [];
  /** Largest escape count seen per level, a hint for new tiles. */
  private readonly peaks = new Map<number, number>();

  constructor(
    private readonly iterator: TileIterator,
    private readonly refs: References,
    private readonly cols: number,
    rows: number,
  ) {
    this.owners = Array.from({ length: cols * rows }, () => null);
    for (let i = this.owners.length - 1; i >= 0; i--) this.free.push(i);
  }

  get capacity(): number {
    return this.owners.length;
  }

  get resident(): number {
    return this.owners.length - this.free.length;
  }

  targetLevel(view: View): number {
    return Math.max(MIN_LEVEL, Math.ceil(view.scale + Math.log2(this.detail.floor) - 1e-9));
  }

  /** Finest level that still adds visible quality. */
  finestLevel(view: View): number {
    return Math.max(this.targetLevel(view), Math.floor(view.scale + Math.log2(this.detail.ceiling) + 1e-9));
  }

  // -------------------------------------------------------------------------
  // Geometry
  // -------------------------------------------------------------------------

  private grid(level: number, center: CPoint, ahead = false): Grid {
    const here = this.grids.get(level);
    if (here?.reaches(center)) return here;
    const there = this.outposts.get(level);
    if (ahead && there?.reaches(center)) return there;
    const g = Grid.at(level, center);
    const old = ahead ? there : here;
    if (old) this.empty(old);
    (ahead ? this.outposts : this.grids).set(level, g);
    return g;
  }

  /** The camera has jumped to the place that was prepared for it. */
  arrive(): void {
    for (const [level, g] of this.outposts) {
      const here = this.grids.get(level);
      if (here) this.empty(here);
      this.grids.set(level, g);
    }
    this.outposts.clear();
  }

  private empty(g: Grid): void {
    for (const t of [...g.tiles.values()]) this.discard(t);
  }

  private slice(view: View, level: number, ahead = false): Slice {
    const grid = this.grid(level, view.center, ahead);
    const [cx, cy] = grid.coords(view.center);
    return { grid, cx, cy, size: CORE * 2 ** (view.scale - level) };
  }

  private static visible(s: Slice, v: View, i: number, j: number): boolean {
    const half = s.size / 2;
    const x = (i - s.cx) * s.size + half;
    const y = (j - s.cy) * s.size + half;
    const c = Math.cos(v.roll);
    const q = Math.sin(v.roll);
    const r = half * (Math.abs(c) + Math.abs(q)) + s.size * margin(s.size);
    return Math.abs(x * c - y * q) < v.w / 2 + r && Math.abs(x * q + y * c) < v.h / 2 + r;
  }

  /** Calls fn for every tile index that intersects the view. */
  private cover(s: Slice, v: View, fn: (i: number, j: number) => void): void {
    const c = Math.abs(Math.cos(v.roll));
    const q = Math.abs(Math.sin(v.roll));
    const ex = (v.w * c + v.h * q) / 2 / s.size + margin(s.size);
    const ey = (v.w * q + v.h * c) / 2 / s.size + margin(s.size);
    const i1 = Math.floor(s.cx + ex);
    const j1 = Math.floor(s.cy + ey);
    for (let j = Math.floor(s.cy - ey); j <= j1; j++) {
      for (let i = Math.floor(s.cx - ex); i <= i1; i++) {
        if (q < 1e-6 || Pyramid.visible(s, v, i, j)) fn(i, j);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Planning
  // -------------------------------------------------------------------------

  /**
   * Decide what to compute next.
   * @param now    what is on screen
   * @param soon   the view a fraction of a second ahead
   * @param later  the view roughly a second ahead
   * @param focus  point of attention, px from the view centre
   * @param ahead  views of a place the camera is going to jump to
   */
  plan(
    time: number, now: View, soon: View, later: View, moving: boolean, focus: { x: number; y: number }, ahead: readonly View[] = [],
  ): void {
    this.begin();
    const l1 = this.targetLevel(soon);
    this.want(soon, l1 - COARSE, 0, focus);
    this.want(soon, l1, 1, focus);
    if (moving) {
      const l2 = this.targetLevel(later);
      this.want(later, l2 - COARSE, 2, focus);
      if (l2 !== l1) this.want(later, l2, 3, focus);
    } else {
      const fine = this.finestLevel(now);
      if (fine !== l1) this.want(now, fine, 4, focus);
    }
    for (const v of ahead) {
      const l = this.targetLevel(v);
      this.want(v, l - COARSE, 1.4, CENTRE, true);
      this.want(v, l, 1.6, CENTRE, true);
    }
    this.dispatch(time, soon, l1);
    if (ahead.length === 0) {
      for (const g of this.outposts.values()) this.empty(g);
      this.outposts.clear();
    }
  }

  /**
   * Decide what to compute next for a picture that nobody sees before it is complete.
   * @param both   also complete the level below the finest one, for a smooth transition between them
   * @param ahead  a view that will be needed soon
   * @returns true if nothing is missing
   */
  demand(time: number, view: View, both: boolean, ahead: View | null): boolean {
    this.begin();
    const top = this.finestLevel(view);
    if (both) this.want(view, top - 1, 0, CENTRE);
    this.want(view, top, 1, CENTRE);
    const missing = this.wanted.reduce((n, t) => n + (t.final ? 0 : 1), 0);
    this.share = 1 - missing / Math.max(1, this.wanted.length);
    if (ahead) {
      const next = this.finestLevel(ahead);
      if (both) this.want(ahead, next - 1, 2, CENTRE);
      this.want(ahead, next, 3, CENTRE);
    }
    this.dispatch(time, view, top);
    return missing === 0;
  }

  private begin(): void {
    this.serial++;
    this.starved = null;
    this.bare.clear();
    this.wanted = [];
  }

  /** Hand the wanted tiles to the iterator, the most urgent ones first. */
  private dispatch(time: number, view: View, level: number): void {
    const open = this.wanted.filter((t) => !t.final).sort((a, b) => a.priority - b.priority);
    this.settled = open.length === 0;
    this.progress = 1 - open.length / Math.max(1, this.wanted.length);

    // Drop work nobody waits for any more, unless it is nearly done and visible.
    for (const unit of this.iterator.units) {
      const tile = this.tileOf(unit.job);
      if (!tile || tile.wanted === this.serial) continue;
      const g = tile.grid;
      const useful = unit.active < TILE * TILE * 0.25 && g.level <= level + 1
        && this.grids.get(g.level) === g && Pyramid.visible(this.slice(view, g.level), view, tile.i, tile.j);
      if (useful) tile.job!.priority = 5000;
      else this.abort(tile);
    }

    let spare = this.iterator.freeSlots;
    for (const tile of open) {
      if (tile.job) {
        tile.job.priority = tile.priority;
        continue;
      }
      if (spare === 0 && !this.preempt(tile.priority)) break;
      if (this.start(tile, time)) spare = Math.max(0, spare - 1);
    }
    // Entries that never got to start hold no resources.
    for (const t of open) if (!t.job && t.born < 0) t.grid.tiles.delete(keyOf(t.i, t.j));
    for (const [l, g] of this.grids) if (g.tiles.size === 0 && Math.abs(l - level) > 8) this.grids.delete(l);
  }

  /**
   * Share of a view that could be shown at once, at the given number of levels below
   * full sharpness. A tile counts once it has a summary: from then on all but a few
   * of its points are decided, and it can be exposed correctly.
   */
  readiness(view: View, coarser = 0): number {
    const level = Math.max(MIN_LEVEL, this.targetLevel(view) - coarser);
    const s = this.slice(view, level, true);
    let ready = 0;
    let total = 0;
    this.cover(s, view, (i, j) => {
      total++;
      if (s.grid.tiles.get(keyOf(i, j))?.summary) ready++;
    });
    return ready / total;
  }

  /** Mean number of levels by which a view would lag behind if it were shown now. */
  shortfall(view: View): number {
    let missing = 1;
    let sum = 0;
    for (let k = 0; k < 6 && missing > 0; k++) {
      missing = Math.min(missing, 1 - this.readiness(view, k));
      sum += missing;
    }
    return sum;
  }

  private want(view: View, level: number, group: number, focus: { x: number; y: number }, ahead = false): void {
    if (level < MIN_LEVEL) level = MIN_LEVEL;
    const s = this.slice(view, level, ahead);
    const c = Math.cos(view.roll);
    const q = Math.sin(view.roll);
    const fx = focus.x * c + focus.y * q;
    const fy = focus.y * c - focus.x * q;
    const norm = 2000 / (view.w + view.h);
    this.cover(s, view, (i, j) => {
      const k = keyOf(i, j);
      let t = s.grid.tiles.get(k);
      if (!t) {
        t = { grid: s.grid, i, j, slot: -1, born: -1, final: false, used: 0, wanted: 0, priority: 0, summary: null, job: null };
        s.grid.tiles.set(k, t);
      }
      const d = Math.hypot((i + 0.5 - s.cx) * s.size - fx, (j + 0.5 - s.cy) * s.size - fy);
      // A tile that is visible but was abandoned with a few points open can wait.
      const p = group * 1e4 + d * norm + (t.born >= 0 && !t.job ? 6000 : 0);
      if (t.wanted !== this.serial) {
        t.wanted = this.serial;
        t.priority = p;
        t.used = this.serial;
        this.wanted.push(t);
      } else if (p < t.priority) t.priority = p;
    });
  }

  private readonly jobs = new Map<Job, Tile>();

  private tileOf(job: Job | null): Tile | null {
    return job ? this.jobs.get(job) ?? null : null;
  }

  /** Free a slot held by clearly less urgent work. */
  private preempt(priority: number): boolean {
    let worst: Tile | null = null;
    for (const u of this.iterator.units) {
      const t = u.packed ? null : this.tileOf(u.job);
      if (t && (!worst || t.job!.priority > worst.job!.priority)) worst = t;
    }
    if (!worst || worst.job!.priority < priority + 5000) return false;
    this.abort(worst);
    return true;
  }

  private abort(tile: Tile): void {
    if (!tile.job) return;
    this.iterator.cancel(tile.job);
    this.jobs.delete(tile.job);
    tile.job = null;
    if (tile.born < 0) this.discard(tile);
  }

  private discard(tile: Tile): void {
    if (tile.job) {
      this.iterator.cancel(tile.job);
      this.jobs.delete(tile.job);
      tile.job = null;
    }
    if (tile.slot >= 0) {
      this.owners[tile.slot] = null;
      this.free.push(tile.slot);
      tile.slot = -1;
    }
    tile.born = -1;
    tile.final = false;
    tile.grid.tiles.delete(keyOf(tile.i, tile.j));
  }

  private allocate(): number {
    const slot = this.free.pop();
    if (slot !== undefined) return slot;
    let oldest: Tile | null = null;
    for (const t of this.owners) {
      if (t && !t.job && t.used < this.serial - 1 && (!oldest || t.used < oldest.used)) oldest = t;
    }
    if (!oldest) return -1;
    this.discard(oldest);
    return this.free.pop()!;
  }

  /** Centre of a tile. */
  private middle(tile: Tile): CPoint {
    const { level, ai, aj } = tile.grid;
    const k = BigInt(CORE);
    return {
      re: (ai + BigInt(tile.i)) * k + k / 2n,
      im: (aj + BigInt(tile.j)) * k + k / 2n,
      prec: level,
    };
  }

  private start(tile: Tile, time: number): boolean {
    const { level, ai, aj } = tile.grid;
    let strategy = Strategy.Direct;
    let reference: GpuReference | null = null;
    // Centre of texel (0,0) is the exact dyadic number (504·index − 3)·2^-(ℓ+1).
    const ox = (ai + BigInt(tile.i)) * BigInt(2 * CORE) - BigInt(2 * GUTTER - 1);
    const oy = (aj + BigInt(tile.j)) * BigInt(2 * CORE) - BigInt(2 * GUTTER - 1);
    let x: number;
    let y: number;
    let e: number;
    if (level <= DIRECT_MAX) {
      e = 3;
      x = Number(ox) * 2 ** (-level - 1 - e);
      y = Number(oy) * 2 ** (-level - 1 - e);
    } else {
      strategy = level <= PERTURBED_MAX ? Strategy.Perturbed : Strategy.Extended;
      if (!this.iterator.ready(strategy)) return false;
      const middle = this.middle(tile);
      // What one tile is waiting for will serve its neighbours too.
      const cell = this.refs.cell(middle, level);
      if (this.bare.has(cell)) return false;
      reference = this.refs.pick(middle, level, CORNER);
      if (!reference) {
        this.bare.add(cell);
        this.starved ??= { center: middle, level };
        return false;
      }
      reference.lastUsed = time;
      const { prec, center } = reference;
      const up = BigInt(prec - level - 1);
      const dx = bigToFloatExp((ox << up) - center.re, prec);
      const dy = bigToFloatExp((oy << up) - center.im, prec);
      e = Math.max(dx.m === 0 ? -Infinity : dx.e, dy.m === 0 ? -Infinity : dy.e, 8 - level) + 1;
      x = dx.m * 2 ** (dx.e - e);
      y = dy.m * 2 ** (dy.e - e);
    }
    if (!this.iterator.ready(strategy)) return false;
    if (tile.slot < 0) {
      const slot = this.allocate();
      if (slot < 0) return false;
      tile.slot = slot;
      this.owners[slot] = tile;
    }
    const { limit, sure } = this.expect(tile, reference);
    const job: Job = {
      priority: tile.priority,
      spec: {
        strategy, reference, x, y, e, pxLog2: -level,
        limit, patience: sure ? 4 : 256, maxLimit: Math.min(1 << 26, Math.max(1 << 16, limit * 256)),
        destX: (tile.slot % this.cols) * TILE,
        destY: Math.floor(tile.slot / this.cols) * TILE,
        component: reference ? componentTest({ re: ox, im: oy, prec: level + 1 }, level, TILE) : null,
      },
      onSamples: (final) => {
        if (tile.born < 0) tile.born = performance.now();
        this.dirty = true;
        if (final) {
          tile.final = true;
          tile.job = null;
          this.jobs.delete(job);
          this.finished++;
        }
      },
      onSummary: (summary) => {
        tile.summary = summary;
        this.peaks.set(level, Math.max(summary.bulkN, (this.peaks.get(level) ?? 0) * 0.98));
      },
    };
    if (!this.iterator.start(job)) return false;
    tile.job = job;
    this.jobs.set(job, tile);
    return true;
  }

  /** First guess of the iteration limit; the iterator raises it where needed. */
  private expect(tile: Tile, reference: GpuReference | null): { limit: number; sure: boolean } {
    let known = 0;
    let t: Tile | null = tile;
    for (let k = 0; k < 6 && t; k++) {
      t = this.parent(t);
      if (t?.summary?.bulkN) {
        known = t.summary.bulkN * 1.4 + 100 * (k + 1);
        break;
      }
    }
    const sure = known > 0;
    if (!sure) {
      const { level } = tile.grid;
      for (let k = 0; k < 6 && known === 0; k++) known = (this.peaks.get(level - k) ?? this.peaks.get(level + k) ?? 0) * 1.4;
      if (reference?.period) known = Math.max(known, reference.period * 2.5 + 500);
      if (reference?.end === 'escaped') known = Math.max(known, reference.length * 1.3);
      known = Math.max(known, 200 + 40 * level);
    }
    return { limit: Math.ceil(Math.max(256, known) / 64) * 64, sure };
  }

  parent(tile: Tile): Tile | null {
    const up = this.grids.get(tile.grid.level - 1);
    if (!up) return null;
    const [ox, oy] = this.offsets(tile.grid, up);
    return up.tiles.get(keyOf(Math.floor((tile.i + ox) / 2), Math.floor((tile.j + oy) / 2))) ?? null;
  }

  /** Index offset between a level and the next coarser one: parent = ⌊(i + offset)/2⌋. */
  private offsets(fine: Grid, coarse: Grid): [number, number] {
    const c = this.links.get(fine);
    if (c && c.to === coarse) return c.off;
    const off: [number, number] = [Number(fine.ai - 2n * coarse.ai), Number(fine.aj - 2n * coarse.aj)];
    this.links.set(fine, { to: coarse, off });
    return off;
  }

  private readonly links = new WeakMap<Grid, { to: Grid; off: [number, number] }>();

  // -------------------------------------------------------------------------
  // Painting
  // -------------------------------------------------------------------------

  /**
   * Build the back-to-front list of tiles for a view.
   * @param blend  weight of the finest level, for complete pictures; without it, tiles fade in as they arrive
   */
  paint(time: number, view: View, moving: boolean, blend?: number): DrawTile[] {
    const top = this.finestLevel(view) - (blend === 0 ? 1 : 0);
    const target = Math.min(this.targetLevel(view), top);
    // Start from the coarsest level that covers the view with a handful of tiles
    // and go further up only while there are gaps.
    let base = Math.max(MIN_LEVEL, target - 5);
    while (base > MIN_LEVEL && target - base < 60 && !this.covered(view, base)) base--;

    this.fading = false;
    this.dirty = false;
    const n = top - base + 1;
    while (this.buckets.length < n) this.buckets.push([]);
    for (const b of this.buckets) b.length = 0;
    const slices: Slice[] = [];
    for (let l = base; l <= top; l++) slices.push(this.slice(view, l));

    let cells = 0;
    let lag = 0;
    let hole = 0;
    let gaps = false;
    const fade = moving ? FADE * 0.6 : FADE;

    const visit = (d: number, i: number, j: number, best: number): boolean => {
      const s = slices[d]!;
      if (!Pyramid.visible(s, view, i, j)) return true;
      const level = base + d;
      const tile = s.grid.tiles.get(keyOf(i, j));
      let alpha = 0;
      if (tile && tile.born >= 0) {
        alpha = blend === undefined ? Math.min(1, (time - tile.born) / fade) : level === top && blend > 0 ? blend : 1;
        if (alpha <= 0) alpha = 0.001;
        tile.used = this.serial;
        if (alpha > 0.5) best = level;
        if (alpha < 1) this.fading = true;
      }
      if (level === target) {
        cells++;
        if (best < 0) hole++;
        lag += best < 0 ? 8 : Math.min(8, target - best);
        if (alpha < 1) gaps = true;
      }
      let covered = false;
      if (level < top) {
        const next = slices[d + 1]!;
        const [ox, oy] = this.offsets(next.grid, s.grid);
        const ci = 2 * i - ox;
        const cj = 2 * j - oy;
        covered = true;
        for (let k = 0; k < 4; k++) covered = visit(d + 1, ci + (k & 1), cj + (k >> 1), best) && covered;
      }
      if (alpha > 0 && !covered) this.buckets[d]!.push(this.quad(s, tile!, alpha, view));
      return covered || alpha >= 1;
    };
    this.cover(slices[0]!, view, (i, j) => visit(0, i, j, -1));
    this.lag = cells > 0 ? lag / cells : 8;
    this.hole = cells > 0 ? hole / cells : 1;

    const out = this.paintList;
    out.length = 0;
    for (let d = 0; d < target - base; d++) out.push(...this.buckets[d]!);
    if (gaps && blend === undefined) {
      // Zooming out: finer tiles fill in until the coarser ones are there.
      for (let l = top + 4; l > top; l--) {
        const g = this.grids.get(l);
        if (!g || g.tiles.size === 0) continue;
        const s = this.slice(view, l);
        for (const t of s.grid.tiles.values()) {
          if (t.born >= 0 && Pyramid.visible(s, view, t.i, t.j)) out.push(this.quad(s, t, 1, view));
        }
      }
    }
    for (let d = target - base; d < n; d++) out.push(...this.buckets[d]!);
    return out;
  }

  /** Every visible tile of a level is ready. */
  private covered(view: View, level: number): boolean {
    const g = this.grids.get(level);
    if (!g || g.tiles.size === 0) return false;
    let all = true;
    const s = this.slice(view, level);
    this.cover(s, view, (i, j) => {
      const t = s.grid.tiles.get(keyOf(i, j));
      if (!t || t.born < 0) all = false;
    });
    return all;
  }

  private quad(s: Slice, tile: Tile, alpha: number, view: View): DrawTile {
    return {
      x: (tile.i - s.cx) * s.size,
      y: (tile.j - s.cy) * s.size,
      size: s.size,
      alpha,
      atlasX: (tile.slot % this.cols) * TILE + GUTTER,
      atlasY: Math.floor(tile.slot / this.cols) * TILE + GUTTER,
      density: 2 ** (s.grid.level - view.scale),
    };
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------

  /** Random texels of the finished picture: exact position in the plane, and place in the atlas. */
  sample(view: View, count: number): { point: CPoint; level: number; x: number; y: number }[] {
    const out: { point: CPoint; level: number; x: number; y: number }[] = [];
    const cos = Math.cos(view.roll);
    const sin = Math.sin(view.roll);
    for (const level of new Set([this.finestLevel(view), this.targetLevel(view)])) {
      const s = this.slice(view, level);
      const tiles: Tile[] = [];
      this.cover(s, view, (i, j) => {
        const t = s.grid.tiles.get(keyOf(i, j));
        if (t?.final) tiles.push(t);
      });
      for (let tries = 0; tiles.length > 0 && tries < count * 20 && out.length < count; tries++) {
        const t = tiles[Math.floor(Math.random() * tiles.length)]!;
        const a = Math.floor(Math.random() * CORE) + GUTTER;
        const b = Math.floor(Math.random() * CORE) + GUTTER;
        const x = (t.i - s.cx + (a - GUTTER + 0.5) / CORE) * s.size;
        const y = (t.j - s.cy + (b - GUTTER + 0.5) / CORE) * s.size;
        if (Math.abs(x * cos - y * sin) > view.w / 2 || Math.abs(x * sin + y * cos) > view.h / 2) continue;
        const exact = (anchor: bigint, index: number, texel: number): bigint =>
          (anchor + BigInt(index)) * BigInt(2 * CORE) + BigInt(2 * (texel - GUTTER) + 1);
        out.push({
          point: { re: exact(s.grid.ai, t.i, a), im: exact(s.grid.aj, t.j, b), prec: level + 1 }, level,
          x: (t.slot % this.cols) * TILE + a, y: Math.floor(t.slot / this.cols) * TILE + b,
        });
      }
      if (out.length >= count) break;
    }
    return out;
  }

  /** The summaries that describe the visible picture best: of the target level, or a coarser one while that is incomplete. */
  private overview(view: View): Slice | null {
    const target = this.targetLevel(view);
    for (let level = target; level > Math.max(MIN_LEVEL - 1, target - 5); level--) {
      const g = this.grids.get(level);
      if (!g || g.tiles.size === 0) continue;
      const s = this.slice(view, level);
      let missing = 0;
      let total = 0;
      this.cover(s, view, (i, j) => {
        total++;
        if (!s.grid.tiles.get(keyOf(i, j))?.summary) missing++;
      });
      if (missing <= total * 0.25 || level === MIN_LEVEL) return s;
    }
    return null;
  }

  /** Edge of the summary cells that `survey` visits, px; 0 while there are none. */
  grain(view: View): number {
    const s = this.overview(view);
    return s ? s.size / CELLS : 0;
  }

  /**
   * Visit the patches that make up the visible picture, once per place.
   * @param merge  summary cells per patch along each axis: a power of two, at most CELLS
   */
  survey(view: View, fn: (p: Patch) => void, merge = 1): void {
    const s = this.overview(view);
    if (!s) return;
    const depth = s.grid.level - view.scale;
    const cos = Math.cos(view.roll);
    const sin = Math.sin(view.roll);
    const n = CELLS / merge;
    const size = s.size / n;
    this.cover(s, view, (i, j) => {
      const summary = s.grid.tiles.get(keyOf(i, j))?.summary;
      if (!summary) return;
      for (let b = 0; b < n; b++) {
        for (let a = 0; a < n; a++) {
          const x = (i - s.cx) * s.size + (a + 0.5) * size;
          const y = (j - s.cy) * s.size + (b + 0.5) * size;
          if (Math.abs(x * cos - y * sin) > view.w / 2 || Math.abs(x * sin + y * cos) > view.h / 2) continue;
          let lo = 0xffffffff;
          let hi = 0;
          let open = 0;
          let distance = 0;
          for (let v = b * merge; v < (b + 1) * merge; v++) {
            for (let u = a * merge, k = v * CELLS + u; u < (a + 1) * merge; u++, k++) {
              const free = 1 - summary.solid[k]!;
              open += free;
              distance += free * summary.meanDE[k]!;
              if (summary.lo[k]! < lo) lo = summary.lo[k]!;
              if (summary.hi[k]! > hi) hi = summary.hi[k]!;
            }
          }
          fn({ lo, hi, solid: 1 - open / merge ** 2, meanDE: (open > 0 ? distance / open : 0) - depth, x, y, size });
        }
      }
    });
  }

  clear(): void {
    for (const t of this.owners) if (t) this.discard(t);
    this.grids.clear();
    this.outposts.clear();
    this.peaks.clear();
    this.dirty = true;
  }
}
