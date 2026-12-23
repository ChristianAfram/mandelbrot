/** Saving the view as a picture, or the way down to it as a film. */

import type { App } from '../app/app';
import { FILM_SIZES, PICTURE_SIZES, type FilmSettings, type Outcome, type PictureSettings, type Shape } from '../export/studio';
import { platform } from '../platform';
import { h, icon, setText, tabs, type Child } from './dom';
import { period } from './format';
import type { Page } from './panel';

type Tab = 'picture' | 'film';
const TABS: readonly (readonly [Tab, string])[] = [['picture', 'Picture'], ['film', 'Film']];

const SHAPES: readonly (readonly [Shape, string])[] = [['screen', 'As shown'], ['wide', '16:9'], ['square', '1:1'], ['tall', '9:16']];
const NAMES: Readonly<Record<number, string>> = { 3840: '4K', 7680: '8K', 15360: '16K' };
const sizes = (list: readonly number[]): (readonly [number, string])[] => list.map((n) => [n, NAMES[n] ?? String(n)]);

/** Range of the speed of a film, octaves per second. */
const SPEED = { min: 0.25, max: 4 };

export class ExportPanel implements Page {
  readonly id = 'export';
  readonly title = 'Export';
  readonly element: HTMLElement;
  private tab: Tab = 'picture';
  private readonly strip: ReturnType<typeof tabs<Tab>>;
  private readonly body = h('div', { class: 'tab-body', role: 'tabpanel', id: 'export-body' });
  private shape: Shape = 'screen';
  private pictureSize: number = PICTURE_SIZES[1];
  private filmSize: number = FILM_SIZES[1];
  private fps: FilmSettings['fps'] = 30;
  private speed: number;
  private direction: FilmSettings['direction'] = 'in';
  /** A file is being asked for or made. */
  private busy = false;
  private readonly measured = h('p', { class: 'hint measure' });
  private readonly length = h('p', { class: 'hint' });
  private readonly save = h('button', { type: 'button', class: 'button', click: () => void this.make() });
  /** Where the button is, or the reason there is none. */
  private readonly offer = h('div', { class: 'buttons' });
  private readonly pages: Record<Tab, Child[]>;
  private last = 0;

  constructor(private readonly app: App, private readonly done: (outcome: Outcome) => void) {
    this.speed = Math.min(SPEED.max, Math.max(SPEED.min, app.settings.speed));
    this.strip = tabs('Export', TABS, 'export-body', (id) => this.show(id));
    this.element = h('div', {}, this.strip.element, this.body);

    // The same buttons serve both tabs: the shape means the same on each.
    const shape = this.choices('Shape', 'shape', SHAPES, this.shape, (v) => { this.shape = v; });
    const octave = Math.log(SPEED.max / SPEED.min);
    const pace = h('p', { class: 'hint', id: 'export-speed-note' });
    const slider = h('input', {
      type: 'range', id: 'export-speed', min: '0', max: '1', step: '0.01', 'aria-describedby': 'export-speed-note',
      value: String(Math.log(this.speed / SPEED.min) / octave),
    });
    const tell = (): void => {
      const s = 1 / this.speed;
      const text = `\u00d72 every ${s < 1 ? s.toFixed(2) : s.toFixed(1)} s`;
      setText(pace, text);
      slider.setAttribute('aria-valuetext', text);
    };
    slider.addEventListener('input', () => {
      this.speed = Math.round(SPEED.min * Math.exp(Number(slider.value) * octave) * 100) / 100;
      tell();
      this.refresh();
    });
    tell();

    this.pages = {
      picture: [
        h('p', { class: 'hint' }, 'This view as an image file. Every pixel is computed afresh.'),
        ...shape,
        ...this.choices('Longer side', 'picture-size', sizes(PICTURE_SIZES), this.pictureSize, (v) => { this.pictureSize = v; }),
      ],
      film: [
        h('p', { class: 'hint' }, 'The fall from the whole set to this view, computed frame by frame.'),
        ...shape,
        ...this.choices('Longer side', 'film-size', sizes(FILM_SIZES), this.filmSize, (v) => { this.filmSize = v; }),
        ...this.choices('Frames per second', 'fps', [[30, '30'], [60, '60']], this.fps, (v) => { this.fps = v; }),
        h('h3', {}, h('label', { for: 'export-speed' }, 'Speed')), slider, pace,
        ...this.choices('Direction', 'direction', [['in', 'Down to this view'], ['out', 'Up from this view']], this.direction, (v) => { this.direction = v; }),
      ],
    };
  }

