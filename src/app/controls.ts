/**
 * Hands on the camera: mouse, trackpad, touch and keyboard.
 *
 *   wheel, pinch    zoom about the pointer
 *   press and hold  fall towards the pointer; right button or Shift climbs out
 *   drag            move the picture, with momentum
 *   double-click    glide two octaves closer
 */

import type { Engine } from '../engine';

/** Movement below this many pixels is still a click. */
const SLOP = 5;
const HOLD_MS = 170;
const DOUBLE_MS = 320;
/** Click-and-hold is this much faster than the automatic dive. */
const HOLD_GAIN = 2.4;

interface Finger {
  x: number;
  y: number;
}

export interface ControlHooks {
  /** The user takes the controls away from whatever else moves the camera. */
  take(): void;
  /** Any sign of life, for revealing the interface. */
  stir(): void;
  /** Octaves per second. */
  speed(): number;
}

export class Controls {
  private readonly fingers = new Map<number, Finger>();
  private readonly keys = new Set<string>();
  private trail: { x: number; y: number; t: number }[] = [];
  private mode: 'idle' | 'pressed' | 'drag' | 'hold' | 'pinch' = 'idle';
  private holdTimer = 0;
  private holdSign = 1;
  private lastTap = { t: -1e9, x: 0, y: 0 };
  private span = { d: 1, a: 0, x: 0, y: 0 };
  private gesture = 1;

