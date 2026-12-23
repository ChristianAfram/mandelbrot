/**
 * The studio turns the current view into files: pictures of any size, and films that
 * fall from the whole set down to it. Every pixel of every frame is computed.
 */

import type { App } from '../app/app';
import { decimal } from '../explore/places';
import { platform } from '../platform';
import type { Sink } from '../platform/files';
import { HOME, type Place } from '../view/camera';
import { cpoint } from '../math/bigfixed';
import { chooseCodec } from './codec';
import { Course } from './course';
import { shoot } from './film';
import { PngWriter } from './png';
import { partsOf, printPoster } from './poster';

export type Shape = 'screen' | 'wide' | 'square' | 'tall';

export interface PictureSettings {
  shape: Shape;
  /** Length of the longer side, px. */
  size: number;
}

export interface FilmSettings extends PictureSettings {
  fps: 30 | 60;
  /** Octaves per second: 1 doubles the magnification every second. */
  speed: number;
  /** From the whole set down to this view, or from this view back up. */
  direction: 'in' | 'out';
}

export interface Job {
  readonly kind: 'picture' | 'film';
  /** Name of the file. */
  readonly name: string;
  /** Frames of a film, parts of a picture. */
  done: number;
  total: number;
  /** Seconds to go, as soon as there is something to base an estimate on. */
  remaining: number | null;
  /** Everything is computed or stopped, and the file is being completed. */
  closing: boolean;
}

export type Outcome =
  | { state: 'saved'; name: string; /** Opens the folder; only in the desktop application. */ reveal: (() => void) | null }
  /** The page may not save files by itself. Whoever shows the file gives its address back in the end. */
  | { state: 'ready'; name: string; kind: Job['kind']; url: string }
  | { state: 'discarded' }
  | { state: 'failed'; message: string };

export const PICTURE_SIZES = [1920, 3840, 7680, 15360] as const;
export const FILM_SIZES = [1280, 1920, 2560, 3840] as const;

/** Milliseconds between reports of progress. */
const REPORT = 250;
/** Seconds of the past on which the estimate of the remaining time is based. */
const MEMORY = 12;

const TOP: Place = { center: cpoint(HOME.re, HOME.im, 128), zoom: 0, roll: 0 };

export class Studio {
  /** What is being made right now. */
  job: Job | null = null;
  /** Called whenever `job` or `films` changed, at most a few times per second. */
  onChange: (() => void) | null = null;
  /** Whether films can be made on this system; null until that is known. */
  films: boolean | null = null;
  private order: 'go' | 'keep' | 'drop' = 'go';
  private reported = 0;
  /** Time and progress in the recent past. */
  private marks: { t: number; done: number }[] = [];

  constructor(private readonly app: App) {
    void chooseCodec(1280, 720, 30).then((config) => {
      this.films = config !== null;
      this.onChange?.();
    });
  }

  /** Width and height in px. Always even. */
  measure({ shape, size }: PictureSettings): { w: number; h: number } {
    const even = (v: number): number => Math.max(2, Math.round(v / 2) * 2);
    const { w, h } = this.app.engine.camera;
    const ratio = shape === 'screen' ? w / h : shape === 'wide' ? 16 / 9 : shape === 'square' ? 1 : 9 / 16;
    return ratio >= 1 ? { w: even(size), h: even(size / ratio) } : { w: even(size * ratio), h: even(size) };
  }

  private course(settings: FilmSettings, bottom: Place): Course {
    const { w, h } = this.measure(settings);
    const span = Math.log2(Math.max(w, h) / Math.min(w / HOME.width, h / HOME.height));
    return new Course(TOP, bottom, settings.speed, settings.direction, span);
  }

  /** Length of a film in seconds. */
  duration(settings: FilmSettings): number {
    return this.course(settings, this.app.engine.camera.place).duration;
  }

  /** What a file is called: how deep it goes, and how large it is. */
  private name(place: Place, { w, h }: { w: number; h: number }, kind: string, end: string): string {
    const { exponent } = decimal(Math.max(0, place.zoom));
    return `mandelbrot${kind}${exponent > 0 ? `-1e${exponent}` : ''}-${w}x${h}${end}`;
  }

