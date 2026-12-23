/**
 * Wavefront iterator.
 *
 * Tiles are iterated in fixed slots of a state atlas. Every pass advances all
 * running slots by the same number of loop steps and stores each pixel's full
 * state, so work of any size is cut into passes that fit the frame budget. A job
 * can be dropped between any two passes at no cost, and a tile whose pixels are
 * still escaping when it reaches its iteration limit simply continues from where
 * it stopped with a higher limit. Where the budget is too small for a worthwhile
 * number of steps on a whole tile, a pass is spread over several frames, a few
 * rows at a time.
 *
 * Once only a few pixels of a tile are left, the tile is shown, and those pixels
 * move to a densely packed block where they no longer waste the GPU's time.
 */

import { createFramebuffer, createTarget, createTexture, Program, Readback, type GL, type Target } from './gl';
import type { GpuReference } from './reference';
import type { Boundary } from '../math/components';
import { BLA_MAX_LEVEL } from '../math/constants';
import { ITERATE_DIRECT, iteratePerturbed, ITERATE_VERT, MAX_SLOTS } from './shaders/iterate';
import {
  BLOCK, CELLS, COPY_VERT, FINALIZE_FRAG, GATHER_FRAG, MASK_FRAG, REDUCE_FRAG, SCATTER_FRAG, SCATTER_VERT,
} from './shaders/resolve';

export const enum Strategy {
  /** z² + c in float32. */
  Direct = 0,
  /** Perturbation in plain float32. */
  Perturbed = 1,
  /** Perturbation with a separate exponent: no depth limit. */
  Extended = 2,
}

export interface JobSpec {
  strategy: Strategy;
  reference: GpuReference | null;
  /** δc (or c, for Direct) of texel (0,0): (x + iy)·2^e with |x|,|y| ≲ 1. */
  x: number;
  y: number;
  e: number;
  /** log2 of the texel size. */
  pxLog2: number;
  limit: number;
  /** How far the limit may be raised without a single point escaping. */
  patience: number;
  maxLimit: number;
  /** Destination in the sample atlas, texels. */
  destX: number;
  destY: number;
  /** Closed-form boundary crossing this tile, if any. */
  component: Boundary | null;
}

/** Per-tile summary: CELLS×CELLS blocks, row-major from the lower left. */
export interface TileSummary {
  /** Largest / smallest escape count per cell (0 / 0xffffffff when nothing escaped). */
  hi: Uint32Array;
  lo: Uint32Array;
  /** Texel index of the largest escape count, 0..255 within the cell. */
  at: Uint8Array;
  /** Fraction of texels that did not escape. */
  solid: Float32Array;
  meanDE: Float32Array;
  minDE: Float32Array;
  maxN: number;
  minN: number;
  /** Nearly all texels that escape do so within this many iterations. */
  bulkN: number;
}

export interface Job {
  readonly spec: JobSpec;
  /** Lower runs first; may change while the job is running. */
  priority: number;
  /** Called whenever samples were (re)written to the atlas. */
  onSamples(final: boolean): void;
  onSummary(summary: TileSummary): void;
}

/** An area of the state atlas and the job that occupies it. */
export interface Unit {
  readonly x: number;
  readonly y: number;
  /** Holds packed stragglers instead of a whole tile. */
  readonly packed: boolean;
  /** Rows in use. */
  rows: number;
  /** Which of the two state textures holds the current state. */
  side: 0 | 1;
  /** Rows already done of a pass that is spread over several frames, and its steps. */
  row: number;
  stride: number;
  job: Job | null;
  /** Distinguishes successive jobs in the same place. */
  serial: number;
  fresh: boolean;
  limit: number;
  /** Loop steps issued since the limit was last raised, not counting any that
   *  could have been spent waiting for the reference orbit. */
  steps: number;
  /** Pixels still iterating, according to the latest readback. */
  active: number;
  /** The same in terms of what they cost: GPUs work on groups of pixels. */
  load: number;
  /** All remaining work is presumably done; only the verdict is outstanding. */
  drained: boolean;
  /** Value of `total` when the samples were last written, −1 if never. */
  publishedAt: number;
  /** Value of `total` when the unit was last summarised, −1 if never. */
  measuredAt: number;
  /** Loop steps issued since the job started. */
  total: number;
  /** Packed units: the texel of the tile, y << 8 | x, that each pixel belongs to. */
  members: Uint16Array;
  /** Summary of the tile up to now, once its stragglers have been singled out. */
  summary: TileSummary | null;
  /** A list of open pixels is on its way. */
  gathering: boolean;
}