  constructor(
    private readonly surface: HTMLElement,
    private readonly engine: Engine,
    private readonly hooks: ControlHooks,
  ) {
    const on = <K extends keyof HTMLElementEventMap>(type: K, f: (e: HTMLElementEventMap[K]) => void, passive = false): void =>
      surface.addEventListener(type, f, { passive });
    on('pointerdown', (e) => this.down(e));
    on('pointermove', (e) => this.move(e));
    on('pointerup', (e) => this.up(e, false));
    on('pointercancel', (e) => this.up(e, true));
    on('wheel', (e) => this.wheel(e));
    on('contextmenu', (e) => e.preventDefault());
    // Safari reports trackpad pinches as gestures of its own.
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      surface.addEventListener(type, (e) => this.safariPinch(e as Event & { scale: number; clientX: number; clientY: number }), { passive: false });
    }
    window.addEventListener('blur', () => this.letGo());
  }

  /** Screen position in the camera's coordinates: from the centre, y up. */
  private at(e: { clientX: number; clientY: number }): Finger {
    const r = this.surface.getBoundingClientRect();
    return { x: e.clientX - r.left - r.width / 2, y: r.top + r.height / 2 - e.clientY };
  }

  private attend(p: Finger): void {
    this.engine.attention.x = p.x;
    this.engine.attention.y = p.y;
    this.engine.stir();
  }

  private down(e: PointerEvent): void {
    this.hooks.stir();
    if (e.pointerType === 'mouse' && e.button > 2) return;
    this.surface.setPointerCapture(e.pointerId);
    const p = this.at(e);
    this.fingers.set(e.pointerId, p);
    if (this.fingers.size === 2) {
      this.endHold();
      this.hooks.take();
      this.mode = 'pinch';
      this.span = this.measure();
      return;
    }
    if (this.fingers.size > 2) return;
    this.mode = 'pressed';
    // Touching the picture stops it from sliding on.
    this.engine.camera.fling(0, 0);
    this.holdSign = e.button === 2 || e.shiftKey || e.altKey ? -1 : 1;
    this.trail = [{ ...p, t: e.timeStamp }];
    this.holdTimer = window.setTimeout(() => this.hold(p), HOLD_MS);
  }

  private hold(p: Finger): void {
    if (this.mode !== 'pressed') return;
    this.hooks.take();
    this.mode = 'hold';
    this.surface.dataset.hold = this.holdSign > 0 ? 'in' : 'out';
    const { camera } = this.engine;
    camera.halt();
    camera.anchorX = p.x;
    camera.anchorY = p.y;
    camera.drive = this.holdSign * this.hooks.speed() * HOLD_GAIN;
    this.attend(p);
  }

  private endHold(): void {
    window.clearTimeout(this.holdTimer);
    if (this.mode === 'hold') this.engine.camera.drive = 0;
    delete this.surface.dataset.hold;
  }

  private move(e: PointerEvent): void {
    const p = this.at(e);
    const last = this.fingers.get(e.pointerId);
    if (!last) {
      if (e.movementX !== 0 || e.movementY !== 0) this.hooks.stir();
      return;
    }
    this.hooks.stir();
    this.fingers.set(e.pointerId, p);
    const { camera } = this.engine;
    switch (this.mode) {
      case 'pressed': {
        const start = this.trail[0]!;
        const slop = e.pointerType === 'mouse' ? SLOP : SLOP * 2;
        if (Math.hypot(p.x - start.x, p.y - start.y) < slop) break;
        window.clearTimeout(this.holdTimer);
        this.hooks.take();
        camera.halt();
        this.mode = 'drag';
        this.surface.dataset.drag = '';
        camera.drag(p.x - start.x, p.y - start.y);
        this.engine.stir();
        break;
      }
      case 'drag':
        camera.drag(p.x - last.x, p.y - last.y);
        this.trail.push({ ...p, t: e.timeStamp });
        while (this.trail.length > 2 && e.timeStamp - this.trail[0]!.t > 90) this.trail.shift();
        this.engine.stir();
        break;
      case 'hold':
        // The point under the pointer is the one to fall towards.
        camera.anchorX = p.x;
        camera.anchorY = p.y;
        this.attend(p);
        break;
      case 'pinch': {
        const now = this.measure();
        camera.drag(now.x - this.span.x, now.y - this.span.y);
        camera.zoomAt(Math.log2(now.d / this.span.d), now.x, now.y);
        const twist = now.a - this.span.a;
        camera.turn(twist - Math.round(twist / (2 * Math.PI)) * 2 * Math.PI, now.x, now.y);
        this.span = now;
        this.attend(now);
        break;
      }
    }
  }

  private up(e: PointerEvent, cancelled: boolean): void {
    if (!this.fingers.delete(e.pointerId)) return;
    const { camera } = this.engine;
    const p = this.at(e);
    if (this.mode === 'pinch') {
      if (this.fingers.size === 1) {
        // One finger stays down: go on dragging with it.
        this.mode = 'drag';
        this.trail = [];
      } else if (this.fingers.size === 0) this.mode = 'idle';
      return;
    }
    if (this.fingers.size > 0) return;
    this.endHold();
    delete this.surface.dataset.drag;
    if (this.mode === 'drag' && !cancelled && this.trail.length > 1) {
      const a = this.trail[0]!;
      const b = this.trail[this.trail.length - 1]!;
      const dt = (e.timeStamp - a.t) / 1000;
      if (dt > 0.01 && e.timeStamp - b.t < 60) camera.fling((b.x - a.x) / dt, (b.y - a.y) / dt);
    } else if (this.mode === 'pressed' && !cancelled) {
      const { t, x, y } = this.lastTap;
      if (e.timeStamp - t < DOUBLE_MS && Math.hypot(p.x - x, p.y - y) < 24) {
        this.hooks.take();
        camera.nudge(2 * this.holdSign, p.x, p.y);
        this.attend(p);
        this.lastTap.t = -1e9;
      } else this.lastTap = { t: e.timeStamp, ...p };
    }
    this.mode = 'idle';
    this.engine.stir();
  }

  private measure(): { d: number; a: number; x: number; y: number } {
    const [a, b] = [...this.fingers.values()] as [Finger, Finger];
    return { d: Math.max(20, Math.hypot(b.x - a.x, b.y - a.y)), a: Math.atan2(b.y - a.y, b.x - a.x), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    this.hooks.stir();
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    // A pinch on a trackpad arrives as a wheel event with Ctrl held, in much smaller steps.
    const gain = e.ctrlKey && Math.abs(e.deltaY) < 50 ? 0.016 : 0.0042;
    const octaves = Math.max(-1.2, Math.min(1.2, -(e.deltaY || e.deltaX) * unit * gain));
    if (octaves === 0) return;
    this.hooks.take();
    const p = this.at(e);
    this.engine.camera.nudge(octaves, p.x, p.y);
    this.attend(p);
  }

  private safariPinch(e: Event & { scale: number; clientX: number; clientY: number }): void {
    e.preventDefault();
    this.hooks.stir();
    if (e.type === 'gesturestart') this.gesture = 1;
    else if (e.type === 'gesturechange') {
      this.hooks.take();
      const p = this.at(e);
      this.engine.camera.zoomAt(Math.log2(e.scale / this.gesture), p.x, p.y);
      this.gesture = e.scale;
      this.attend(p);
    }
  }

  // -------------------------------------------------------------------------
  // Keys that act for as long as they are held down
  // -------------------------------------------------------------------------

  private static readonly HELD: Readonly<Record<string, readonly [pan: number, tilt: number, zoom: number, roll: number]>> = {
    ArrowLeft: [-1, 0, 0, 0], ArrowRight: [1, 0, 0, 0], ArrowUp: [0, 1, 0, 0], ArrowDown: [0, -1, 0, 0],
    KeyA: [-1, 0, 0, 0], KeyD: [1, 0, 0, 0], KeyW: [0, 1, 0, 0], KeyS: [0, -1, 0, 0],
    Equal: [0, 0, 1, 0], NumpadAdd: [0, 0, 1, 0], PageUp: [0, 0, 1, 0], KeyE: [0, 0, 1, 0],
    Minus: [0, 0, -1, 0], NumpadSubtract: [0, 0, -1, 0], PageDown: [0, 0, -1, 0], KeyQ: [0, 0, -1, 0],
    Comma: [0, 0, 0, 1], Period: [0, 0, 0, -1],
  };

  /** Returns true when the key belongs to the camera. */
  key(e: KeyboardEvent, pressed: boolean): boolean {
    if (!(e.code in Controls.HELD)) return false;
    if (pressed ? this.keys.has(e.code) : !this.keys.delete(e.code)) return true;
    if (pressed) {
      this.keys.add(e.code);
      this.hooks.take();
    }
    this.steer(e.shiftKey ? 2.2 : 1);
    return true;
  }

  private steer(boost: number): void {
    const { camera } = this.engine;
    let [x, y, z, r] = [0, 0, 0, 0];
    for (const k of this.keys) {
      const v = Controls.HELD[k]!;
      x += v[0];
      y += v[1];
      z += v[2];
      r += v[3];
    }
    const pan = 0.75 * Math.min(camera.w, camera.h) * boost;
    // The camera moves one way, the picture the other.
    camera.panDriveX = -Math.sign(x) * pan;
    camera.panDriveY = -Math.sign(y) * pan;
    camera.rollDrive = Math.sign(r) * 0.7 * boost;
    if (this.mode !== 'hold') {
      camera.anchorX = 0;
      camera.anchorY = 0;
      camera.drive = Math.sign(z) * this.hooks.speed() * HOLD_GAIN * boost;
    }
    this.engine.attention.x = 0;
    this.engine.attention.y = 0;
    this.engine.stir();
  }

  /** Forget every key and finger, e.g. when the window loses focus. */
  letGo(): void {
    this.endHold();
    this.fingers.clear();
    this.mode = 'idle';
    if (this.keys.size > 0) {
      this.keys.clear();
      this.steer(1);
    }
  }
}
