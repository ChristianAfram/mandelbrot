/**
 * The application: ties engine, autopilot, travel and discovery together and
 * offers everything the user can do as plain methods. Buttons and keys both end up
 * here, so they can never disagree.
 */

import { Engine, type QualityId } from '../engine';
import { Autopilot } from '../explore/autopilot';
import { decimal, describe, parseLocation, restore, store, type Spot, type StoredSpot } from '../explore/places';
import type { Nucleus } from '../explore/planner';
import { Studio } from '../export/studio';
import { PALETTES, type Palette } from '../gpu/palettes';
import { crescale, precisionFor } from '../math/bigfixed';
import { platform } from '../platform';
import { Controls } from './controls';
import { Discovery, THUMB, type Sight } from './discovery';
import { decodeLink, looksLikeLink } from './link';
import { load, save } from './store';
import { Voyage } from './voyage';

export interface Settings {
  palette: string;
  quality: QualityId;
  /** Octaves per second of the automatic dive. */
  speed: number;
  /** Gentle roll and drift of the camera during a dive. */
  sway: boolean;
  /** Colours move slowly through the palette. */
  drift: boolean;
  /** Point out minibrots in the resting view. */
  sights: boolean;
}

export interface Bookmark {
  spot: StoredSpot;
  /** Picture as a data URL. */
  picture: string;
}

/** Outcome of a comparison with brute force. */
export interface Verdict {
  /** Pixels compared, and how many of them disagreed. */
  points: number;
  wrong: number;
  /** Pixels so close to the boundary that they have no definite value at this resolution. */
  undecidable: number;
  /** Largest difference, in iterations. */
  worst: number;
  /** Decimal digits carried by the brute-force computation. */
  digits: number;
  iterations: number;
}

const DEFAULTS: Settings = { palette: PALETTES[0]!.id, quality: 'balanced', speed: 0.7, sway: true, drift: false, sights: true };
export const SPEED = { min: 0.15, max: 4 };

export class App {
  readonly engine: Engine;
  readonly autopilot: Autopilot;
  readonly voyage: Voyage;
  readonly discovery: Discovery;
  readonly controls: Controls;
  readonly studio: Studio;
  readonly settings: Settings = { ...DEFAULTS, ...load<Partial<Settings>>('settings', {}) };
  readonly bookmarks: Bookmark[] = load<Bookmark[]>('bookmarks', []);
  cinema = false;
  /** Time of the last sign of life from the user. */
  stirred = performance.now();

  onChange: (() => void) | null = null;
  onMessage: ((text: string) => void) | null = null;
  /** Null once everything works again. */
  onFailure: ((text: string | null) => void) | null = null;
  onFrame: ((dt: number, now: number) => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.engine = new Engine(canvas, platform.core);
    this.autopilot = new Autopilot(this.engine);
    this.voyage = new Voyage(this.engine, this.autopilot);
    this.discovery = new Discovery(this.engine);
    this.studio = new Studio(this);
    this.controls = new Controls(canvas, this.engine, {
      take: () => this.take(),
      stir: () => this.stir(),
      speed: () => this.settings.speed,
    });
    this.engine.events.failure = (m) => this.onFailure?.(m);
    this.engine.events.frame = (dt, now) => this.frame(dt, now);
    this.autopilot.onArrival = () => {
      this.voyage.note('A copy of the set');
      this.onChange?.();
    };
    this.voyage.onChange = () => {
      this.portray();
      this.onChange?.();
    };
    this.voyage.onArrival = () => this.onChange?.();
    this.apply();
    this.voyage.note();
  }

