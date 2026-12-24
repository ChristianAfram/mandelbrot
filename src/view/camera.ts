/**
 * The camera. Its position is an arbitrary-precision point, its scale a base-2
 * logarithm, so neither has a limit. All motion is expressed in screen pixels
 * and octaves, which feel the same at 1× and at 10^1000×.
 */

import {
  bigFromFloatExp, bigToFloatExp, cpoint, crescale, csub, precisionFor, type CPoint,
} from '../math/bigfixed';
import { feMul, feNormalize, feToNumber, type FloatExp } from '../math/floatexp';
import { Flight } from './flight';

/** The part of the plane that the home view must show. */
export const HOME = { re: -0.62, im: 0, width: 3.5, height: 2.7 };

export interface View {
  center: CPoint;
  /** log2 of pixels per unit length. */
  scale: number;
  /** Camera roll in radians, counter-clockwise. */
  roll: number;
  /** Viewport in pixels. */
  w: number;
  h: number;
}

export interface Place {
  center: CPoint;
  /** Octaves of magnification relative to the home view. */
  zoom: number;
  roll: number;
}

const ease = (dt: number, tau: number): number => 1 - Math.exp(-dt / tau);

export class Camera {
  center: CPoint = cpoint(HOME.re, HOME.im, 128);
  zoom = 0;
  roll = 0;
  w = 1;
  h = 1;

  /** Commanded zoom speed (octaves/s); the actual speed follows smoothly. */
  drive = 0;
  zoomSpeed = 0;
  /** Commanded pan speed in px/s, y up. */
  panDriveX = 0;
  panDriveY = 0;
  /** Commanded roll speed in rad/s. */
  rollDrive = 0;
  rollSpeed = 0;
  /** Screen position (px from the centre, y up) that stays fixed while driving. */
  anchorX = 0;
  anchorY = 0;

  /** Point the camera is steering towards, if any, and where on screen it should come to rest. */
  target: CPoint | null = null;
  aimX = 0;
  aimY = 0;
  /** Eagerness of the steering, 1/s. */
  steerRate = 1.15;
  flight: Flight | null = null;

  private panX = 0;
  private panY = 0;
  /** How far a hand has dragged the picture since the last update, and its speed, px/s. It only serves to look ahead. */
  private pulledX = 0;
  private pulledY = 0;
  private pullX = 0;
  private pullY = 0;
  /** Unspent wheel zoom and its anchor. */
  private owed = 0;
  private owedX = 0;
  private owedY = 0;
  /** Velocity of the target on screen while steering, px/s. */
  private steerX = 0;
  private steerY = 0;

  resize(w: number, h: number): void {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
  }

  /** log2 px per unit at zoom 0. */
  get homeScale(): number {
    return Math.log2(Math.min(this.w / HOME.width, this.h / HOME.height));
  }

  get scale(): number {
    return this.homeScale + this.zoom;
  }

  get view(): View {
    return { center: this.center, scale: this.scale, roll: this.roll, w: this.w, h: this.h };
  }

  get place(): Place {
    return { center: this.center, zoom: this.zoom, roll: this.roll };
  }

  /** True while anything moves on its own. */
  get moving(): boolean {
    return this.flight !== null || Math.abs(this.zoomSpeed) > 1e-3 || Math.abs(this.owed) > 1e-3
      || Math.abs(this.panX) + Math.abs(this.panY) > 0.5 || Math.abs(this.rollSpeed) > 1e-4;
  }

  /** Net zoom speed including pending wheel motion, octaves/s. */
  get rate(): number {
    return this.flight ? this.flight.rate : this.zoomSpeed + this.owed / 0.12;
  }

  /** Screen offset (px, y up) → plane offset, as a float with exponent. */
  private toPlane(x: number, y: number, scale: number): [FloatExp, FloatExp] {
    const c = Math.cos(this.roll);
    const s = Math.sin(this.roll);
    const e = Math.floor(-scale);
    const f = 2 ** (-scale - e);
    return [feNormalize((x * c + y * s) * f, e), feNormalize((y * c - x * s) * f, e)];
  }

  /** Plane point under a screen offset (px from centre, y up). */
  pointAt(x: number, y: number): CPoint {
    const [dx, dy] = this.toPlane(x, y, this.scale);
    const { re, im, prec } = this.center;
    return { re: re + bigFromFloatExp(dx, prec), im: im + bigFromFloatExp(dy, prec), prec };
  }

  /** log2 of half the shorter side of the view, in plane units. */
  get radiusLog2(): number {
    return Math.log2(Math.min(this.w, this.h) / 2) - this.scale;
  }

