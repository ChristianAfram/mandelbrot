/**
 * Everything on top of the picture. It stays out of the way: controls fade while
 * nobody touches anything, and cinema mode takes away the rest.
 */

import type { App } from '../app/app';
import { ATLAS } from '../app/atlas';
import { arrivalLog2 } from '../explore/planner';
import { ColourPanel } from './colour-panel';
import { Dock } from './dock';
import { h, icon, setText, type IconName } from './dom';
import { magnification } from './format';
import { HelpPanel } from './help-panel';
import { Panel, type Page } from './panel';
import { PlacesPanel } from './places-panel';
import { Readout } from './readout';
import { RenderingPanel } from './rendering-panel';
import { Sights } from './sights';
import { Tape, type Mark } from './tape';

/** Seconds without a sign of life after which the controls fade. */
const FADE_S = { moving: 3.2, resting: 12 };
const TOAST_MS = 2600;

export class Interface {
  readonly element: HTMLElement;
  private readonly readout: Readout;
  private readonly tape = new Tape();
  private readonly dock: Dock;
  private readonly sights: Sights;
  private readonly panel: Panel;
  private readonly places: PlacesPanel;
  private readonly rendering: RenderingPanel;
  private readonly pages: Page[];
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private readonly back: HTMLButtonElement;
  private readonly forward: HTMLButtonElement;
  private readonly toast = h('p', { class: 'toast', role: 'status' });
  private readonly leave: HTMLButtonElement;
  private toastTimer = 0;
  private marks: Mark[] = [];
  private touched = false;
  private described = 0;

