/**
 * Everything on top of the picture. It stays out of the way: controls fade while
 * nobody touches anything, and cinema mode takes away the rest.
 */

import type { App } from '../app/app';
import { ATLAS, UNREACHED, WONDERS } from '../app/atlas';
import { arrivalLog2 } from '../explore/planner';
import type { Outcome } from '../export/studio';
import { platform } from '../platform';
import { ColourPanel } from './colour-panel';
import { Dock } from './dock';
import { h, icon, setText, type IconName } from './dom';
import { ExportPanel } from './export-panel';
import { magnification } from './format';
import { HelpPanel } from './help-panel';
import { JobCard } from './job-card';
import { Panel, type Page } from './panel';
import { PlacesPanel } from './places-panel';
import { Readout } from './readout';
import { RenderingPanel } from './rendering-panel';
import { ResultView } from './result-view';
import { Sights } from './sights';
import { Tape, type Mark } from './tape';

/** Seconds without a sign of life after which the controls fade. */
const FADE_S = { moving: 3.2, resting: 12 };
const TOAST_MS = 2600;
/** How long the news about a file stays. */
const RESULT_MS = 9000;

/** Places that are shown by a name of their own instead of their region. */
const COLLECTED = new Set([...ATLAS, ...WONDERS, UNREACHED].map((p) => p.spot.name));

interface Action {
  label: string;
  run(): void;
}

export class Interface {
  readonly element: HTMLElement;
  private readonly readout: Readout;
  private readonly tape = new Tape();
  private readonly dock: Dock;
  private readonly sights: Sights;
  private readonly panel: Panel;
  private readonly places: PlacesPanel;
  private readonly colour: ColourPanel;
  private readonly export: ExportPanel;
  private readonly rendering: RenderingPanel;
  private readonly help = new HelpPanel();
  private readonly pages: Page[];
  private readonly card: JobCard;
  private readonly result: ResultView;
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private readonly back: HTMLButtonElement;
  private readonly forward: HTMLButtonElement;
  private readonly toastText = h('p', { role: 'status' });
  private readonly toastAction = h('button', { type: 'button', class: 'button plain', hidden: true });
  private readonly toast = h('div', { class: 'toast' }, this.toastText, this.toastAction);
  private toastRun: (() => void) | null = null;
  private toastFor = TOAST_MS;
  private readonly leave: HTMLButtonElement;
  private toastTimer = 0;
  private marks: Mark[] = [];
  private touched = false;
  private described = 0;