interface Batch {
  units: Unit[];
  serials: Int32Array;
  limits: Int32Array;
  totals: Float64Array;
}

/**
 * Doubling a limit repeats the work done so far for every point that is still
 * undecided. It is worth it while a point that gets resolved costs less than this
 * many steps; points that escaped in the second half of the budget predict how
 * many there will be.
 */
const STEPS_PER_FIND = 1e5;
/** Fewer late points than this are not worth another round. */
const LATE_MIN = 16;
/** Undecided points tolerated at the end. */
const UNDECIDED_SHARE = 1 / 500;
/** Rough GPU cost of one loop step per strategy, relative to Direct. */
const STEP_COST = [1, 5, 7];
const NOTHING = [0, 0, 0, 0];
/** Fewer steps than this per pass waste time on loading and storing state. */
const MIN_STEPS = 192;
/**
 * Passes get longer as a tile gets older. The hunts that prove membership have to fit
 * into one, and the longer an orbit has gone without a verdict, the longer the periods
 * worth trying.
 */
const GROWTH = 0.35;
/** Least number of rows to work on. */
const MIN_ROWS = 8;
/** Once a tile is visible, every doubling of the effort makes its last points less urgent. */
const FATIGUE = 2500;
/** A single thread takes this many steps in a few milliseconds. */
const MAX_STEPS = 8192;
const BLOCK_ROWS = 4;
/** Share of the budget that goes to stragglers while whole tiles are waiting too. */
const PACKED_SHARE = 0.35;
/** Masks per readback. */
const MASKS = 8;

/** The reference orbit is long enough that no pixel can ever wait for it. */
const supplied = (u: Unit): boolean => {
  const { strategy, reference } = u.job!.spec;
  return strategy === Strategy.Direct || reference!.closed || reference!.length > u.limit + 1;
};
const costOf = (u: Unit): number => u.load * STEP_COST[u.job!.spec.strategy]!;
/** Steps worth taking in one pass. */
const strideOf = (u: Unit): number =>
  Math.max(8, Math.min(MAX_STEPS, u.limit - u.steps, Math.max(MIN_STEPS, u.total * GROWTH)));
const urgency = (u: Unit): number => {
  const { priority, spec } = u.job!;
  return priority + (u.publishedAt < 0 ? 0 : FATIGUE * Math.max(0, Math.log2((2 * u.total) / spec.limit)));
};

export class TileIterator {
  /** Slots for whole tiles, followed by blocks for packed pixels. */
  readonly units: Unit[] = [];
  private readonly state: { s0: WebGLTexture; s1: WebGLTexture; fbo: WebGLFramebuffer }[] = [];
  private readonly atlasW: number;
  private readonly atlasH: number;
  /** First atlas row that belongs to the blocks. */
  private readonly pool: number;
  private readonly where: WebGLTexture;
  private readonly cells: Target;
  private readonly masks: Target;
  private readonly progress: Readback<Batch>;
  private readonly lists: Readback<Batch>;
  private wanted: Unit[] = [];
  private readonly programs: Program[];
  private readonly finalize: Program;
  private readonly reduce: Program;
  private readonly mask: Program;
  private readonly gather: Program;
  private readonly scatter: Program;
  private readonly bufA = new Float32Array(MAX_SLOTS * 4);
  private readonly bufB = new Int32Array(MAX_SLOTS * 4);
  private readonly bufC = new Float32Array(MAX_SLOTS * 4);
  private readonly bufD = new Float32Array(MAX_SLOTS * 4);
  private readonly bufE = new Float32Array(MAX_SLOTS * 4);
  private readonly bufRun = new Float32Array(MAX_SLOTS * 2);
  private readonly bufCopy = new Int32Array(MAX_SLOTS * 4);
  private readonly bufInfo = new Int32Array(MAX_SLOTS * 4);
  private readonly bufWhere = new Uint8Array(BLOCK * BLOCK * 4);

  /** Weighted pixel·steps issued by the last call to run(). */
  private work = 0;