  constructor(private readonly app: App, private readonly root: HTMLElement, private readonly surface: HTMLElement) {
    this.places = new PlacesPanel(app, () => { if (this.narrow) this.panel.close(); });
    this.rendering = new RenderingPanel(app);
    const colour = new ColourPanel(app);
    const help = new HelpPanel();
    this.pages = [this.places, colour, this.rendering, help];
    this.panel = new Panel(() => this.sync());
    this.readout = new Readout(() => void this.copy());
    this.dock = new Dock(app);
    this.sights = new Sights(app, [this.dock.controls, this.readout.element]);

    const small = (label: string, name: IconName, hint: string, click: () => void): HTMLButtonElement =>
      h('button', { type: 'button', class: 'quiet', 'aria-label': label, title: `${label} (${hint})`, click }, icon(name));
    this.back = small('Back', 'back', 'Backspace', () => app.voyage.back());
    this.forward = small('Forward', 'forward', 'Shift+Backspace', () => app.voyage.forward());
    const menu = (label: string, name: IconName, hint: string, click: () => void, id?: string): HTMLButtonElement => {
      const b = h('button', { type: 'button', class: 'menu', title: `${label} (${hint})`, 'aria-label': label, 'aria-expanded': id ? 'false' : null, click }, icon(name), h('span', {}, label));
      if (id) this.buttons.set(id, b);
      return b;
    };
    this.leave = h('button', { type: 'button', class: 'leave', click: () => this.cinema(false) }, icon('close'), 'Leave cinema');

    this.element = h('div', { class: 'hud' },
      this.sights.element,
      h('header', { class: 'bar' },
        h('div', { class: 'left' },
          h('p', { class: 'wordmark', 'aria-hidden': 'true' }, 'z', h('sup', {}, '2'), ' + c'),
          small('Reset view', 'home', 'H', () => app.home()), this.back, this.forward),
        h('nav', { 'aria-label': 'Tools' },
          menu('Discover', 'discover', 'N', () => this.discover()),
          menu('Places', 'places', 'L', () => this.panel.toggle(this.places), 'places'),
          menu('Colour', 'colour', 'P', () => this.panel.toggle(colour), 'colour'),
          menu('Rendering', 'rendering', 'I', () => this.panel.toggle(this.rendering), 'rendering'),
          menu('Help', 'help', '?', () => this.panel.toggle(help), 'help'),
          menu('Cinema', 'cinema', 'C', () => this.cinema(true)))),
      this.readout.element, this.tape.element, this.dock.element, this.panel.element,
    );
    root.append(this.element, this.toast, this.leave);

    app.onChange = () => this.sync();
    app.onMessage = (text) => this.say(text);
    app.onFrame = (_dt, now) => this.frame(now);
    app.discovery.onOffers = () => this.places.sync();
    app.discovery.onSights = () => this.sights.sync();
    for (const type of ['pointermove', 'pointerdown', 'focusin', 'keydown'] as const) {
      this.element.addEventListener(type, () => app.stir());
    }
    surface.addEventListener('pointerdown', () => {
      this.touched = true;
      if (this.dock.speedOpen) this.dock.openSpeed(false);
      if (this.narrow) this.panel.close();
    });
    surface.addEventListener('wheel', () => { this.touched = true; }, { passive: true });
    window.addEventListener('keydown', (e) => this.key(e));
    window.addEventListener('keyup', (e) => app.controls.key(e, false));
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && app.cinema) this.cinema(false);
    });
    this.sync();
  }

  private get narrow(): boolean {
    return window.innerWidth < 760;
  }

  // -------------------------------------------------------------------------
  // Keeping up with the application
  // -------------------------------------------------------------------------

  private sync(): void {
    const { app } = this;
    const { camera } = app.engine;
    this.root.style.setProperty('--accent', app.palette.accent);
    this.root.dataset.panel = this.panel.page?.id ?? '';
    for (const [id, b] of this.buttons) b.setAttribute('aria-expanded', String(this.panel.page?.id === id));
    this.back.disabled = !app.voyage.canGoBack;
    this.forward.disabled = !app.voyage.canGoForward;
    this.dock.sync();
    for (const p of this.pages) p.sync?.();
    if (app.autopilot.active) this.touched = true;
    this.marks = [
      ...app.voyage.log.map((e): Mark => ({ zoom: camera.zoomForRadius(e.spot.radiusLog2), kind: 'visited' })),
      ...app.bookmarks.map((b): Mark => ({ zoom: camera.zoomForRadius(b.spot.r), kind: 'bookmark' })),
    ];
  }

  private frame(now: number): void {
    const { app } = this;
    const { camera } = app.engine;
    const quiet = (now - app.stirred) / 1000;
    const travelling = app.autopilot.active || app.voyage.stage !== 'idle';
    const busy = this.panel.page !== null || this.dock.speedOpen || this.surface.dataset.hold !== undefined;
    const idle = !busy && quiet > (travelling ? FADE_S.moving : FADE_S.resting);
    const state = app.cinema ? (quiet < 2.2 ? 'cinema-awake' : 'cinema') : idle ? 'idle' : 'awake';
    if (this.root.dataset.state !== state) this.root.dataset.state = state;
    if (app.cinema) return;
    this.readout.update(camera, now);
    this.dock.update(!this.touched && camera.zoom < 0.4);
    this.sights.place();
    const { leg } = app.autopilot;
    const ahead: Mark[] = leg ? [{ zoom: camera.zoomForRadius(arrivalLog2(leg.nucleus)), kind: 'ahead' }] : [];
    this.tape.draw(camera.zoom, [...this.marks, ...ahead], app.palette.accent);
    this.panel.page?.tick?.(now);
    if (now - this.described > 2000 && !app.engine.moving) {
      this.described = now;
      const { mantissa, exponent } = magnification(camera.zoom);
      const label = `Mandelbrot set, magnified ${mantissa}${exponent === null ? '' : ` times 10 to the ${exponent}`} times`;
      if (this.surface.getAttribute('aria-label') !== label) this.surface.setAttribute('aria-label', label);
    }
  }

  say(text: string): void {
    setText(this.toast, text);
    this.toast.dataset.shown = '';
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => { delete this.toast.dataset.shown; }, TOAST_MS);
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  private discover(): void {
    this.touched = true;
    this.app.discover(ATLAS.map((a) => a.spot));
  }

  private bookmark(): void {
    this.app.addBookmark();
    this.say('Bookmarked');
  }

  private async copy(): Promise<void> {
    if (await this.places.copy()) return;
    this.panel.open(this.places);
    this.places.show('coordinates');
    await this.places.copy();
  }

  private cinema(on: boolean): void {
    const { app } = this;
    app.cinema = on;
    app.stir();
    this.root.dataset.cinema = String(on);
    if (on) {
      this.panel.close();
      this.dock.openSpeed(false);
      app.discovery.dismiss();
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  private fullscreen(): void {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => this.say('This window cannot go fullscreen'));
  }

  private key(e: KeyboardEvent): void {
    const { app } = this;
    app.stir();
    const at = e.target instanceof HTMLElement ? e.target : document.body;
    if (e.key === 'Escape') {
      if (app.cinema) this.cinema(false);
      else if (this.dock.speedOpen) this.dock.openSpeed(false);
      else if (this.panel.page) this.panel.close();
      else if (app.autopilot.active) app.toggleDive();
      return;
    }
    if (at.closest('input:not([type=radio]):not([type=range]), textarea') || e.ctrlKey || e.metaKey) return;
    // Buttons and sliders keep the keys that operate them.
    if (at.closest('button') && (e.key === ' ' || e.key === 'Enter')) return;
    if (at.closest('input') && (e.key.startsWith('Arrow') || e.key === ' ')) return;
    if (app.controls.key(e, true)) {
      this.touched = true;
      e.preventDefault();
      return;
    }
    if (e.altKey) return;
    const action = this.action(e);
    if (!action) return;
    e.preventDefault();
    if (!e.repeat || e.key === '[' || e.key === ']') action();
  }

  private action(e: KeyboardEvent): (() => void) | null {
    const { app } = this;
    const [places, , rendering, help] = this.pages as [Page, Page, Page, Page];
    switch (e.key) {
      case ' ': return () => app.toggleDive();
      case '[': return () => app.changeSpeed(1 / 1.25);
      case ']': return () => app.changeSpeed(1.25);
      case 'Backspace': return () => (e.shiftKey ? app.voyage.forward() : app.voyage.back());
      case '?': return () => this.panel.toggle(help);
    }
    switch (e.key.toLowerCase()) {
      case 'r': return () => app.reverse();
      case 'n': return () => this.discover();
      case 'b': return () => this.bookmark();
      case 'h': return () => app.home();
      case 'l': return () => this.panel.toggle(places);
      case 'i': return () => this.panel.toggle(rendering);
      case 'p': return () => app.cyclePalette(e.shiftKey ? -1 : 1);
      case 'c': return () => this.cinema(!app.cinema);
      case 'f': return () => this.fullscreen();
      case 'v': return () => {
        this.panel.open(rendering);
        void this.rendering.verify();
      };
      default: return null;
    }
  }
}
