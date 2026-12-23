/**
 * The studio turns the current view into files: pictures of any size, and films that
 * fall from the whole set down to it. Every pixel of every frame is computed.
 */

import type { App } from '../app/app';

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
  | { state: 'discarded' }
  | { state: 'failed'; message: string };

export const PICTURE_SIZES = [1920, 3840, 7680, 15360] as const;
export const FILM_SIZES = [1280, 1920, 2560, 3840] as const;

export class Studio {
  /** What is being made right now. */
  job: Job | null = null;
  /** Called whenever `job` or `films` changed, at most a few times per second. */
  onChange: (() => void) | null = null;
  /** Whether films can be made on this system; null until that is known. */
  films: boolean | null = null;

  constructor(private readonly app: App) {
    void this.app;
  }

  /** Width and height in px. Always even. */
  measure({ shape, size }: PictureSettings): { w: number; h: number } {
    const even = (v: number): number => Math.max(2, Math.round(v / 2) * 2);
    const { w, h } = this.app.engine.camera;
    const ratio = shape === 'screen' ? w / h : shape === 'wide' ? 16 / 9 : shape === 'square' ? 1 : 9 / 16;
    return ratio >= 1 ? { w: even(size), h: even(size / ratio) } : { w: even(size * ratio), h: even(size) };
  }

  /** Length of a film in seconds. */
  duration({ speed }: FilmSettings): number {
    return Math.max(0, this.app.engine.camera.zoom) / speed + 2;
  }

  /** Must be called from a click. Resolves to null if the user changed their mind about where to save. */
  picture(settings: PictureSettings): Promise<Outcome | null> {
    void settings;
    return Promise.reject(new Error('not written yet'));
  }

  /** See `picture`. */
  film(settings: FilmSettings): Promise<Outcome | null> {
    void settings;
    return Promise.reject(new Error('not written yet'));
  }

  /** End the current job early. A film can be kept as far as it got. */
  stop(keep: boolean): void {
    void keep;
  }
}