  constructor(
    private readonly gl: GL,
    readonly tile: number,
    slotCount: number,
    /** Where finished samples go. May be exchanged while nothing is running. */
    public samples: Target,
    makeProgram: (label: string, vert: string, frag: string) => Program,
  ) {
    const cols = slotCount <= 4 ? slotCount : slotCount <= 16 ? 4 : 8;
    const rows = Math.ceil(slotCount / cols);
    this.pool = rows * tile;
    this.atlasW = cols * tile;
    this.atlasH = this.pool + BLOCK_ROWS * BLOCK;
    const add = (x: number, y: number, packed: boolean): void => {
      this.units.push({
        x, y, packed, rows: packed ? 0 : tile, side: 0, row: 0, stride: 0, job: null, serial: 0, fresh: false, limit: 0, steps: 0,
        active: 0, load: 0, drained: false, publishedAt: -1, measuredAt: -1, total: 0,
        members: new Uint16Array(0), summary: null, gathering: false,
      });
    };
    for (let i = 0; i < slotCount; i++) add((i % cols) * tile, Math.floor(i / cols) * tile, false);
    const across = this.atlasW / BLOCK;
    for (let i = 0; i < across * BLOCK_ROWS; i++) add((i % across) * BLOCK, this.pool + Math.floor(i / across) * BLOCK, true);
    for (let i = 0; i < 2; i++) {
      const s0 = createTexture(gl, gl.RGBA32UI, this.atlasW, this.atlasH, gl.NEAREST);
      const s1 = createTexture(gl, gl.RGBA32UI, this.atlasW, this.atlasH, gl.NEAREST);
      this.state.push({ s0, s1, fbo: createFramebuffer(gl, s0, s1) });
    }
    this.where = createTexture(gl, gl.RGBA8UI, this.atlasW, BLOCK_ROWS * BLOCK, gl.NEAREST);
    this.cells = createTarget(gl, gl.RGBA32UI, this.units.length * CELLS, CELLS, gl.NEAREST);
    this.masks = createTarget(gl, gl.RGBA32UI, MASKS * 16, 32, gl.NEAREST);
    this.progress = new Readback<Batch>(gl);
    this.lists = new Readback<Batch>(gl);
    this.programs = [
      makeProgram('iterate-direct', ITERATE_VERT, ITERATE_DIRECT),
      makeProgram('iterate-perturbed', ITERATE_VERT, iteratePerturbed(false)),
      makeProgram('iterate-extended', ITERATE_VERT, iteratePerturbed(true)),
    ];
    this.finalize = makeProgram('finalize', COPY_VERT, FINALIZE_FRAG);
    this.reduce = makeProgram('reduce', COPY_VERT, REDUCE_FRAG);
    this.mask = makeProgram('mask', COPY_VERT, MASK_FRAG);
    this.gather = makeProgram('gather', COPY_VERT, GATHER_FRAG);
    this.scatter = makeProgram('scatter', SCATTER_VERT, SCATTER_FRAG);
  }

  ready(strategy: Strategy): boolean {
    return this.programs[strategy]!.ready && this.finalize.ready && this.reduce.ready
      && this.mask.ready && this.gather.ready && this.scatter.ready;
  }

  get freeSlots(): number {
    let n = 0;
    for (const u of this.units) if (!u.packed && !u.job) n++;
    return n;
  }

  get busy(): boolean {
    return this.units.some((u) => u.job !== null);
  }

  start(job: Job): boolean {
    const unit = this.units.find((u) => !u.packed && !u.job);
    if (!unit) return false;
    this.occupy(unit, job);
    unit.fresh = true;
    unit.limit = job.spec.limit;
    unit.steps = 0;
    unit.total = 0;
    unit.active = this.tile * this.tile;
    unit.load = unit.active;
    unit.measuredAt = -1;
    unit.publishedAt = -1;
    unit.summary = null;
    return true;
  }

  private occupy(unit: Unit, job: Job): void {
    unit.job = job;
    unit.serial++;
    unit.row = 0;
    unit.fresh = false;
    unit.drained = false;
    unit.gathering = false;
  }

  cancel(job: Job): void {
    for (const u of this.units) if (u.job === job) u.job = null;
  }

