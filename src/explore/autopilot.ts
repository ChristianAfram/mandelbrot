/**
 * The autopilot flies dives that never end.
 *
 * It keeps a path of legs, each heading for the nucleus of a minibrot, and always
 * has the next one planned — orbit included — before the camera needs it. Which
 * leg is current follows from the depth alone, so the same path can be flown in
 * either direction and reversed at any moment.
 */

import type { Engine } from '../engine';
import { cpoint } from '../math/bigfixed';
import { HOME } from '../view/camera';
import type { Pending } from '../worker/client';
import { arrivalLog2, choose, ORIGIN, randomizer, type Leg, type Nucleus, type Station } from './planner';
import type { Sky } from './service';

export type Phase = 'off' | 'seeking' | 'falling' | 'arriving' | 'rising';

const HOME_POINT = cpoint(HOME.re, HOME.im, 128);
/** Worker time that a single orbit may take, ms. */
const DEAR = 5000;

export class Autopilot {
  /** Octaves per second. */
  speed = 0.7;
  direction: 1 | -1 = 1;
  phase: Phase = 'off';
  /** Slow camera roll and drift. */
  sway = true;
  readonly path: Leg[] = [];
  /** Called when a dive to a single target has arrived. */
  onArrival: ((nucleus: Nucleus) => void) | null = null;

  /** Ends at the minibrot of the last leg instead of going on for ever. */
  private finite = false;
  private seed = 1;
  private pending: Pending<Leg | null> | null = null;
  private failures = 0;
  private time = 0;
  /** When the view was last searched for something to head for. */
  private looked = 0;
  private spin = 1;
  private index = -1;

  constructor(private readonly engine: Engine) {}

  get active(): boolean {
    return this.phase !== 'off';
  }

  /** The leg being flown. */
  get leg(): Leg | null {
    return this.active ? this.path[this.index] ?? null : null;
  }

  /** Octaves left to the minibrot ahead. */
  get remaining(): number {
    const { leg } = this;
    return leg ? Math.max(0, this.engine.camera.radiusLog2 - arrivalLog2(leg.nucleus)) : 0;
  }

  /** How much of the current leg has been flown, 0..1. The camera may turn off before the end. */
  get progress(): number {
    const { leg } = this;
    if (!leg) return 0;
    const next = this.path[this.index + 1];
    const end = next ? Math.max(Autopilot.turn(next), arrivalLog2(leg.nucleus)) : arrivalLog2(leg.nucleus);
    const start = Autopilot.turn(leg);
    return Math.min(1, Math.max(0, (start - this.engine.camera.radiusLog2) / Math.max(1e-6, start - end)));
  }

  /** Start, or resume, an endless dive from wherever the camera is. */
  start(seed = Math.floor(Math.random() * 2 ** 31)): void {
    const { camera } = this.engine;
    this.direction = 1;
    this.finite = false;
    this.failures = 0;
    if (!this.onPath()) {
      this.forget();
      this.seed = seed;
    }
    camera.release();
    this.phase = 'seeking';
    this.index = -1;
  }

  /** Fly to one minibrot and stop there. */
  descendTo(nucleus: Nucleus): void {
    this.forget();
    this.engine.camera.release();
    this.path.push({ nucleus, departLog2: this.engine.camera.radiusLog2 + 1, fromCopy: false, gateway: null });
    this.direction = 1;
    this.finite = true;
    this.phase = 'falling';
    this.index = -1;
  }

  /** Adopt a path that leads to the current place, so that a dive can go on from it. */
  adopt(path: readonly Leg[]): void {
    this.forget();
    this.path.push(...path);
  }

  stop(): void {
    if (!this.active) return;
    this.phase = 'off';
    const { camera } = this.engine;
    camera.drive = 0;
    camera.rollDrive = 0;
    camera.release();
    this.pending?.cancel();
    this.pending = null;
  }

  /** Turn round at once, or climb out if nothing is going on. */
  reverse(): void {
    if (this.active) {
      this.direction = this.direction > 0 ? -1 : 1;
      this.phase = this.direction > 0 ? 'falling' : 'rising';
      return;
    }
    if (!this.onPath()) this.forget();
    this.engine.camera.release();
    this.direction = -1;
    this.finite = false;
    this.phase = 'rising';
    this.index = -1;
  }

  /** Drop the path, e.g. because the user went somewhere else. */
  forget(): void {
    this.path.length = 0;
    this.index = -1;
    this.pending?.cancel();
    this.pending = null;
  }

  /** The camera is still where the path leads. */
  private onPath(): boolean {
    const leg = this.path[this.at(this.engine.camera.radiusLog2)];
    if (!leg) return false;
    const { x, y } = this.engine.camera.locate(leg.nucleus.center);
    const { w, h } = this.engine.camera;
    return Math.abs(x) < w * 0.7 && Math.abs(y) < h * 0.7 && this.engine.camera.radiusLog2 > arrivalLog2(leg.nucleus) - 0.5;
  }

  /** Radius at which the camera turns onto a leg. */
  private static turn(leg: Leg): number {
    // Copies of the set are approached ever more slowly; leave just before the end.
    return leg.departLog2 + (leg.fromCopy ? 0.35 : 0);
  }

  private at(radius: number): number {
    let i = this.path.length - 1;
    while (i >= 0 && Autopilot.turn(this.path[i]!) < radius) i--;
    return i;
  }

