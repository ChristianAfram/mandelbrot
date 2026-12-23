/**
 * Wavefront iterator.
 *
 * Tiles are iterated in fixed slots of a state atlas. Every pass advances all
 * running slots by the same number of loop steps and stores each pixel's full
 * state, so work of any size is cut into passes that fit the frame budget. A job
 * can be dropped between any two passes at no cost, and a tile whose pixels are
 * still escaping when it reaches its iteration limit simply continues from where
 * it stopped with a higher limit.
 */

import { createFramebuffer, createTarget, createTexture, Program, Readback, type GL, type Target } from './gl';
import type { GpuReference } from './reference';
import type { Boundary } from '../math/components';
import { BLA_MAX_LEVEL } from '../math/constants';
import { ITERATE_DIRECT, iteratePerturbed, ITERATE_VERT, MAX_SLOTS } from './shaders/iterate';
import { CELLS, COPY_VERT, FINALIZE_FRAG, REDUCE_FRAG } from './shaders/resolve';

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
  /** Fraction of all texels that did not escape. */
  solidShare: number;
}

export interface Job {
  readonly spec: JobSpec;
  /** Lower runs first; may change while the job is running. */
  priority: number;
  /** Called whenever samples were (re)written to the atlas. */
  onSamples(final: boolean): void;
  onSummary(summary: TileSummary): void;
}

interface Slot {
  readonly x: number;
  readonly y: number;
  /** Which of the two state textures holds the current state. */
  side: 0 | 1;
  job: Job | null;
  /** Distinguishes successive jobs in the same slot. */
  serial: number;
  fresh: boolean;
  limit: number;
  /** Loop steps issued since the limit was last raised, not counting any that
   *  could have been spent waiting for the reference orbit. */
  steps: number;
  /** Pixels still iterating, according to the latest readback. */
  active: number;
  /** All remaining work is certainly done; only the verdict is outstanding. */
  drained: boolean;
  published: boolean;
  /** Value of `total` when the slot was last summarised, −1 if never. */
  measuredAt: number;
  /** Loop steps issued since the job started. */
  total: number;
}

interface Batch {
  serials: Int32Array;
  slots: Slot[];
  limits: Int32Array;
}

/**
 * A tile gets a higher limit when at least this share of it escaped in the second
 * half of the budget. The bar rises with every extension, since each one costs as
 * much as everything before it.
 */
const LATE_SHARE = 1 / 4096;
/** Undecided points tolerated as black. */
const UNDECIDED_SHARE = 1 / 500;
/** Rough GPU cost of one loop step per strategy, relative to Direct. */
const STEP_COST = [1, 2.2, 4];
const NOTHING = [0, 0, 0, 0];
/** Fewer steps than this per pass waste time on loading and storing state. */
const MIN_STEPS = 48;

/** The reference orbit is long enough that no pixel can ever wait for it. */
const supplied = (s: Slot): boolean => {
  const { strategy, reference } = s.job!.spec;
  return strategy === Strategy.Direct || reference!.closed || reference!.length > s.limit + 1;
};

export class TileIterator {
  readonly slots: Slot[] = [];
  private readonly state: { s0: WebGLTexture; s1: WebGLTexture; fbo: WebGLFramebuffer }[] = [];
  private readonly atlasW: number;
  private readonly atlasH: number;
  private readonly cells: Target;
  private readonly readback: Readback<Batch>;
  private readonly programs: Program[];
  private readonly finalize: Program;
  private readonly reduce: Program;
  private readonly bufA = new Float32Array(MAX_SLOTS * 4);
  private readonly bufB = new Int32Array(MAX_SLOTS * 4);
  private readonly bufC = new Float32Array(MAX_SLOTS * 4);
  private readonly bufD = new Float32Array(MAX_SLOTS * 4);
  private readonly bufE = new Float32Array(MAX_SLOTS * 4);
  private readonly bufCopy = new Int32Array(MAX_SLOTS * 4);
  private readonly bufInfo = new Int32Array(MAX_SLOTS * 4);

  /** Weighted pixel·steps issued by the last call to run(). */
  lastWork = 0;