  /** Collect finished readbacks and act on them. */
  poll(): void {
    this.lists.poll((data, batch) => this.pack(data, batch));
    this.progress.poll((data, batch) => this.digest(data, batch));
    if (this.wanted.length > 0 && this.lists.inFlight < 3) this.requestLists();
  }

  /** Entries that running jobs need from an open reference orbit. */
  demand(reference: GpuReference): number {
    let n = 0;
    for (const u of this.units) if (u.job && u.job.spec.reference === reference) n = Math.max(n, u.limit + 2);
    return n;
  }

  // -------------------------------------------------------------------------
  // Iterating
  // -------------------------------------------------------------------------

  /** Advance the most urgent units by at most `budget` weighted pixel·steps. Returns the amount issued. */
  run(budget: number): number {
    this.work = 0;
    const running = this.units
      .filter((u) => u.job && !u.drained && (supplied(u) || u.total < u.job.spec.reference!.length))
      .sort((a, b) => urgency(a) - urgency(b));
    const tiles = running.filter((u) => !u.packed);
    const blocks = running.filter((u) => u.packed);
    const share = tiles.length === 0 ? 1 : blocks.length === 0 ? 0 : PACKED_SHARE;
    this.advance(tiles, budget * (1 - share));
    this.advance(blocks, budget * share);

    // Measurements are spaced geometrically, which bounds their overhead while a
    // finished tile is still noticed within a few percent of its run time.
    if (this.progress.inFlight >= 3) return this.work;
    // A fresh slot still holds the state of its previous job.
    const due = this.units.filter((u) => u.job && !u.fresh && !u.gathering && u.total > u.measuredAt
      && (u.drained || u.measuredAt < 0 || u.total >= u.measuredAt * (u.packed ? 1.2 : 1.12)));
    if (due.length > 0) this.measure(due);
    return this.work;
  }

  private advance(queue: Unit[], budget: number): void {
    const first = queue[0];
    if (!first) return;
    if (costOf(first) * strideOf(first) > budget) {
      this.advancePart(first, budget);
      return;
    }
    // Take as many units as can still advance by a worthwhile number of steps.
    let load = 0;
    let need = 0;
    let stride = 0;
    let n = 0;
    while (n < queue.length) {
      const u = queue[n]!;
      const cost = costOf(u);
      const longest = Math.max(stride, strideOf(u));
      if (n > 0 && (load + cost) * longest > budget) break;
      stride = longest;
      load += cost;
      need = Math.max(need, u.limit - u.steps);
      n++;
    }
    const running = queue.slice(0, n);
    const steps = Math.max(8, Math.min(MAX_STEPS, need, Math.floor(budget / load)));

    // One draw per (strategy, reference, state side).
    const groups = new Map<string, Unit[]>();
    for (const u of running) {
      const { strategy, reference } = u.job!.spec;
      const key = `${strategy}/${reference?.id ?? 0}/${u.side}`;
      const g = groups.get(key);
      if (g && g.length < MAX_SLOTS) g.push(u);
      else groups.set(g ? `${key}/${groups.size}` : key, [u]);
    }
    this.gl.disable(this.gl.BLEND);
    for (const group of groups.values()) this.pass(group, steps);
    this.work += load * steps;
    for (const u of running) this.completed(u, steps);
  }

  /** Work on some rows of a unit. The previous state stays valid until all are done. */
  private advancePart(u: Unit, budget: number): void {
    if (u.row === 0) u.stride = Math.round(strideOf(u));
    const perRow = (costOf(u) * u.stride) / u.rows;
    const rows = Math.min(u.rows - u.row, Math.max(MIN_ROWS, Math.floor(budget / perRow)));
    this.gl.disable(this.gl.BLEND);
    this.pass([u], u.stride, u.row, rows);
    this.work += perRow * rows;
    u.row += rows;
    if (u.row >= u.rows) this.completed(u, u.stride);
  }

  /** Every pixel of a unit has been taken `steps` further. */
  private completed(u: Unit, steps: number): void {
    u.side = (1 - u.side) as 0 | 1;
    u.row = 0;
    u.fresh = false;
    u.total += steps;
    u.steps = supplied(u) ? u.steps + steps : 0;
    // A step advances every live pixel by at least one iteration, unless it is
    // busy proving membership. After `limit` steps there is hardly anything left
    // to do: show the result right away. The readback decides whether to go on.
    if (u.steps >= u.limit) {
      u.drained = true;
      if (!u.packed) this.publish([u], false);
    }
  }