  /** The zoom at which radiusLog2 takes the given value. */
  zoomForRadius(radiusLog2: number): number {
    return Math.log2(Math.min(this.w, this.h) / 2) - radiusLog2 - this.homeScale;
  }

  /** The plane point that the current motion leaves in place, or is heading for. */
  get focus(): CPoint {
    if (this.flight) return this.flight.destination;
    if (this.target) return this.target;
    if (Math.abs(this.owed) > 1e-3) return this.pointAt(this.owedX, this.owedY);
    if (this.zoomSpeed > 0) return this.pointAt(this.anchorX, this.anchorY);
    return this.center;
  }

  /** Screen offset of a plane point; may be astronomically large. */
  locate(p: CPoint): { x: number; y: number } {
    const d = csub(p, this.center);
    const k = this.scale;
    const e = Math.floor(k);
    const up = feNormalize(2 ** (k - e), e);
    const x = feToNumber(feMul(bigToFloatExp(d.re, d.prec), up));
    const y = feToNumber(feMul(bigToFloatExp(d.im, d.prec), up));
    const c = Math.cos(this.roll);
    const s = Math.sin(this.roll);
    return { x: x * c - y * s, y: x * s + y * c };
  }

  private shift(x: number, y: number, scale: number, sign: 1 | -1): void {
    const [dx, dy] = this.toPlane(x, y, scale);
    const { re, im, prec } = this.center;
    const a = bigFromFloatExp(dx, prec);
    const b = bigFromFloatExp(dy, prec);
    this.center = sign > 0 ? { re: re + a, im: im + b, prec } : { re: re - a, im: im - b, prec };
  }

  private ensurePrecision(): void {
    const need = precisionFor(this.scale + 32);
    // Grow eagerly, shrink lazily: digits are kept until far out again.
    if (this.center.prec < need || this.center.prec > need + 512) this.center = crescale(this.center, need);
  }

  /** Zoom by dz octaves keeping the given screen position fixed. */
  zoomAt(dz: number, x: number, y: number): void {
    const next = Math.max(-1, this.zoom + dz);
    if (next === this.zoom) return;
    this.ensurePrecision();
    this.shift(x, y, this.scale, 1);
    this.zoom = next;
    this.ensurePrecision();
    this.shift(x, y, this.scale, -1);
  }

  /** Turn the camera about the given screen position. */
  turn(angle: number, x: number, y: number): void {
    this.shift(x, y, this.scale, 1);
    this.roll += angle;
    this.shift(x, y, this.scale, -1);
  }

  /** Smooth, additive zoom request (wheel, buttons). */
  nudge(octaves: number, x = 0, y = 0): void {
    this.release();
    this.owed += octaves;
    this.owedX = x;
    this.owedY = y;
  }

  /** Move the image by a screen delta (px, y up). */
  drag(dx: number, dy: number): void {
    this.release();
    this.panX = 0;
    this.panY = 0;
    this.pulledX += dx;
    this.pulledY += dy;
    this.shift(dx, dy, this.scale, -1);
  }

  /** Continue a drag with inertia, px/s. */
  fling(vx: number, vy: number): void {
    this.panX = vx;
    this.panY = vy;
    this.pullX = this.pulledX = 0;
    this.pullY = this.pulledY = 0;
  }

  /** Give up steering and flights; manual control takes over. */
  release(): void {
    this.target = null;
    this.flight = null;
    this.aimX = 0;
    this.aimY = 0;
    this.steerX = 0;
    this.steerY = 0;
  }

  /** Stop every motion at once. */
  halt(): void {
    this.release();
    this.drive = 0;
    this.zoomSpeed = 0;
    this.owed = 0;
    this.panX = 0;
    this.panY = 0;
    this.panDriveX = 0;
    this.panDriveY = 0;
    this.rollDrive = 0;
    this.rollSpeed = 0;
  }

  jump(p: Place): void {
    this.halt();
    this.center = p.center;
    this.zoom = p.zoom;
    this.roll = p.roll;
    this.ensurePrecision();
  }

  /** The way to another place. */
  route(to: Place): Flight {
    return new Flight(this.place, to, Math.log2(Math.max(this.w, this.h)) - this.homeScale);
  }

  fly(route: Flight): void {
    this.halt();
    this.flight = route;
  }