  /** One of several, as a row of radio buttons. */
  private choices<T extends string | number>(label: string, name: string, options: readonly (readonly [T, string])[], value: T, set: (v: T) => void): Child[] {
    const group = h('div', { class: `choices tight of-${options.length}`, role: 'radiogroup', 'aria-label': label }, ...options.map(([id, text]) => {
      const radio = h('input', { type: 'radio', name: `export-${name}`, value: id, class: 'sr', checked: id === value });
      radio.addEventListener('change', () => {
        set(id);
        this.refresh();
      });
      return h('label', { class: 'choice' }, radio, h('span', {}, text));
    }));
    return [h('h3', {}, label), group];
  }

  private show(tab: Tab): void {
    this.tab = tab;
    this.strip.select(tab);
    this.body.setAttribute('aria-labelledby', `tab-${tab}`);
    const after = tab === 'picture' ? [this.measured] : [this.measured, this.length];
    this.body.replaceChildren(...[...this.pages[tab], ...after, this.offer].filter((c): c is Node | string => !!c));
    this.refresh();
  }

  opened(): void {
    this.show(this.tab);
  }

  sync(): void {
    this.refresh();
  }

  tick(now: number): void {
    // The view and the window can change while the panel is open.
    if (now - this.last < 250) return;
    this.last = now;
    this.refresh();
  }

  private get pictureSettings(): PictureSettings {
    return { shape: this.shape, size: this.pictureSize };
  }

  private get filmSettings(): FilmSettings {
    return { shape: this.shape, size: this.filmSize, fps: this.fps, speed: this.speed, direction: this.direction };
  }

  private refresh(): void {
    const { studio, engine } = this.app;
    const film = this.tab === 'film';
    const { w, h: height } = studio.measure(film ? this.filmSettings : this.pictureSettings);
    setText(this.measured, `${w} \u00d7 ${height} pixels`);
    const nowhere = engine.camera.zoom < 1;
    if (film) {
      setText(this.length, nowhere ? 'A film needs a destination. Zoom in first.' : `The film will run ${period(studio.duration(this.filmSettings))}.`);
    }
    if (film && studio.films === false) {
      const reason = withoutEncoder();
      if (this.offer.textContent !== reason) this.offer.replaceChildren(h('p', { class: 'hint' }, reason));
      return;
    }
    const label = film ? 'Save film' : 'Save picture';
    if (this.save.textContent !== label) this.save.replaceChildren(icon('export'), label);
    this.save.disabled = this.busy || studio.job !== null || (film && nowhere);
    if (this.save.parentElement !== this.offer) this.offer.replaceChildren(this.save);
  }

  private async make(): Promise<void> {
    const { app } = this;
    const { studio } = app;
    if (this.busy || studio.job) return;
    // What is on the screen at the click is what gets saved.
    app.step(0);
    app.engine.camera.halt();
    const kind = this.tab;
    this.busy = true;
    try {
      // Asking where to save is only allowed while the click is still fresh: nothing may come before this.
      const made = kind === 'film' ? studio.film(this.filmSettings) : studio.picture(this.pictureSettings);
      this.refresh();
      const outcome = await made;
      this.busy = false;
      if (outcome) this.done(outcome);
    } catch (error) {
      this.busy = false;
      const why = error instanceof Error ? error.message : String(error);
      this.done({ state: 'failed', message: `The ${kind} could not be made: ${why}` });
    }
    this.refresh();
  }
}

/** Why there is no button for films. */
function withoutEncoder(): string {
  if (!platform.desktop) return 'This browser has no video encoder, so it cannot make films.';
  if (/Linux/.test(navigator.userAgent)) return 'Films need a video encoder, which this system lacks: on Fedora, install gstreamer1-plugin-openh264.';
  return 'This system has no video encoder, so films cannot be made here.';
}