  /** Issue the draw call for a group of units, or for some rows of a single one. */
  private pass(group: Unit[], steps: number, row = 0, rows?: number): void {
    const { gl } = this;
    const { strategy, reference } = group[0]!.job!.spec;
    const from = this.state[group[0]!.side]!;
    const to = this.state[1 - group[0]!.side]!;
    const p = this.programs[strategy]!.use();
    group.forEach((u, i) => {
      const { spec } = u.job!;
      const px = 2 ** (spec.pxLog2 - spec.e);
      const unit = strategy === Strategy.Direct ? 2 ** spec.e : 1;
      const edge = px * this.tile;
      const far = Math.max(Math.abs(spec.x), Math.abs(spec.x + edge), Math.abs(spec.y), Math.abs(spec.y + edge));
      this.bufA[i * 4] = spec.x * unit;
      this.bufA[i * 4 + 1] = spec.y * unit;
      this.bufA[i * 4 + 2] = px * unit;
      this.bufA[i * 4 + 3] = spec.e + Math.log2(far) + 0.5;
      this.bufB[i * 4] = spec.e;
      this.bufB[i * 4 + 1] = u.fresh ? -u.limit : u.limit;
      this.bufB[i * 4 + 2] = u.x;
      this.bufB[i * 4 + 3] = u.y;
      const b = spec.component;
      this.bufC.set(b ? [b.v, b.x, b.y, 1] : NOTHING, i * 4);
      this.bufD.set(b ? [b.xx, b.xy, b.yy, 0] : NOTHING, i * 4);
      this.bufE.set(b ? [b.cx, b.cy, b.q, 0] : NOTHING, i * 4);
      this.bufD[i * 4 + 3] = u.packed ? BLOCK : this.tile;
      this.bufE[i * 4 + 3] = rows ?? u.rows;
      this.bufRun[i * 2] = u.total;
      this.bufRun[i * 2 + 1] = row;
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
    gl.viewport(0, 0, this.atlasW, this.atlasH);
    p.tex('uS0', 0, from.s0).tex('uS1', 1, from.s1).tex('uWhere', 4, this.where);
    p.i('uPool', group[0]!.packed ? this.pool : -1);
    if (reference) {
      p.tex('uOrbit', 2, reference.orbitTex).tex('uBla', 3, reference.blaTex);
      p.i('uLast', reference.length - 1).i('uClosed', reference.closed ? 1 : 0);
      p.i('uTop', Math.min(BLA_MAX_LEVEL, 31 - Math.clz32(reference.length)));
    }
    p.i('uSteps', steps).f2('uAtlas', this.atlasW, this.atlasH);
    p.fv4('uA', this.bufA).iv4('uB', this.bufB).fv4('uC', this.bufC).fv4('uD', this.bufD).fv4('uE', this.bufE);
    p.fv2('uRun', this.bufRun);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, group.length);
  }

  // -------------------------------------------------------------------------
  // Results
  // -------------------------------------------------------------------------

  /** Write the samples of the given units into the tile atlas. */
  private publish(units: Unit[], final: boolean): void {
    const { gl } = this;
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.samples.fbo);
    gl.viewport(0, 0, this.samples.w, this.samples.h);
    this.each(units.filter((u) => !u.packed), (group, state) => {
      group.forEach((u, i) => {
        const { spec } = u.job!;
        this.bufCopy.set([u.x, u.y, spec.destX, spec.destY], i * 4);
      });
      this.finalize.use().tex('uS0', 0, state.s0).tex('uS1', 1, state.s1)
        .f2('uTarget', this.samples.w, this.samples.h).f2('uSize', this.tile, this.tile)
        .iv4('uCopy', this.bufCopy);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, group.length);
    });
    this.each(units.filter((u) => u.packed), (group, state) => {
      const p = this.scatter.use().tex('uS0', 0, state.s0).tex('uS1', 1, state.s1).tex('uWhere', 4, this.where)
        .i('uPool', this.pool).f2('uTarget', this.samples.w, this.samples.h);
      for (const u of group) {
        const { spec } = u.job!;
        gl.uniform4i(p.loc('uSpot'), u.x, u.y, spec.destX, spec.destY);
        gl.drawArrays(gl.POINTS, 0, u.members.length);
      }
    });
    for (const u of units) {
      u.publishedAt = u.total;
      u.job!.onSamples(final);
    }
  }

  /** Split units by the texture that holds their state, and into instanced draws. */
  private each(units: Unit[], draw: (group: Unit[], state: { s0: WebGLTexture; s1: WebGLTexture }) => void): void {
    for (const side of [0, 1] as const) {
      const all = units.filter((u) => u.side === side);
      for (let i = 0; i < all.length; i += MAX_SLOTS) draw(all.slice(i, i + MAX_SLOTS), this.state[side]!);
    }
  }

  private batch(units: Unit[]): Batch {
    return {
      units,
      serials: Int32Array.from(units, (u) => u.serial),
      limits: Int32Array.from(units, (u) => u.limit),
      totals: Float64Array.from(units, (u) => u.total),
    };
  }

  /** Summarise units into cells and read them back asynchronously. */
  private measure(units: Unit[]): void {
    const { gl } = this;
    const index = new Map(units.map((u, i) => [u, i]));
    for (const u of units) u.measuredAt = u.total;
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.cells.fbo);
    gl.viewport(0, 0, this.cells.w, this.cells.h);
    for (const packed of [false, true]) {
      this.each(units.filter((u) => u.packed === packed), (group, state) => {
        group.forEach((u, i) => {
          this.bufCopy.set([u.x, u.y, index.get(u)! * CELLS, 0], i * 4);
          this.bufInfo.set([u.limit >> 1, u.limit, 0, 0], i * 4);
        });
        this.reduce.use().tex('uS0', 0, state.s0).tex('uS1', 1, state.s1)
          .f2('uTarget', this.cells.w, this.cells.h).f2('uSize', CELLS, CELLS)
          .i('uCell', (packed ? BLOCK : this.tile) / CELLS)
          .iv4('uCopy', this.bufCopy).iv4('uInfo', this.bufInfo);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, group.length);
      });
    }
    this.progress.request(units.length * CELLS, CELLS, this.batch(units));
  }

  private digest(data: Uint32Array, batch: Batch): void {
    const stride = batch.units.length * CELLS * 4;
    const done: Unit[] = [];
    batch.units.forEach((unit, index) => {
      if (!unit.job || unit.serial !== batch.serials[index] || unit.gathering) return;
      if (unit.limit !== batch.limits[index]) return; // measured before the last extension
      const size = unit.packed ? unit.rows * BLOCK : this.tile * this.tile;
      const cell = unit.packed ? (BLOCK / CELLS) ** 2 : (this.tile / CELLS) ** 2;
      let pending = 0;
      let exhausted = 0;
      let interior = 0;
      let late = 0;
      let load = unit.packed ? 64 : 256;
      for (let j = 0; j < CELLS; j++) {
        if (unit.packed && j * (BLOCK / CELLS) >= unit.rows) break; // not in use
        for (let i = 0, o = j * stride + index * CELLS * 4; i < CELLS; i++, o += 4) {
          const r = data[o]!;
          const open = r & 511;
          const spent = (r >>> 9) & 511;
          // Threads run in groups, and a group is as slow as its slowest pixel.
          if (open > spent) load += Math.min(cell, 48 + 2.5 * (open - spent));
          pending += open;
          exhausted += spent;
          interior += (r >>> 18) & 511;
          late += r >>> 27;
        }
      }
      unit.active = Math.min(unit.active, pending - exhausted);
      unit.load = Math.min(unit.load, load);
      let open = pending > exhausted;
      if (open && unit.drained && unit.total === batch.totals[index]) {
        unit.drained = false;
        unit.steps = 0;
      }
      if (!open && exhausted > 0 && unit.limit < unit.job.spec.maxLimit) {
        // Undecided points remain. Go on if points were still escaping close to
        // the limit, or while the limit is moderate and a visible share is open.
        // If nothing escaped at all, the limit itself may have been a bad guess.
        const { spec } = unit.job;
        const grown = unit.limit / spec.limit;
        const nothing = !unit.packed && size - pending - interior === 0;
        open = (late > LATE_MIN && late * STEPS_PER_FIND > exhausted * unit.total)
          || (!unit.packed && exhausted > size * UNDECIDED_SHARE && grown < (nothing ? spec.patience : 4));
        if (open) {
          unit.limit = Math.min(spec.maxLimit, unit.limit * 2);
          unit.steps = 0;
          unit.active = exhausted;
          unit.load = Math.min(size, exhausted * 8 + 256);
          unit.drained = false;
        }
      }
      if (open) {
        // Single out the stragglers, or close the gaps between those that are left.
        const few = unit.packed ? pending * 4 < unit.members.length && unit.rows > 4 : pending <= BLOCK * BLOCK;
        if (few && !this.wanted.includes(unit)) {
          if (unit.packed) this.absorb(unit, data, stride, index);
          else unit.summary = this.summarise(data, stride, index);
          unit.gathering = true;
          this.wanted.push(unit);
        }
        return;
      }
      if (unit.packed) this.absorb(unit, data, stride, index);
      else unit.summary = this.summarise(data, stride, index);
      unit.job.onSummary(unit.summary!);
      done.push(unit);
    });
    if (done.length > 0) {
      const stale = done.filter((u) => u.publishedAt !== u.total);
      if (stale.length > 0) this.publish(stale, true);
      for (const u of done) {
        if (!stale.includes(u)) u.job!.onSamples(true);
        u.job = null;
      }
    }
  }

  private summarise(data: Uint32Array, stride: number, index: number): TileSummary {
    const n = CELLS * CELLS;
    const per = (this.tile / CELLS) ** 2;
    const out: TileSummary = {
      hi: new Uint32Array(n), lo: new Uint32Array(n), at: new Uint8Array(n),
      solid: new Float32Array(n), meanDE: new Float32Array(n), minDE: new Float32Array(n),
      maxN: 0, minN: 0xffffffff, bulkN: 0,
    };
    for (let j = 0, k = 0; j < CELLS; j++) {
      for (let i = 0, o = j * stride + index * CELLS * 4; i < CELLS; i++, o += 4, k++) {
        const r = data[o]!;
        const a = data[o + 3]!;
        out.solid[k] = ((r & 511) + ((r >>> 18) & 511)) / per;
        out.hi[k] = data[o + 1]!;
        out.lo[k] = data[o + 2]!;
        out.at[k] = a & 255;
        out.meanDE[k] = ((a >>> 8) & 4095) / 102.4 - 16;
        out.minDE[k] = (a >>> 20) / 102.4 - 16;
        if (data[o + 1]! > out.maxN) out.maxN = data[o + 1]!;
        if (data[o + 2]! < out.minN) out.minN = data[o + 2]!;
      }
    }
    out.bulkN = out.maxN;
    return out;
  }

  // -------------------------------------------------------------------------
  // Stragglers
  // -------------------------------------------------------------------------

  /** Add what became of a tile's stragglers to its summary. */
  private absorb(unit: Unit, data: Uint32Array, stride: number, index: number): void {
    const { members, summary } = unit;
    const edge = BLOCK / CELLS;
    const per = (this.tile / CELLS) ** 2;
    const cellOf = (m: number): number => (m >> 12) * CELLS + ((m >> 4) & 15);
    for (let q = 0; q < members.length; q++) {
      const x = q % BLOCK;
      const y = (q - x) / BLOCK;
      const o = Math.floor(y / edge) * stride + (index * CELLS + Math.floor(x / edge)) * 4;
      const r = data[o]!;
      const escaped = 1 - ((r & 511) + ((r >>> 18) & 511)) / (edge * edge);
      if (escaped <= 0) continue;
      const m = members[q]!;
      summary!.solid[cellOf(m)]! -= escaped / per;
      const a = data[o + 3]! & 255;
      if ((x % edge) !== (a & 15) || (y % edge) !== a >> 4) continue;
      const hi = data[o + 1]!;
      const k = cellOf(m);
      if (hi > summary!.hi[k]!) {
        summary!.hi[k] = hi;
        summary!.at[k] = ((m >> 8) & 15) * 16 + (m & 15);
        summary!.maxN = Math.max(summary!.maxN, hi);
      }
    }
  }

  /** Find out which pixels are still open. */
  private requestLists(): void {
    const { gl } = this;
    const units = this.wanted.filter((u) => u.job && u.gathering).slice(0, MASKS);
    this.wanted = this.wanted.filter((u) => u.job && u.gathering && !units.includes(u));
    if (units.length === 0) return;
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.masks.fbo);
    gl.viewport(0, 0, this.masks.w, this.masks.h);
    for (const packed of [false, true]) {
      const edge = packed ? BLOCK : this.tile;
      this.each(units.filter((u) => u.packed === packed), (group, state) => {
        group.forEach((u, i) => this.bufCopy.set([u.x, u.y, units.indexOf(u) * 16, 0], i * 4));
        this.mask.use().tex('uS1', 1, state.s1).f2('uTarget', this.masks.w, this.masks.h)
          .f2('uSize', edge / 16, edge / 8).iv4('uCopy', this.bufCopy);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, group.length);
      });
    }
    this.lists.request(units.length * 16, 32, this.batch(units));
  }

  /** Move the open pixels of each unit into a dense block. */
  private pack(data: Uint32Array, batch: Batch): void {
    const { gl, bufWhere } = this;
    const stride = batch.units.length * 16 * 4;
    batch.units.forEach((unit, index) => {
      if (!unit.job || unit.serial !== batch.serials[index] || !unit.gathering) return;
      unit.gathering = false;
      const block = unit.packed ? unit : this.units.find((u) => u.packed && !u.job);
      if (!block) {
        unit.measuredAt = -1;
        return;
      }
      const members = new Uint16Array(BLOCK * BLOCK);
      let n = 0;
      const w = (unit.packed ? BLOCK : this.tile) / 16;
      const h = (unit.packed ? BLOCK : this.tile) / 8;
      for (let my = 0; my < h; my++) {
        for (let mx = 0; mx < w; mx++) {
          for (let k = 0; k < 4; k++) {
            let bits = data[my * stride + (index * 16 + mx) * 4 + k]!;
            while (bits !== 0 && n < members.length) {
              const bit = 31 - Math.clz32(bits & -bits);
              bits &= bits - 1;
              const x = mx * 16 + (bit & 15);
              const y = my * 8 + k * 2 + (bit >> 4);
              if (unit.packed && y * BLOCK + x >= unit.members.length) continue;
              const m = unit.packed ? unit.members[y * BLOCK + x]! : (y << 8) | x;
              members[n] = m;
              bufWhere[n * 4] = m & 255;
              bufWhere[n * 4 + 1] = m >> 8;
              bufWhere[n * 4 + 2] = x;
              bufWhere[n * 4 + 3] = y;
              n++;
            }
          }
        }
      }
      if (n === 0) {
        unit.measuredAt = -1; // everything finished in the meantime
        return;
      }
      const { job, side } = unit;
      if (!unit.packed) job.onSummary(unit.summary!);
      this.publish([unit], false);

      // Whole cells, so that measurements never see leftovers.
      const edge = BLOCK / CELLS;
      const rows = Math.ceil(n / BLOCK / edge) * edge;
      gl.bindTexture(gl.TEXTURE_2D, this.where);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, block.x, block.y - this.pool, BLOCK, rows, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, bufWhere);
      const from = this.state[side]!;
      this.bufCopy.set([unit.x, unit.y, block.x, block.y], 0);
      this.bufInfo.set([n, 0, 0, 0], 0);
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.state[1 - side]!.fbo);
      gl.viewport(0, 0, this.atlasW, this.atlasH);
      this.gather.use().tex('uS0', 0, from.s0).tex('uS1', 1, from.s1).tex('uWhere', 4, this.where).i('uPool', this.pool)
        .f2('uTarget', this.atlasW, this.atlasH).f2('uSize', BLOCK, rows)
        .iv4('uCopy', this.bufCopy).iv4('uInfo', this.bufInfo);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);

      const { limit, steps, total, summary, drained, publishedAt } = unit;
      unit.job = null;
      this.occupy(block, job);
      Object.assign(block, {
        rows, members: members.slice(0, n), side: 1 - side, summary, total, steps, publishedAt,
        // Few pixels are cheap, so give them more rope at once.
        limit: unit.packed ? limit : Math.min(job.spec.maxLimit, limit * 4),
        drained: unit.packed && drained,
        active: n, load: rows * BLOCK, measuredAt: total,
      });
      if (block.drained) block.measuredAt = -1;
    });
  }
}