  constructor(private readonly app: App, private readonly root: HTMLElement, private readonly surface: HTMLElement) {
    this.places = new PlacesPanel(app, (clear) => { if (clear || this.narrow) this.panel.close(); });
    this.rendering = new RenderingPanel(app);
    this.colour = new ColourPanel(app);
    this.export = new ExportPanel(app, (outcome) => this.report(outcome));
    this.card = new JobCard(app);
    this.result = new ResultView(() => this.resume());
    this.pages = [this.places, this.colour, this.export, this.rendering, this.help];
    this.panel = new Panel(() => this.sync());
    this.readout = new Readout(() => void this.copy(), () => {
      const name = app.voyage.known?.name;
      return name && COLLECTED.has(name) ? name : null;
    });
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
          menu('Colour', 'colour', 'P', () => this.panel.toggle(this.colour), 'colour'),
          menu('Export', 'export', 'X', () => this.panel.toggle(this.export), 'export'),
          menu('Rendering', 'rendering', 'I', () => this.panel.toggle(this.rendering), 'rendering'),
          menu('Help', 'help', '?', () => this.panel.toggle(this.help), 'help'),
          menu('Cinema', 'cinema', 'C', () => this.cinema(true)))),
      this.readout.element, this.tape.element, this.dock.element, this.panel.element,
    );
    root.append(this.element, this.toast, this.leave, this.card.element, this.result.element);

    this.toastAction.addEventListener('click', () => this.toastRun?.());
    // News with a button waits for as long as someone is looking at it.
    for (const type of ['pointerenter', 'focusin'] as const) this.toast.addEventListener(type, () => window.clearTimeout(this.toastTimer));
    for (const type of ['pointerleave', 'focusout'] as const) this.toast.addEventListener(type, () => this.fadeToast());

    app.onChange = () => this.sync();
    app.onMessage = (text) => this.say(text);
    app.onFrame = (_dt, now) => this.frame(now);
    app.discovery.onOffers = () => this.places.sync();
    app.discovery.onSights = () => this.sights.sync();
    app.studio.onChange = () => this.studio();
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
    // Only text has a use for the web view's own menu.
    if (platform.desktop) window.addEventListener('contextmenu', (e) => { if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) e.preventDefault(); });
    window.addEventListener('keyup', (e) => app.controls.key(e, false));
    platform.onFullscreen = () => {
      if (!platform.fullscreen && app.cinema) this.cinema(false);
    };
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
    // The studio, or what it has made, has the screen to itself.
    if (app.studio.job || this.result.shown) return;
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

  say(text: string, action?: Action, lasting = TOAST_MS): void {
    setText(this.toastText, text);
    this.toastRun = action?.run ?? null;
    setText(this.toastAction, action?.label ?? '');
    this.toastAction.hidden = !action;
    this.toast.dataset.shown = '';
    this.toastFor = lasting;
    this.fadeToast();
  }

  private fadeToast(): void {
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => { delete this.toast.dataset.shown; }, this.toastFor);
  }

  /** A job began, moved on or ended. */
  private studio(): void {
    const { job } = this.app.studio;
    const was = this.card.shown;
    if (job && !was) {
      this.panel.close();
      this.dock.openSpeed(false);
      this.app.controls.letGo();
      delete this.toast.dataset.shown;
      this.root.dataset.state = 'studio';
    }
    this.card.show(job);
    if (job) return;
    if (was) this.resume();
    else this.export.sync();
  }

  /** The studio's screen has been taken away again. */
  private resume(): void {
    this.root.dataset.state = 'awake';
    this.app.stir();
    this.sync();
    this.buttons.get('export')?.focus({ preventScroll: true });
  }

  private report(outcome: Outcome): void {
    this.studio();
    if (outcome.state === 'ready') {
      this.panel.close();
      this.root.dataset.state = 'studio';
      this.result.show(outcome);
    } else if (outcome.state === 'saved') {
      const { name, reveal } = outcome;
      this.say(`Saved ${name}`, reveal ? { label: 'Show in folder', run: reveal } : undefined, RESULT_MS);
    } else if (outcome.state === 'failed') this.say(outcome.message, undefined, RESULT_MS);
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  private discover(): void {
    this.touched = true;
    this.app.discover([...WONDERS, ...ATLAS].map((p) => p.spot));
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
    }
    platform.setFullscreen(on).catch(() => {});
  }

  private fullscreen(): void {
    platform.setFullscreen(!platform.fullscreen).catch(() => this.say('This window cannot go fullscreen'));
  }

  private key(e: KeyboardEvent): void {
    const { app } = this;
    app.stir();
    // The web view would reload, print or search the page.
    if (platform.desktop && (/^F[357]$/.test(e.key) || (e.ctrlKey && /^[fgprs]$/i.test(e.key)))) e.preventDefault();
    const at = e.target instanceof HTMLElement ? e.target : document.body;
    if (app.studio.job) {
      // Nothing but the card's own buttons; Escape must never throw work away.
      if (platform.desktop && platform.fullscreen && (e.key === 'Escape' || e.key === 'F11')) this.fullscreen();
      return;
    }
    if (this.result.shown) {
      if (e.key === 'Escape') this.result.close();
      return;
    }
    if (e.key === 'Escape') {
      if (app.cinema) this.cinema(false);
      else if (this.dock.speedOpen) this.dock.openSpeed(false);
      else if (this.panel.page) this.panel.close();
      else if (platform.desktop && platform.fullscreen) this.fullscreen();
      else if (app.autopilot.active) app.toggleDive();
      return;
    }
    if (platform.desktop && e.key === 'F11') {
      this.fullscreen();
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
    const { places, rendering, help } = this;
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
      case 'x': return () => this.panel.toggle(this.export);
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
