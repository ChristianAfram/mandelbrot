/**
 * The engine: owns the WebGL context and runs one frame after another.
 *
 *   camera → plan tiles → iterate within budget → adapt exposure → paint
 *
 * No frame waits for anything. Orbits arrive from a worker, GPU results arrive
 * through fences, and whatever is missing is shown as the best coarser data
 * available. Only `probe`, which checks a picture on request, reads back directly.
 */

import type { Guide } from './explore/planner';
import type { Offset } from './explore/scout';
import type { Sky } from './explore/service';
import { Compositor, type Look } from './gpu/compositor';
import { createTarget, deleteTarget, GpuError, Program, type GL } from './gpu/gl';
import { Governor } from './gpu/governor';
import { DE_MIN, DE_STEP } from './gpu/shaders/common';
import { Strategy, TileIterator } from './gpu/iterator';
import { PALETTES, type Palette } from './gpu/palettes';
import { coffset, type CPoint } from './math/bigfixed';
import { Camera, type Place, type View } from './view/camera';
import { Exposure } from './view/exposure';
import { DIRECT_MAX, PERTURBED_MAX, Pyramid, TILE, type Detail } from './view/pyramid';
import { offsetLog2, REACH, References } from './view/references';
import { ComputeClient, type NativeCore } from './worker/client';

export type QualityId = 'draft' | 'balanced' | 'high' | 'ultra';

export const QUALITIES: Record<QualityId, { name: string; note: string; detail: Detail; maxDpr: number }> = {
  draft: { name: 'Draft', note: 'Fastest, slightly soft', detail: { floor: 0.5, ceiling: 1 }, maxDpr: 1 },
  balanced: { name: 'Balanced', note: 'Sharp, supersampled at rest', detail: { floor: 0.71, ceiling: 2.1 }, maxDpr: 1.5 },
  high: { name: 'High', note: 'Supersampled up to 8 times', detail: { floor: 1, ceiling: 2.9 }, maxDpr: 2 },
  ultra: { name: 'Ultra', note: 'Supersampled up to 16 times', detail: { floor: 1.41, ceiling: 4 }, maxDpr: 2 },
};

export interface Hotspot {
  /** Relative to the view centre. */
  offset: Offset;
  point: CPoint;
  hi: number;
}

/** One computed sample of the picture. */
export interface Probe {
  /** Its exact position. */
  point: CPoint;
  /** Neighbouring samples lie 2^-level apart. */
  level: number;
  verdict: 'escaped' | 'interior' | 'open';
  nu: number;
  /** log2 of the estimated distance from the boundary, in units of that distance between samples. */
  logDE: number;
}

export interface EngineEvents {
  /** After the camera moved, before anything is drawn. */
  frame?: (dt: number, now: number) => void;
  /** The graphics are broken; null once they work again. */
  failure?: (message: string | null) => void;
}

/** Markers in the sample format, see shaders/resolve.ts. */
const INTERIOR = 0xffffffff;
const OPEN = 0xfffffffe;

/** GPU time per submission while nobody waits for the next frame of the live picture. */
const WORK_MS = 30;

const DEFAULT_LOOK: Look = {
  base: 0, spread: 1, cycles: 0.36, phase: 0.04, glow: 0.5, density: 0, relief: 0.6, haze: 1,
  bloom: 0.35, exposure: 0.95, vignette: 1, fade: 1, echo: 0, lightAngle: 2.2 + Math.PI,
};

export class Engine {
  readonly camera = new Camera();
  readonly compute: ComputeClient;
  readonly exposure = new Exposure();
  readonly look: Look = { ...DEFAULT_LOOK };
  readonly events: EngineEvents = {};

  gl!: GL;
  iterator!: TileIterator;
  refs!: References;
  pyramid!: Pyramid;
  compositor!: Compositor;
  governor!: Governor;

  palette: Palette = PALETTES[0]!;
  quality: QualityId = 'balanced';
  /** Point of attention, CSS px from the centre, y up. */
  readonly attention = { x: 0, y: 0 };
  /** 0..1, how fast autonomous motion may go right now. */
  pace = 1;
  /** Palette cycles per second; 0 keeps still pictures perfectly still. */
  drift = 0;
  fps = 60;
  /** Somebody computes pictures of their own, see export/stage.ts. The live picture stands still. */
  claimed = false;
  /** Places to get ready for while the camera is still elsewhere. */
  private ahead: readonly Place[] = [];
  private restless = true;
  lost = false;
  /** How often the graphics context was lost. Whatever was made before the last time is gone. */
  losses = 0;
  private patience = 0;
  private lastFrame = 0;
  private lastMotion = 0;
  private lastSurvey = 0;
  private lastPaint = 0;
  private motionScale = 1;
  private sceneScale = 1;
  private strain = 0;
  private stopped = false;