  private apply(): void {
    const { engine, autopilot, settings } = this;
    engine.setPalette(this.palette);
    engine.setQuality(settings.quality);
    engine.drift = settings.drift ? 0.004 : 0;
    autopilot.speed = settings.speed;
    autopilot.sway = settings.sway && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  set<K extends keyof Settings>(key: K, value: Settings[K]): void {
    this.settings[key] = value;
    save('settings', this.settings);
    this.apply();
    if (key === 'sights' && !value) this.discovery.dismiss();
    this.onChange?.();
  }

  get palette(): Palette {
    return PALETTES.find((p) => p.id === this.settings.palette) ?? PALETTES[0]!;
  }

  /** Attach a picture to the latest entry of the log, provided the camera is there. */
  private portray(): void {
    const entry = this.voyage.log[this.voyage.cursor];
    if (!entry || entry.picture || !this.voyage.attends(entry) || this.engine.pyramid.lag > 1.5) return;
    entry.picture = this.engine.snapshot(THUMB.w, THUMB.h);
  }

  private lastPhase = '';
  private restedSince = 0;
  private logged = 0;
  private lastCopy: Nucleus | null = null;

  private frame(dt: number, now: number): void {
    const { engine, autopilot, voyage, discovery } = this;
    const { camera } = engine;
    voyage.update(dt, now);
    autopilot.update(dt, now);
    const resting = this.settings.sights && !this.cinema && !autopilot.active && voyage.stage === 'idle' && !engine.moving && !camera.moving;
    discovery.watch(now, resting);
    if (engine.pyramid.settled || autopilot.active) discovery.replenish();
    // A view that someone stops to look at belongs in the log, with its picture.
    if (engine.moving || camera.moving || autopilot.active || voyage.stage !== 'idle') this.restedSince = now;
    else if (engine.pyramid.settled && now - this.restedSince > 2500 && now - this.logged > 1000) {
      this.logged = now;
      voyage.note();
      this.portray();
    }
    // Copies of the set that a dive passes are worth an entry in the log.
    const leg = autopilot.leg;
    if (autopilot.phase === 'arriving' && leg && leg.nucleus !== this.lastCopy && autopilot.remaining < 0.8) {
      this.lastCopy = leg.nucleus;
      voyage.note('A copy of the set');
    }
    const phase = `${autopilot.phase}/${voyage.stage}`;
    if (phase !== this.lastPhase) {
      this.lastPhase = phase;
      this.onChange?.();
    }
    this.onFrame?.(dt, now);
  }

  // -------------------------------------------------------------------------
  // Control
  // -------------------------------------------------------------------------

  stir(): void {
    this.stirred = performance.now();
  }

  /** Manual control ends every automatic motion. */
  private take(): void {
    const diving = this.autopilot.active;
    this.autopilot.stop();
    this.voyage.interrupt();
    this.discovery.dismiss();
    if (diving) this.onChange?.();
  }

  /** Stand still, whatever was going on. */
  hold(): void {
    this.take();
    this.engine.camera.halt();
  }

  toggleDive(): void {
    if (this.autopilot.active) this.autopilot.stop();
    else {
      this.voyage.interrupt();
      this.voyage.note();
      this.autopilot.start();
    }
    this.onChange?.();
  }

  /** Turn a dive round at once, or start climbing out from a standstill. */
  reverse(): void {
    this.voyage.interrupt();
    this.autopilot.reverse();
    this.onChange?.();
  }

  /** One step in or out about the centre. */
  step(octaves: number): void {
    this.take();
    this.engine.camera.nudge(octaves);
    this.engine.stir();
  }

  /** Zoom for as long as a button is held; 0 stops. */
  push(direction: number): void {
    const { camera } = this.engine;
    if (direction !== 0) this.take();
    camera.anchorX = 0;
    camera.anchorY = 0;
    camera.drive = direction * this.settings.speed * 2.4;
    this.engine.stir();
  }

  cyclePalette(by: number): void {
    const i = PALETTES.indexOf(this.palette);
    const next = PALETTES[(i + by + PALETTES.length) % PALETTES.length]!;
    this.set('palette', next.id);
    this.onMessage?.(next.name);
  }

  changeSpeed(factor: number): void {
    const speed = Math.min(SPEED.max, Math.max(SPEED.min, this.settings.speed * factor));
    this.set('speed', Math.round(speed * 100) / 100);
    this.onMessage?.(`Speed ${this.settings.speed.toFixed(2)} octaves per second`);
  }

  // -------------------------------------------------------------------------
  // Places
  // -------------------------------------------------------------------------

  go(spot: Spot): void {
    this.voyage.go(spot);
    this.onChange?.();
  }

  home(): void {
    this.go(Voyage.home(this.engine));
  }

  /** Somewhere nobody has been before, or as long as there is no such place, somewhere from the atlas. */
  discover(atlas: readonly Spot[]): void {
    const offer = this.discovery.take();
    if (offer) this.go(offer.spot);
    else if (atlas.length > 0) this.go(atlas[Math.floor(Math.random() * atlas.length)]!);
  }

  async visit(s: Sight): Promise<void> {
    const nucleus = await this.discovery.resolve(s);
    if (!nucleus) {
      this.onMessage?.('That one could not be pinned down. Try another.');
      return;
    }
    this.voyage.note();
    this.discovery.dismiss();
    this.autopilot.descendTo(nucleus);
    this.onChange?.();
  }

  get location(): string {
    const { camera } = this.engine;
    return describe(camera.center, camera.radiusLog2, camera.zoom, camera.roll);
  }

  /** Go to typed coordinates, or to the view that a link holds. False if it is neither. */
  goTo(text: string): boolean {
    const link = decodeLink(text);
    if (link) {
      const { center, radiusLog2, roll, palette } = link;
      if (palette !== this.palette.id && PALETTES.some((p) => p.id === palette)) this.set('palette', palette);
      this.go({ name: link.name || 'A shared place', center, radiusLog2, roll, guide: null });
      return true;
    }
    // The digits in a broken link are not coordinates.
    if (looksLikeLink(text)) return false;
    const at = parseLocation(text);
    if (!at) return false;
    const { camera } = this.engine;
    const radiusLog2 = Math.log2(Math.min(camera.w, camera.h) / 2) - camera.homeScale - at.zoom;
    const { exponent } = decimal(at.zoom);
    this.go({ name: exponent > 3 ? `Coordinates at 10^${exponent}` : 'Coordinates', center: at.center, radiusLog2, roll: at.roll, guide: null });
    return true;
  }

  // -------------------------------------------------------------------------
  // Bookmarks
  // -------------------------------------------------------------------------

  /** Keep the current view. Returns the new bookmark. */
  addBookmark(name?: string): Bookmark {
    const b = { spot: store(this.voyage.here(name)), picture: this.engine.snapshot(THUMB.w, THUMB.h) };
    this.bookmarks.unshift(b);
    this.saveBookmarks();
    return b;
  }

  renameBookmark(b: Bookmark, name: string): void {
    b.spot.name = name;
    this.saveBookmarks();
  }

  removeBookmark(b: Bookmark): void {
    this.bookmarks.splice(this.bookmarks.indexOf(b), 1);
    this.saveBookmarks();
  }

  openBookmark(b: Bookmark): void {
    this.go(restore(b.spot));
  }

  private saveBookmarks(): void {
    if (!save('bookmarks', this.bookmarks)) this.onMessage?.('This browser does not keep bookmarks after the page is closed.');
    this.onChange?.();
  }

  // -------------------------------------------------------------------------
  // Proof
  // -------------------------------------------------------------------------

  /**
   * Compare random pixels of the picture with plain iteration of z² + c in
   * arbitrary precision: no perturbation, no shortcuts. Pixels within a 64th of a
   * pixel of the boundary are counted but not judged, because there the slightest
   * change of the coordinates changes the result.
   */
  async verify(points = 32): Promise<Verdict | null> {
    const probes = this.engine.probe(points).filter((p) => p.verdict !== 'open');
    if (probes.length === 0) return null;
    const { level } = probes[0]!;
    const same = probes.filter((p) => p.level === level);
    const deepest = Math.max(0, ...same.map((p) => (p.verdict === 'escaped' ? p.nu : 0)));
    const prec = precisionFor(level + 64);
    const maxIter = Math.ceil(Math.max(4000, deepest * 1.2 + 100));
    const truth = await this.engine.compute.call('verify', {
      points: same.map((p) => crescale(p.point, prec)), prec, maxIter, budgetMs: 6000,
    }, 9).promise;
    const verdict: Verdict = { points: 0, wrong: 0, undecidable: 0, worst: 0, digits: Math.round(prec * Math.log10(2)), iterations: 0 };
    truth.forEach((t, i) => {
      const p = same[i]!;
      verdict.iterations += t.n;
      if (p.verdict === 'interior') {
        verdict.points++;
        if (t.escaped) verdict.wrong++;
      } else if (t.escaped && t.logDE + level < -6) verdict.undecidable++;
      else {
        verdict.points++;
        const d = t.escaped ? Math.abs(t.nu - p.nu) : Infinity;
        if (d > 0.05) verdict.wrong++;
        verdict.worst = Math.max(verdict.worst, d);
      }
    });
    return verdict;
  }
}