  update(dt: number, now: number): void {
    if (!this.active) return;
    const { camera } = this.engine;
    if (camera.flight) return;
    this.time += dt;
    const radius = camera.radiusLog2;
    const i = this.at(radius);
    if (i !== this.index) {
      if (i > this.index && i > 0) this.spin = -this.spin;
      this.index = i;
    }
    const leg = this.path[i] ?? null;
    for (const l of [leg, this.path[i + 1]]) {
      if (l) this.engine.refs.hold(l.nucleus.center, l.nucleus.period, now);
    }
    camera.rollDrive = this.sway ? 0.024 * this.spin * Math.min(1.6, 0.5 + this.speed) : 0;
    if (this.direction > 0) this.fall(leg, i, radius);
    else this.rise(leg, radius);
    this.look();
  }

  private fall(leg: Leg | null, i: number, radius: number): void {
    const { camera } = this.engine;
    if (!this.finite && this.path.length - 1 - i < 2) this.plan(i, radius);
    if (!leg) {
      this.phase = 'seeking';
      const next = this.path[0];
      if (next) camera.target = next.nucleus.center;
      else if (!camera.target || this.time - this.looked > 1.4) {
        // Do something sensible at once: head for the busiest part of the picture.
        this.looked = this.time;
        camera.target = this.engine.hotspots(1)[0]?.point ?? camera.target;
      }
      camera.steerRate = 0.6;
      camera.drive = this.speed * (next ? 0.7 : 0.4);
      return;
    }
    const { x, y } = camera.locate(leg.nucleus.center);
    if (Math.hypot(x, y) > 5 * (camera.w + camera.h)) {
      // The camera has been carried away from the course. Set a new one from here.
      this.forget();
      return;
    }
    if (camera.target !== leg.nucleus.center) camera.target = leg.nucleus.center;
    camera.steerRate = 0.42 + 0.35 * Math.min(1.5, this.speed);
    const next = this.path[i + 1];
    // Slow down in front of a copy of the set, and when the plan is late.
    const end = next && !next.fromCopy ? -Infinity : arrivalLog2(leg.nucleus);
    const gap = radius - end;
    const approach = Math.min(1, Math.max(0, gap) / 2.6) + 0.015;
    const departure = Math.min(1, 0.3 + (Autopilot.turn(leg) - radius) * 0.5);
    camera.drive = this.speed * Math.min(approach, Math.max(0.3, departure));
    this.phase = gap < 3 ? 'arriving' : 'falling';
    if (this.finite && gap < 0.12) {
      this.stop();
      this.onArrival?.(leg.nucleus);
    }
  }

  private rise(leg: Leg | null, radius: number): void {
    const { camera } = this.engine;
    this.phase = 'rising';
    camera.steerRate = 0.8;
    camera.target = leg ? leg.nucleus.center : camera.zoom < 5 ? HOME_POINT : null;
    camera.drive = -this.speed * 1.4 * Math.min(1, camera.zoom / 2 + 0.05);
    if (camera.zoom < 0.02 || radius > 1.4) this.stop();
  }

  /** Let the point of aim wander a little, as if someone were holding the camera. */
  private look(): void {
    const { camera, attention } = this.engine;
    const a = this.sway ? 0.085 * Math.min(camera.w, camera.h) : 0;
    camera.aimX = a * Math.sin(this.time * 0.093) * 1.3;
    camera.aimY = a * Math.sin(this.time * 0.067 + 1.1);
    if (camera.target) {
      const { x, y } = camera.locate(camera.target);
      attention.x = Math.max(-camera.w / 2, Math.min(camera.w / 2, x));
      attention.y = Math.max(-camera.h / 2, Math.min(camera.h / 2, y));
    }
  }

  /** Have the worker plan the leg after the last one known. */
  private plan(current: number, radius: number): void {
    if (this.pending) return;
    if (this.failures > 4) {
      // A dead end, which is rare. Take back the last turn, or look around afresh.
      this.failures = 1;
      if (this.path.length - 1 > current) this.path.pop();
      else this.forget();
    }
    const { engine } = this;
    const last = this.path[this.path.length - 1];
    const seed = (this.seed + this.path.length * 7919 + this.failures * 104729) >>> 0;
    const budgetMs = Math.min(DEAR, 6000 / Math.max(0.3, this.speed));
    const recent = this.path.flatMap((l) => (l.gateway ? [l.gateway] : [])).slice(-6);
    let from: Station | Sky;
    if (last) {
      // If the camera is already on that leg, look further down than it has got.
      const flying = this.path.length - 1 === current;
      from = {
        nucleus: last.nucleus,
        fromLog2: flying ? Math.min(last.departLog2, radius - 2.5 * Math.max(1, this.speed)) : last.departLog2,
        onward: this.failures > 1 ? 'visit' : choose(this.path, randomizer(seed)),
      };
    } else if (radius > -0.6) {
      from = { nucleus: ORIGIN, fromLog2: arrivalLog2(ORIGIN), onward: 'enter' };
    } else from = engine.sky();
    const call = engine.compute.call('leg', { from, seed, recent, budgetMs }, 6);
    this.pending = call;
    call.promise.then((leg) => {
      if (this.pending !== call) return;
      this.pending = null;
      if (!leg) {
        this.failures++;
        // Nothing to dive into around here: back out a little and look again.
        if (!last && this.failures > 1) this.engine.camera.nudge(-2.5);
        return;
      }
      this.failures = 0;
      // The sky is the limit for an arbitrary start; begin turning right away.
      this.path.push(last ? leg : { ...leg, departLog2: Math.max(leg.departLog2, engine.camera.radiusLog2) });
      engine.refs.hold(leg.nucleus.center, leg.nucleus.period, performance.now());
    }, () => {
      // Either cancelled, then another call is pending or none, or something went wrong.
      if (this.pending !== call) return;
      this.pending = null;
      this.failures++;
    });
  }
}