  constructor(readonly canvas: HTMLCanvasElement, native: NativeCore | null = null) {
    this.compute = new ComputeClient(native);
    this.boot();
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
      this.losses++;
      // The textures went with the context: stop computing for them.
      this.refs.clear();
      this.governor.dispose();
      this.patience = window.setTimeout(() => this.events.failure?.('The graphics driver was reset and has not come back yet.'), 6000);
    });
    canvas.addEventListener('webglcontextrestored', () => {
      window.clearTimeout(this.patience);
      try {
        this.boot();
        this.lost = false;
        this.touch();
        this.events.failure?.(null);
      } catch (error) {
        this.fail(error);
      }
    });
  }

  private boot(): void {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance',
    });
    if (!gl) throw new GpuError('This browser does not offer WebGL2.');
    this.gl = gl;
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    const make = (label: string, vert: string, frag: string): Program => new Program(gl, label, vert, frag, parallel);

    const { cols, rows } = this.room(this.usual);
    const samples = createTarget(gl, gl.RG32UI, cols * TILE, rows * TILE, gl.NEAREST);
    this.refs = new References(gl, this.compute, 96 * 2 ** 20);
    this.compositor = new Compositor(gl, samples, TILE - 4, make);
    this.iterator = new TileIterator(gl, TILE, 16, samples, make);
    this.pyramid = new Pyramid(this.iterator, this.refs, cols, rows);
    this.governor = new Governor(gl);
    this.compositor.setPalette(this.palette, true);
    this.sceneScale = 0;
    this.resize();
  }

  /** Tiles for one screen at the finest density plus the levels around it. */
  private get usual(): number {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const area = Math.max(screen.width * screen.height, window.innerWidth * window.innerHeight) * dpr * dpr;
    return Math.min(768, Math.max(224, (area * 2.9 ** 2 * 1.9) / TILE ** 2));
  }

  private room(tiles: number): { cols: number; rows: number } {
    const cols = Math.floor(Math.min(8192, this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number) / TILE);
    return { cols, rows: Math.min(cols, Math.ceil(tiles / cols)) };
  }

  /** Make room for at least this many tiles, or go back to the usual number. What was computed before is lost. */
  furnish(tiles = 0): void {
    const { gl, iterator, compositor } = this;
    const { cols, rows } = this.room(Math.max(tiles, this.usual));
    if (cols * rows === this.pyramid.capacity) return;
    this.pyramid.clear();
    deleteTarget(gl, iterator.samples);
    const samples = createTarget(gl, gl.RG32UI, cols * TILE, rows * TILE, gl.NEAREST);
    iterator.samples = samples;
    compositor.samples = samples;
    this.pyramid = new Pyramid(iterator, this.refs, cols, rows);
  }

  /** Match the canvas to its CSS size. */
  resize(): void {
    // Whoever has claimed the engine has set the size, and asks for this again in the end.
    if (this.claimed) return;
    const cssW = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const cssH = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    const dpr = Math.min(QUALITIES[this.quality].maxDpr, window.devicePixelRatio || 1);
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.sceneScale = 0;
    }
    this.camera.resize(cssW, cssH);
    // Never ask for more texels than the atlas can hold.
    const { floor, ceiling } = QUALITIES[this.quality].detail;
    const fit = Math.sqrt((0.5 * this.pyramid.capacity * TILE * TILE) / (w * h));
    this.pyramid.detail = { floor: Math.min(floor, fit / 2), ceiling: Math.max(Math.min(ceiling, fit), Math.min(floor, fit / 2)) };
    this.touch();
  }

  setQuality(q: QualityId): void {
    this.quality = q;
    this.resize();
  }

  setPalette(p: Palette): void {
    this.palette = p;
    this.compositor.setPalette(p);
    this.touch();
  }

  /** Something changed: keep drawing for a moment. */
  touch(): void {
    this.restless = true;
  }

  /** Compute places in advance, so that the camera can jump there without a gap. */
  prepare(places: readonly Place[]): void {
    this.ahead = places;
    this.restless = true;
  }

  /** How much of a prepared place could be shown at once, 0..1. */
  readiness(p: Place, coarser = 0): number {
    return this.pyramid.readiness(this.viewOf(p), coarser);
  }

  /** Cut to another place. The old picture stays on as an echo, to be dissolved by the caller. */
  jump(p: Place): void {
    this.compositor.hold();
    this.look.echo = 1;
    this.lastSurvey = 0;
    this.camera.jump(p);
    this.pyramid.arrive();
    this.ahead = [];
    this.exposure.reset();
    this.stir();
  }

  private viewOf(p: Place): View {
    const { camera } = this;
    return this.renderView({ center: p.center, scale: camera.homeScale + p.zoom, roll: p.roll, w: camera.w, h: camera.h });
  }

  /** The user or the autopilot is moving the camera. */
  stir(): void {
    this.lastMotion = performance.now();
    this.restless = true;
  }

  start(): void {
    this.lastFrame = performance.now();
    requestAnimationFrame(this.loop);
  }

  stop(): void {
    this.stopped = true;
  }

  private fail(error: unknown): void {
    this.stopped = true;
    this.events.failure?.(error instanceof Error ? error.message : String(error));
  }

  private readonly loop = (now: number): void => {
    if (this.stopped) return;
    requestAnimationFrame(this.loop);
    try {
      this.frame(now);
    } catch (error) {
      if (!this.gl.isContextLost()) this.fail(error);
    }
  };

  /** The camera's view in pixels of the internal render target. */
  renderView(v: View): View {
    const k = (this.canvas.width * this.sceneScale) / this.camera.w;
    return { center: v.center, scale: v.scale + Math.log2(k), roll: v.roll, w: v.w * k, h: v.h * k };
  }

  get moving(): boolean {
    return performance.now() - this.lastMotion < 160;
  }

  private frame(now: number): void {
    const elapsed = now - this.lastFrame;
    this.lastFrame = now;
    if (this.lost || this.claimed || elapsed <= 0) return;
    const dt = Math.min(0.1, elapsed / 1000);
    this.fps += (1000 / elapsed - this.fps) * 0.05;
    const { camera, pyramid, iterator, governor, compositor } = this;
    governor.tick(now);

    this.events.frame?.(dt, now);
    camera.update(dt, this.pace);
    if (camera.moving) this.stir();
    const moving = this.moving;
    this.adaptResolution(moving, dt);

    iterator.poll();
    const view = this.renderView(camera.view);
    const k = view.w / camera.w;
    const soon = moving ? this.renderView(camera.predict(0.28)) : view;
    const later = moving ? this.renderView(camera.predict(1.1)) : view;

    let work = 0;
    if (moving || !pyramid.settled || iterator.busy || this.restless) {
      const ahead = this.ahead.map((p) => this.viewOf(p));
      this.provideReferences(now, view, [...ahead, later]);
      pyramid.plan(now, view, soon, later, moving, { x: this.attention.x * k, y: this.attention.y * k }, ahead);
      if (pyramid.starved) this.requestReference(pyramid.starved.center, pyramid.starved.level);
      governor.plan(moving);
      work = governor.iterate(() => iterator.run(governor.budget));
    }

    if (now - this.lastSurvey > (moving ? 90 : 200) && (moving || pyramid.dirty || pyramid.fading)) {
      this.lastSurvey = now;
      this.exposure.measure(pyramid, view);
    }
    const adapting = this.exposure.tick(dt, 0.55);
    compositor.tick(dt);
    if (this.drift !== 0) this.look.phase = (this.look.phase + this.drift * dt) % 1;

    const paint = moving || pyramid.dirty || pyramid.fading || adapting || compositor.animating || this.restless || this.drift !== 0;
    // At rest, a picture that is costly to draw is not redrawn for every new tile.
    const due = moving || now - this.lastPaint > governor.drawMs * 2;
    const painted = paint && due && compositor.ready;
    this.restless = paint && !painted;
    if (painted) {
      this.lastPaint = now;
      governor.draw(() => this.paint(now, view, moving));
    }
    if (painted || work > 0) governor.submit(work, painted);

    // Flights are fast: by the time they fall behind it is too late to slow down.
    const lag = camera.flight ? Math.max(pyramid.lag, pyramid.shortfall(soon)) : pyramid.lag;
    const goal = pyramid.hole > 0.3 ? 0 : Math.min(1, Math.max(camera.flight?.urge ?? 0, 1.35 - lag * 0.62));
    this.pace += (goal - this.pace) * (1 - Math.exp(-dt / (goal < this.pace && camera.flight ? 0.12 : 0.35)));
  }

  /** One round of work on a picture outside of the usual clock. True once nothing is missing. */
  work(view: View, both: boolean, ahead: View | null): boolean {
    const { pyramid, iterator, governor } = this;
    const now = performance.now();
    governor.poll();
    iterator.poll();
    this.provideReferences(now, view, [ahead ?? view]);
    const done = pyramid.demand(now, view, both, ahead);
    if (pyramid.starved) this.requestReference(pyramid.starved.center, pyramid.starved.level);
    if (governor.inFlight < 3) {
      governor.grant(WORK_MS);
      const spent = governor.iterate(() => iterator.run(governor.budget));
      if (spent > 0) governor.submit(spent, false);
    }
    return done;
  }

  /** The look for the present palette and exposure. */
  dress(): Look {
    const { look, exposure, palette } = this;
    look.base = exposure.base;
    look.spread = exposure.spread;
    look.density = exposure.density;
    look.cycles = palette.cycles;
    look.glow = palette.glow;
    look.relief = palette.relief;
    return look;
  }

  paint(now: number, view: View, moving: boolean): void {
    const { compositor, pyramid, canvas } = this;
    const tiles = pyramid.paint(now, view, moving);
    const look = this.dress();
    // As many samples as it takes to do justice to the finest level.
    const density = 2 ** (pyramid.finestLevel(view) - view.scale);
    const full = density <= 1.01 ? 2 : density <= 2.05 ? 3 : density <= 3.05 ? 4 : 5;
    // The widest filters are kept for the finished picture.
    const refining = moving || !pyramid.settled || pyramid.fading;
    const taps = moving && this.governor.drawMs > this.governor.refresh * 0.4 ? 2 : refining ? Math.min(3, full) : full;
    if (taps < full) this.restless = true;
    compositor.draw(tiles, look, view.roll, { taps, width: 1 }, { fbo: null, w: canvas.width, h: canvas.height }, Math.random() * 100);
  }

  /** Lower the internal resolution while moving if drawing alone eats the frame. */
  private adaptResolution(moving: boolean, dt: number): void {
    const { governor } = this;
    if (moving) {
      const share = governor.drawMs / governor.refresh;
      if (share > 0.55) this.strain += dt;
      else if (share < 0.2) this.strain -= dt * 0.2;
      else this.strain *= 0.98;
      if (this.strain > 0.4 && this.motionScale > 0.5) {
        this.motionScale = Math.max(0.5, this.motionScale * 0.8);
        this.strain = 0;
      } else if (this.strain < -0.6 && this.motionScale < 1) {
        this.motionScale = Math.min(1, this.motionScale * 1.25);
        this.strain = 0;
      }
    }
    const still = performance.now() - this.lastMotion > 450;
    const scale = still ? 1 : moving ? this.motionScale : Math.max(this.sceneScale, this.motionScale);
    if (scale !== this.sceneScale) {
      this.sceneScale = scale;
      this.compositor.resize(Math.round(this.canvas.width * scale), Math.round(this.canvas.height * scale));
      this.touch();
    }
  }

  // -------------------------------------------------------------------------
  // Reference orbits
  // -------------------------------------------------------------------------

  private lastRequest = -1e9;

  /** Have an orbit ready before the camera gets to where it is needed. The last view is on the current course. */
  private provideReferences(now: number, view: View, coming: readonly View[]): void {
    const { pyramid, refs, iterator } = this;
    for (const v of coming) {
      const course = v === coming[coming.length - 1];
      const level = (course ? Math.max(pyramid.targetLevel(v), pyramid.finestLevel(view)) : pyramid.targetLevel(v)) + 1;
      if (level <= DIRECT_MAX) continue;
      const radius = Math.min((Math.hypot(v.w, v.h) / 2) * 2 ** (level - v.scale), 7000);
      if (refs.pick(v.center, level, radius, true)) continue;
      // An orbit at the point the camera is heading for serves all the way there.
      const { focus } = this.camera;
      const direct = course && 2 ** (offsetLog2(focus, v.center) + level) + radius <= REACH;
      this.requestReference(direct ? focus : v.center, level, radius);
    }
    let used = false;
    for (const u of iterator.units) {
      const ref = u.job?.spec.reference;
      if (ref && !ref.closed) refs.extend(ref, iterator.demand(ref));
      if (ref) used = true;
    }
    if (used) refs.trim((r) => iterator.units.some((u) => u.job?.spec.reference === r), now);
  }

  private requestReference(center: CPoint, level: number, radius = TILE / 2): void {
    const now = performance.now();
    // One that serves the purpose may be on its way already.
    if (now - this.lastRequest < 120 || this.refs.pick(center, level, radius, true)) return;
    this.lastRequest = now;
    this.refs.request(center, level + 64, 0, 4096);
  }

  // -------------------------------------------------------------------------
  // Sightseeing
  // -------------------------------------------------------------------------

  /** Spots in the current view where the iteration count peaks: the surroundings of minibrots. */
  hotspots(count: number): Hotspot[] {
    const view = this.renderView(this.camera.view);
    const cells: { x: number; y: number; hi: number }[] = [];
    this.pyramid.survey(view, (c) => {
      if (c.solid < 0.5 && c.hi > 0) cells.push({ x: c.x, y: c.y, hi: c.hi });
    });
    cells.sort((a, b) => b.hi - a.hi);
    const short = Math.min(view.w, view.h);
    const out: Hotspot[] = [];
    const e = Math.floor(-view.scale);
    const f = 2 ** (-view.scale - e);
    const cos = Math.cos(view.roll);
    const sin = Math.sin(view.roll);
    for (const c of cells) {
      if (out.length >= count) break;
      // Stay clear of the edges, and spread out.
      if (Math.abs(c.x * cos - c.y * sin) > view.w * 0.42 || Math.abs(c.x * sin + c.y * cos) > view.h * 0.42) continue;
      if (out.some((o) => Math.hypot(o.offset.x / f - c.x, o.offset.y / f - c.y) < short * 0.2)) continue;
      out.push({ offset: { x: c.x * f, y: c.y * f, e }, point: coffset(view.center, c.x * f, c.y * f, e), hi: c.hi });
    }
    return out;
  }

  /** The nucleus whose orbit serves the current view, if there is one. */
  guide(): Guide | null {
    const { camera, refs, pyramid } = this;
    const ref = refs.pick(camera.center, pyramid.targetLevel(this.renderView(camera.view)), 0);
    return ref && ref.period > 0 ? { center: ref.center, period: ref.period } : null;
  }

  /** The current view, described for the exploration service. */
  sky(): Sky {
    const { camera } = this;
    const spots = this.hotspots(8);
    return {
      center: camera.center, radiusLog2: camera.radiusLog2, aspect: camera.w / Math.min(camera.w, camera.h),
      guide: this.guide(), depth: 1000 + 1.3 * Math.max(0, ...spots.map((s) => s.hi)), hints: spots.map((s) => s.offset),
    };
  }

  /** A small copy of the current picture, as a data URL. */
  snapshot(w: number, h: number): string {
    this.paint(performance.now(), this.renderView(this.camera.view), true);
    const copy = document.createElement('canvas');
    copy.width = w;
    copy.height = h;
    const ctx = copy.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    // Fill the frame, cropping whatever sticks out.
    const { width, height } = this.canvas;
    const k = Math.min(width / w, height / h);
    ctx.drawImage(this.canvas, (width - w * k) / 2, (height - h * k) / 2, w * k, h * k, 0, 0, w, h);
    this.touch();
    return copy.toDataURL('image/webp', 0.82);
  }

  /** Read random samples of the finished picture back from the GPU. */
  probe(count: number): Probe[] {
    const { gl, pyramid, iterator } = this;
    const spots = pyramid.sample(this.renderView(this.camera.view), count);
    const texel = new Uint32Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, iterator.samples.fbo);
    const probes = spots.map(({ point, level, x, y }): Probe => {
      gl.readPixels(x, y, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, texel);
      const n = texel[0]!;
      const verdict = n === INTERIOR ? 'interior' : n === OPEN ? 'open' : 'escaped';
      return { point, level, verdict, nu: n + (texel[1]! >>> 20) / 4096, logDE: ((texel[1]! >>> 10) & 1023) / DE_STEP + DE_MIN };
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return probes;
  }

  // -------------------------------------------------------------------------
  // Status
  // -------------------------------------------------------------------------

  /** Numerical strategy in use at the current magnification. */
  get strategy(): Strategy {
    const level = this.pyramid.targetLevel(this.renderView(this.camera.view));
    return level <= DIRECT_MAX ? Strategy.Direct : level <= PERTURBED_MAX ? Strategy.Perturbed : Strategy.Extended;
  }
}