  /** Must be called from a click. Resolves to null if the user changed their mind about where to save. */
  async picture(settings: PictureSettings): Promise<Outcome | null> {
    const { app } = this;
    // What is on the screen at the click is what gets saved.
    app.hold();
    const { place } = app.engine.camera;
    const size = this.measure(settings);
    const note = app.location;
    const sink = await platform.create(this.name(place, size, '', '.png'), 'PNG picture');
    if (!sink) return null;
    const { w, h } = size;
    const { cols, rows } = partsOf(w, h);
    return this.run('picture', sink, cols * rows, () => {
      const png = new PngWriter(w, h, { Title: 'Mandelbrot set', Software: 'Infinite Mandelbrot', Comment: note }, (bytes) => sink.write(bytes));
      return printPoster(app.engine, place, w, h, png, { stopped: () => this.order !== 'go', done: (n) => this.report(n) });
    });
  }

  /** See `picture`. */
  async film(settings: FilmSettings): Promise<Outcome | null> {
    const { app } = this;
    app.hold();
    const { place } = app.engine.camera;
    const { fps, speed } = settings;
    const { w, h } = this.measure(settings);
    const note = app.location;
    const course = this.course(settings, place);
    const sink = await platform.create(this.name(place, { w, h }, '-zoom', `-${fps}fps.mp4`), 'MP4 film');
    if (!sink) return null;
    return this.run('film', sink, Math.ceil(course.duration * fps), async () => {
      const config = await chooseCodec(w, h, fps, speed);
      if (!config) throw new Error(`This system has no video encoder for ${w} \u00d7 ${h} pixels at ${fps} frames per second. A smaller size may work.`);
      return shoot(app.engine, { course, config, fps, speed, title: 'Mandelbrot zoom', note }, sink, {
        order: () => this.order, done: (n) => this.report(n), closing: () => this.close(),
      });
    });
  }

  /** End the current job early. A film can be kept as far as it got. */
  stop(keep: boolean): void {
    if (!this.job) return;
    this.order = keep && this.job.kind === 'film' ? 'keep' : 'drop';
  }

  private get dropped(): boolean {
    return this.order === 'drop';
  }

  private async run(kind: Job['kind'], sink: Sink, total: number, make: () => Promise<boolean>): Promise<Outcome> {
    this.order = 'go';
    this.marks = [{ t: performance.now(), done: 0 }];
    this.job = { kind, name: sink.name, done: 0, total, remaining: null, closing: false };
    this.onChange?.();
    // A computer that falls asleep makes no films.
    const awake = await navigator.wakeLock?.request('screen').catch(() => null);
    try {
      if (!(await make())) {
        await sink.discard();
        return { state: 'discarded' };
      }
      this.close();
      // Minds can still be changed while the last bytes are on their way.
      if (this.dropped) {
        await sink.discard();
        return { state: 'discarded' };
      }
      await sink.finish();
      const { name, reveal, url } = sink;
      return url === undefined ? { state: 'saved', name, reveal } : { state: 'ready', name, kind, url };
    } catch (error) {
      await sink.discard().catch(() => {});
      return { state: 'failed', message: error instanceof Error ? error.message : String(error) };
    } finally {
      this.job = null;
      this.onChange?.();
      void awake?.release().catch(() => {});
    }
  }

  private report(done: number): void {
    const { job, marks } = this;
    if (!job) return;
    job.done = done;
    const now = performance.now();
    if (now - this.reported < REPORT && done < job.total) return;
    this.reported = now;
    marks.push({ t: now, done });
    while (marks.length > 2 && now - marks[1]!.t > MEMORY * 1000) marks.shift();
    const { t, done: before } = marks[0]!;
    // The first pictures say little about the rest.
    if (now - t > 1500 && done > before) job.remaining = ((job.total - done) * (now - t)) / (done - before) / 1000;
    this.onChange?.();
  }

  private close(): void {
    if (!this.job || this.job.closing) return;
    this.job.closing = true;
    this.onChange?.();
  }
}