  constructor(
    private readonly gl: GL,
    readonly tile: number,
    slotCount: number,
    private readonly samples: Target,
    makeProgram: (label: string, vert: string, frag: string) => Program,
  ) {
    const cols = slotCount <= 4 ? slotCount : slotCount <= 16 ? 4 : 8;
    const rows = Math.ceil(slotCount / cols);
    this.atlasW = cols * tile;
    this.atlasH = rows * tile;
    for (let i = 0; i < slotCount; i++) {
      this.slots.push({
        x: (i % cols) * tile, y: Math.floor(i / cols) * tile,
        side: 0, job: null, serial: 0, fresh: false, limit: 0, steps: 0, active: 0,
        drained: false, published: false, measuredAt: -1, total: 0,
      });
    }
    for (let i = 0; i < 2; i++) {
      const s0 = createTexture(gl, gl.RGBA32UI, this.atlasW, this.atlasH, gl.NEAREST);
      const s1 = createTexture(gl, gl.RGBA32UI, this.atlasW, this.atlasH, gl.NEAREST);
      this.state.push({ s0, s1, fbo: createFramebuffer(gl, s0, s1) });
    }
    this.cells = createTarget(gl, gl.RGBA32UI, slotCount * CELLS, CELLS, gl.NEAREST);
    this.readback = new Readback<Batch>(gl, slotCount * CELLS * CELLS * 4);
    this.programs = [
      makeProgram('iterate-direct', ITERATE_VERT, ITERATE_DIRECT),
      makeProgram('iterate-perturbed', ITERATE_VERT, iteratePerturbed(false)),
      makeProgram('iterate-extended', ITERATE_VERT, iteratePerturbed(true)),
    ];
    this.finalize = makeProgram('finalize', COPY_VERT, FINALIZE_FRAG);
    this.reduce = makeProgram('reduce', COPY_VERT, REDUCE_FRAG);
  }

  ready(strategy: Strategy): boolean {
    return this.programs[strategy]!.ready && this.finalize.ready && this.reduce.ready;
  }

  get freeSlots(): number {
    let n = 0;
    for (const s of this.slots) if (!s.job) n++;
    return n;
  }

  get busy(): boolean {
    return this.slots.some((s) => s.job !== null);
  }

  /** Pixels known to be still iterating. */
  get activePixels(): number {
    let n = 0;
    for (const s of this.slots) if (s.job && !s.drained) n += s.active;
    return n;
  }

  start(job: Job): boolean {
    const slot = this.slots.find((s) => !s.job);
    if (!slot) return false;
    slot.job = job;
    slot.serial++;
    slot.fresh = true;
    slot.limit = job.spec.limit;
    slot.steps = 0;
    slot.active = this.tile * this.tile;
    slot.drained = false;
    slot.published = false;
    slot.measuredAt = -1;
    slot.total = 0;
    return true;
  }

  cancel(job: Job): void {
    for (const s of this.slots) if (s.job === job) s.job = null;
  }

  cancelAll(): void {
    for (const s of this.slots) s.job = null;
  }

  /** Collect finished readbacks and act on them. */
  poll(): void {
    this.readback.poll((data, batch) => this.digest(data, batch));
  }

  /** Entries that running jobs need from an open reference orbit. */
  demand(reference: GpuReference): number {
    let n = 0;
    for (const s of this.slots) if (s.job && s.job.spec.reference === reference) n = Math.max(n, s.limit + 2);
    return n;
  }

  /** Advance the most urgent slots by at most `budget` weighted pixel·steps. */
  run(budget: number): void {
    this.lastWork = 0;
    const running = this.slots
      .filter((s) => s.job && !s.drained && (supplied(s) || s.total < s.job.spec.reference!.length))
      .sort((a, b) => a.job!.priority - b.job!.priority);
    if (running.length > 0) {
      // Take as many slots as can still advance by a worthwhile number of steps.
      let load = 0;
      let n = 0;
      while (n < running.length) {
        const s = running[n]!;
        load += Math.max(s.active, 256) * STEP_COST[s.job!.spec.strategy]!;
        if (n > 0 && load * MIN_STEPS > budget) break;
        n++;
      }
      this.advance(running.slice(0, n), budget);
    }

    // Summaries are spaced geometrically, which bounds their overhead while a
    // finished tile is still noticed within a few percent of its run time.
    if (this.readback.inFlight >= 3) return;
    // A fresh slot still holds the state of its previous job.
    const due = this.slots.filter((s) => s.job && !s.fresh && s.total > s.measuredAt
      && (s.drained || s.measuredAt < 0 || s.total >= s.measuredAt * 1.12));
    if (due.length > 0) this.measure(due);
  }

