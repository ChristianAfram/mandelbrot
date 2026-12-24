/**
 * Travel between places, and the log of where the journey has been.
 *
 * Neighbouring places are joined by one continuous flight. Where that would take
 * the camera through dozens of octaves, it falls through the picture instead: the
 * destination is computed while the current view stays live, and once it is ready,
 * the old picture opens up and the new one lies behind it.
 */

import type { Engine } from '../engine';
import type { Autopilot } from '../explore/autopilot';
import { regionOf, type Spot } from '../explore/places';
import { cpoint } from '../math/bigfixed';
import { HOME, type Place } from '../view/camera';

export type Stage = 'idle' | 'flying' | 'preparing' | 'entering';

export interface Entry {
  spot: Spot;
  at: Date;
  /** Small picture as a data URL, once the camera has been there. */
  picture: string | null;
}

/** Longest continuous flight, octaves of perceived motion. */
const LONG_HAUL = 26;
const DISSOLVE_S = 1.5;
/** The last stretch is flown in sight. */
const GLIDE = 1.7;
const LOG_LIMIT = 200;

export class Voyage {
  stage: Stage = 'idle';
  destination: Spot | null = null;
  readonly log: Entry[] = [];
  cursor = -1;
  onChange: (() => void) | null = null;
  onArrival: ((spot: Spot) => void) | null = null;

  private clock = 0;

  constructor(private readonly engine: Engine, private readonly autopilot: Autopilot) {}

  static home(engine: Engine): Spot {
    const { camera } = engine;
    return {
      name: 'The Mandelbrot set', center: cpoint(HOME.re, HOME.im, 128),
      radiusLog2: Math.log2(Math.min(camera.w, camera.h) / 2) - camera.homeScale, roll: 0, guide: null,
    };
  }

  private place(s: Spot, back = 0): Place {
    return { center: s.center, zoom: this.engine.camera.zoomForRadius(s.radiusLog2) - back, roll: s.roll };
  }

  /** The place of the log that is in view, if the camera is still at it. */
  get known(): Spot | null {
    const entry = this.log[this.cursor];
    return entry && this.near(entry.spot, 0.5) ? entry.spot : null;
  }

  /** The current view as a spot. */
  here(name?: string): Spot {
    const { center, radiusLog2, roll } = this.engine.camera;
    const { known } = this;
    return {
      name: name ?? known?.name ?? regionOf(center, radiusLog2), center, radiusLog2, roll, guide: this.engine.guide(),
      ...(known?.path && { path: known.path }),
    };
  }

  /** The camera has not left a spot by more than some octaves or a screen. */
  private near(s: Spot, octaves: number): boolean {
    const { camera } = this.engine;
    if (Math.abs(camera.radiusLog2 - s.radiusLog2) > octaves) return false;
    const { x, y } = camera.locate(s.center);
    return Math.abs(x) < camera.w * 0.4 && Math.abs(y) < camera.h * 0.4;
  }

  /** The camera is at an entry of the log right now. */
  attends(e: Entry): boolean {
    return this.stage === 'idle' && this.near(e.spot, 1);
  }

  /** Enter the current view in the log, unless it is there already. */
  note(name?: string): void {
    const entry = this.log[this.cursor];
    if (entry && this.near(entry.spot, 2)) return;
    this.append(this.here(name));
  }

  private append(spot: Spot): void {
    this.log.length = this.cursor + 1;
    this.log.push({ spot, at: new Date(), picture: null });
    if (this.log.length > LOG_LIMIT) this.log.shift();
    this.cursor = this.log.length - 1;
    this.onChange?.();
  }

  go(spot: Spot): void {
    this.note();
    this.append(spot);
    this.travel(spot);
  }

  get canGoBack(): boolean {
    return this.cursor > 0 || (this.cursor === 0 && !this.near(this.log[0]!.spot, 2));
  }

  get canGoForward(): boolean {
    return this.cursor < this.log.length - 1;
  }

  back(): void {
    if (!this.canGoBack) return;
    // From somewhere off the log, the first step back leads to its latest entry.
    const strayed = this.stage === 'idle' && !this.near(this.log[this.cursor]!.spot, 2);
    if (strayed && this.canGoForward) this.moveTo(this.cursor);
    else {
      if (strayed) this.note();
      this.moveTo(this.cursor - 1);
    }
  }

  forward(): void {
    if (this.canGoForward) this.moveTo(this.cursor + 1);
  }

  /** Return to an entry of the log. */
  moveTo(index: number): void {
    const entry = this.log[index];
    if (!entry) return;
    this.cursor = index;
    this.travel(entry.spot);
    this.onChange?.();
  }

  private travel(spot: Spot): void {
    const { engine, autopilot } = this;
    const { camera } = engine;
    autopilot.stop();
    autopilot.forget();
    this.cancel();
    this.destination = spot;
    this.clock = 0;
    const place = this.place(spot);
    const route = camera.route(place);
    if (route.length <= LONG_HAUL) {
      this.stage = 'flying';
      camera.fly(route);
    } else {
      this.stage = 'preparing';
      camera.halt();
      engine.prepare([this.place(spot, GLIDE), place]);
    }
  }

  /** The user takes over. Returns true if there was anything to take over from. */
  interrupt(): boolean {
    if (this.stage === 'idle') return false;
    this.cancel();
    return true;
  }

  private cancel(): void {
    if (this.stage === 'preparing') this.engine.prepare([]);
    this.stage = 'idle';
    this.destination = null;
    this.engine.touch();
  }

  update(dt: number, now: number): void {
    const { engine, destination: spot } = this;
    const { camera, look } = engine;
    if (look.echo > 0) {
      look.echo = Math.max(0, look.echo - dt / DISSOLVE_S);
      engine.touch();
    }
    if (!spot || this.stage === 'idle') return;
    if (spot.guide) engine.refs.hold(spot.guide.center, spot.guide.period, now);
    this.clock += dt;
    switch (this.stage) {
      case 'flying':
        if (!camera.flight) this.arrive(spot);
        break;
      case 'preparing': {
        const from = this.place(spot, GLIDE);
        // Wait for the full picture, but not for long.
        const sharp = engine.readiness(from) >= 0.97;
        const rough = this.clock > 1.5 && engine.readiness(from, 3) >= 1 && engine.readiness(from) > 1.3 - this.clock * 0.2;
        if (!sharp && !rough) break;
        this.stage = 'entering';
        engine.jump(from);
        camera.fly(camera.route(this.place(spot)));
        break;
      }
      case 'entering':
        if (!camera.flight) this.arrive(spot);
        break;
    }
  }

  private arrive(spot: Spot): void {
    this.stage = 'idle';
    this.destination = null;
    if (spot.path) this.autopilot.adopt(spot.path);
    this.onArrival?.(spot);
  }
}