  /** @param pace 0..1, throttles autonomous motion when rendering cannot keep up. */
  update(dt: number, pace: number): void {
    if (dt > 0) {
      const k = ease(dt, 0.05);
      this.pullX += (this.pulledX / dt - this.pullX) * k;
      this.pullY += (this.pulledY / dt - this.pullY) * k;
      this.pulledX = this.pulledY = 0;
    }
    if (this.flight) {
      const p = this.flight.advance(dt, Math.max(0.02, pace));
      this.center = p.center;
      this.zoom = p.zoom;
      this.roll = p.roll;
      this.ensurePrecision();
      if (this.flight.done) this.flight = null;
      return;
    }

    this.zoomSpeed += (this.drive * pace - this.zoomSpeed) * ease(dt, 0.16);
    if (this.drive === 0 && Math.abs(this.zoomSpeed) < 1e-3) this.zoomSpeed = 0;
    this.rollSpeed += (this.rollDrive - this.rollSpeed) * ease(dt, 0.5);
    if (this.rollDrive === 0 && Math.abs(this.rollSpeed) < 1e-5) this.rollSpeed = 0;
    this.roll += this.rollSpeed * dt;

    if (this.owed !== 0) {
      const d = Math.abs(this.owed) < 1e-3 ? this.owed : this.owed * ease(dt, 0.12);
      this.owed -= d;
      this.zoomAt(d, this.owedX, this.owedY);
    }

    if (this.target) {
      this.steer(dt);
    } else if (this.zoomSpeed !== 0) {
      this.zoomAt(this.zoomSpeed * dt, this.anchorX, this.anchorY);
    }

    // Keys push with a commanded speed, a fling decays.
    const driven = this.panDriveX !== 0 || this.panDriveY !== 0;
    const k = ease(dt, driven ? 0.12 : 0.32);
    this.panX += (this.panDriveX - this.panX) * k;
    this.panY += (this.panDriveY - this.panY) * k;
    if (!driven && Math.abs(this.panX) + Math.abs(this.panY) < 2) this.panX = this.panY = 0;
    if (this.panX !== 0 || this.panY !== 0) this.shift(this.panX * dt, this.panY * dt, this.scale, -1);
    this.ensurePrecision();
  }

  /**
   * Critically damped pull of the target towards the centre of the screen, on top
   * of a zoom about the target. The offset is measured from the exact points each
   * frame, so no error accumulates however long the descent lasts.
   */
  private steer(dt: number): void {
    const target = this.target!;
    let { x, y } = this.locate(target);
    const reach = Math.hypot(this.w, this.h);
    const dist = Math.hypot(x, y);
    if (!(dist < reach * 64)) {
      // Too far to steer to; the owner should have used a flight.
      this.target = null;
      return;
    }
    const omega = this.steerRate;
    this.steerX += (omega * omega * (this.aimX - x) - 2 * omega * this.steerX) * dt;
    this.steerY += (omega * omega * (this.aimY - y) - 2 * omega * this.steerY) * dt;
    x += this.steerX * dt;
    y += this.steerY * dt;
    this.zoom = Math.max(-1, this.zoom + this.zoomSpeed * dt);
    this.center = crescale(target, Math.max(precisionFor(this.scale + 32), this.center.prec));
    this.shift(x, y, this.scale, -1);
  }

  /** Where the view will be in `lead` seconds if nothing changes. */
  predict(lead: number): View {
    if (this.flight) {
      const p = this.flight.peek(lead);
      return { center: p.center, scale: this.homeScale + p.zoom, roll: p.roll, w: this.w, h: this.h };
    }
    const dz = this.zoomSpeed * lead + this.owed;
    const scale = this.scale + Math.max(dz, -1 - this.zoom);
    let center = this.center;
    if (this.target) {
      const { x, y } = this.locate(this.target);
      const q = this.steerRate * lead;
      const left = Math.exp(-q) * (1 + q);
      const [dx, dy] = this.toPlane(this.aimX + (x - this.aimX) * left, this.aimY + (y - this.aimY) * left, scale);
      const t = crescale(this.target, Math.max(this.center.prec, precisionFor(scale + 32)));
      center = { re: t.re - bigFromFloatExp(dx, t.prec), im: t.im - bigFromFloatExp(dy, t.prec), prec: t.prec };
    } else {
      const wheel = Math.abs(this.owed) > Math.abs(this.zoomSpeed * lead);
      const ax = wheel ? this.owedX : this.anchorX;
      const ay = wheel ? this.owedY : this.anchorY;
      const c = crescale(this.center, Math.max(this.center.prec, precisionFor(scale + 32)));
      const vx = this.panX + this.pullX;
      const vy = this.panY + this.pullY;
      const [x0, y0] = this.toPlane(ax - vx * lead * 0.5, ay - vy * lead * 0.5, this.scale);
      const [x1, y1] = this.toPlane(ax, ay, scale);
      center = {
        re: c.re + bigFromFloatExp(x0, c.prec) - bigFromFloatExp(x1, c.prec),
        im: c.im + bigFromFloatExp(y0, c.prec) - bigFromFloatExp(y1, c.prec),
        prec: c.prec,
      };
    }
    return { center, scale, roll: this.roll, w: this.w, h: this.h };
  }
}