  private advance(running: Slot[], budget: number): void {
    const { gl } = this;
    let load = 0;
    let need = 0;
    for (const s of running) {
      load += Math.max(s.active, 256) * STEP_COST[s.job!.spec.strategy]!;
      need = Math.max(need, s.limit - s.steps);
    }
    const steps = Math.max(8, Math.min(16384, need, Math.floor(budget / load)));

    // One draw per (strategy, reference, state side).
    const groups = new Map<string, Slot[]>();
    for (const s of running) {
      const { strategy, reference } = s.job!.spec;
      const key = `${strategy}/${reference?.id ?? 0}/${s.side}`;
      const g = groups.get(key);
      if (g) g.push(s);
      else groups.set(key, [s]);
    }
    gl.disable(gl.BLEND);
    for (const group of groups.values()) this.pass(group, steps);
    this.lastWork = load * steps;

    // A step advances every live pixel by at least one iteration, so after
    // `limit` steps nothing can be left to do: show the result right away.
    const publish: Slot[] = [];
    for (const s of running) {
      s.total += steps;
      s.steps = supplied(s) ? s.steps + steps : 0;
      if (s.steps >= s.limit) {
        s.drained = true;
        publish.push(s);
      }
    }
    if (publish.length > 0) this.publish(publish, false);
  }

  private pass(group: Slot[], steps: number): void {
    const { gl, tile } = this;
    const { strategy, reference } = group[0]!.job!.spec;
    const from = this.state[group[0]!.side]!;
    const to = this.state[1 - group[0]!.side]!;
    const p = this.programs[strategy]!.use();
    group.forEach((s, i) => {
      const { spec } = s.job!;
      const px = 2 ** (spec.pxLog2 - spec.e);
      const unit = strategy === Strategy.Direct ? 2 ** spec.e : 1;
      const far = Math.max(Math.abs(spec.x), Math.abs(spec.x + px * tile), Math.abs(spec.y), Math.abs(spec.y + px * tile));
      this.bufA[i * 4] = spec.x * unit;
      this.bufA[i * 4 + 1] = spec.y * unit;
      this.bufA[i * 4 + 2] = px * unit;
      this.bufA[i * 4 + 3] = spec.e + Math.log2(far) + 0.5;
      this.bufB[i * 4] = spec.e;
      this.bufB[i * 4 + 1] = s.fresh ? -s.limit : s.limit;
      this.bufB[i * 4 + 2] = s.x;
      this.bufB[i * 4 + 3] = s.y;
      const b = spec.component;
      this.bufC.set(b ? [b.v, b.x, b.y, 1] : NOTHING, i * 4);
      this.bufD.set(b ? [b.xx, b.xy, b.yy, 0] : NOTHING, i * 4);
      this.bufE.set(b ? [b.cx, b.cy, b.q, 0] : NOTHING, i * 4);
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
    gl.viewport(0, 0, this.atlasW, this.atlasH);
    p.tex('uS0', 0, from.s0).tex('uS1', 1, from.s1);
    if (reference) {
      p.tex('uOrbit', 2, reference.orbitTex).tex('uBla', 3, reference.blaTex);
      p.i('uLast', reference.length - 1).i('uClosed', reference.closed ? 1 : 0);
      p.i('uTop', Math.min(BLA_MAX_LEVEL, 31 - Math.clz32(reference.length)));
    }
    p.i('uSteps', steps).f2('uAtlas', this.atlasW, this.atlasH).f('uTile', tile);
    p.fv4('uA', this.bufA).iv4('uB', this.bufB);
    if (strategy !== Strategy.Direct) p.fv4('uC', this.bufC).fv4('uD', this.bufD).fv4('uE', this.bufE);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, group.length);
    for (const s of group) {
      s.side = (1 - s.side) as 0 | 1;
      s.fresh = false;
    }
  }

  /** Write the samples of the given slots into the tile atlas. */
  private publish(slots: Slot[], final: boolean): void {
    const { gl } = this;
    for (const side of [0, 1] as const) {
      const group = slots.filter((s) => s.side === side);
      if (group.length === 0) continue;
      group.forEach((s, i) => {
        const { spec } = s.job!;
        this.bufCopy.set([s.x, s.y, spec.destX, spec.destY], i * 4);
      });
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.samples.fbo);
      gl.viewport(0, 0, this.samples.w, this.samples.h);
      const st = this.state[side]!;
      this.finalize.use().tex('uS0', 0, st.s0).tex('uS1', 1, st.s1)
        .f2('uTarget', this.samples.w, this.samples.h).f('uSize', this.tile)
        .iv4('uCopy', this.bufCopy).iv4('uInfo', this.bufInfo);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, group.length);
    }
    for (const s of slots) {
      s.published = true;
      s.job!.onSamples(final);
    }
  }

  /** Summarise slots into cells and read them back asynchronously. */
  private measure(slots: Slot[]): void {
    const { gl } = this;
    for (const s of slots) s.measuredAt = s.total;
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.cells.fbo);
    gl.viewport(0, 0, this.cells.w, this.cells.h);
    for (const side of [0, 1] as const) {
      let n = 0;
      slots.forEach((s, i) => {
        if (s.side !== side) return;
        this.bufCopy.set([s.x, s.y, i * CELLS, 0], n * 4);
        this.bufInfo.set([s.limit >> 1, s.limit, 0, 0], n * 4);
        n++;
      });
      if (n === 0) continue;
      const st = this.state[side]!;
      this.reduce.use().tex('uS0', 0, st.s0).tex('uS1', 1, st.s1)
        .f2('uTarget', this.cells.w, this.cells.h).f('uSize', CELLS).i('uCell', this.tile / CELLS)
        .iv4('uCopy', this.bufCopy).iv4('uInfo', this.bufInfo);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    }
    this.readback.request(slots.length * CELLS, CELLS, {
      slots,
      serials: Int32Array.from(slots, (s) => s.serial),
      limits: Int32Array.from(slots, (s) => s.limit),
    });
  }

  private digest(data: Uint32Array, batch: Batch): void {
    const stride = batch.slots.length * CELLS * 4;
    const total = this.tile * this.tile;
    const done: Slot[] = [];
    batch.slots.forEach((slot, index) => {
      if (!slot.job || slot.serial !== batch.serials[index]) return;
      let pending = 0;
      let exhausted = 0;
      let interior = 0;
      let late = 0;
      for (let j = 0; j < CELLS; j++) {
        for (let i = 0, o = j * stride + index * CELLS * 4; i < CELLS; i++, o += 4) {
          const r = data[o]!;
          pending += r & 511;
          exhausted += (r >>> 9) & 511;
          interior += (r >>> 18) & 511;
          late += r >>> 27;
        }
      }
      slot.active = Math.min(slot.active, pending - exhausted);
      if (slot.limit !== batch.limits[index]) return; // measured before the last extension
      if (pending > exhausted) return;
      if (exhausted > 0 && slot.limit < slot.job.spec.maxLimit) {
        // Undecided points remain. Go on if points were still escaping close to
        // the limit, or while the limit is moderate and a visible share is open.
        // If nothing escaped at all, the limit itself may have been a bad guess.
        const escaped = total - pending - interior;
        const { spec } = slot.job;
        const grown = slot.limit / spec.limit;
        const unsettled = late > total * LATE_SHARE * grown
          || (exhausted > total * UNDECIDED_SHARE && grown < (escaped === 0 ? spec.patience : 4));
        if (unsettled) {
          slot.limit = Math.min(slot.job.spec.maxLimit, slot.limit * 2);
          slot.steps = 0;
          slot.active = exhausted;
          slot.drained = false;
          return;
        }
      }
      done.push(slot);
      slot.job.onSummary(this.summarise(data, stride, index));
    });
    if (done.length > 0) {
      const unpublished = done.filter((s) => !s.published || s.limit !== s.job!.spec.limit);
      if (unpublished.length > 0) this.publish(unpublished, true);
      for (const s of done) {
        if (!unpublished.includes(s)) s.job!.onSamples(true);
        s.job = null;
      }
    }
  }

  private summarise(data: Uint32Array, stride: number, index: number): TileSummary {
    const n = CELLS * CELLS;
    const per = (this.tile / CELLS) ** 2;
    const out: TileSummary = {
      hi: new Uint32Array(n), lo: new Uint32Array(n), at: new Uint8Array(n),
      solid: new Float32Array(n), meanDE: new Float32Array(n), minDE: new Float32Array(n),
      maxN: 0, minN: 0xffffffff, solidShare: 0,
    };
    let solid = 0;
    for (let j = 0, k = 0; j < CELLS; j++) {
      for (let i = 0, o = j * stride + index * CELLS * 4; i < CELLS; i++, o += 4, k++) {
        const r = data[o]!;
        const a = data[o + 3]!;
        const s = ((r & 511) + ((r >>> 18) & 511)) / per;
        out.solid[k] = s;
        solid += s;
        out.hi[k] = data[o + 1]!;
        out.lo[k] = data[o + 2]!;
        out.at[k] = a & 255;
        out.meanDE[k] = ((a >>> 8) & 4095) / 102.4 - 16;
        out.minDE[k] = (a >>> 20) / 102.4 - 16;
        if (data[o + 1]! > out.maxN) out.maxN = data[o + 1]!;
        if (data[o + 2]! < out.minN) out.minN = data[o + 2]!;
      }
    }
    out.solidShare = solid / n;
    return out;
  }
}
