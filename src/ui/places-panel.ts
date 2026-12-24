/** Places: found ones, kept ones, visited ones, and any other point of the plane. */

import type { App, Bookmark } from '../app/app';
import { ATLAS, UNREACHED, WONDERS, type Place } from '../app/atlas';
import type { Offer } from '../app/discovery';
import { encodeLink, looksLikeLink } from '../app/link';
import { decimal, type Spot } from '../explore/places';
import { develop } from '../gpu/develop';
import { platform } from '../platform';
import { h, icon, powerOfTen, tabs, type Child } from './dom';
import type { Page } from './panel';

type Tab = 'explore' | 'bookmarks' | 'log' | 'coordinates';
const TABS: readonly (readonly [Tab, string])[] = [
  ['explore', 'Explore'], ['bookmarks', 'Bookmarks'], ['log', 'Log'], ['coordinates', 'Coordinates'],
];

/** A link needs an address on the web that others can open as it is. */
const linkable = (): boolean => !platform.desktop && window.self === window.top && /^https?:$/.test(location.protocol);

const clock = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export class PlacesPanel implements Page {
  readonly id = 'places';
  readonly title = 'Places';
  readonly element: HTMLElement;
  private tab: Tab = 'explore';
  private readonly strip: ReturnType<typeof tabs<Tab>>;
  private readonly body = h('div', { class: 'tab-body', role: 'tabpanel', id: 'places-body' });
  /** Pictures of offers, painted in the palette they were last shown in. */
  private readonly painted = new WeakMap<Offer, { palette: string; canvas: HTMLCanvasElement }>();
  private readonly input = h('textarea', {
    id: 'location', rows: 5, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
    placeholder: '\u22120.743643887 + 0.131825904i, 2.5e6', 'aria-describedby': 'location-note',
  });
  private readonly note = h('p', { class: 'hint', id: 'location-note' });
  private open = false;

  /** `done` hears when a journey begins, and whether the whole picture is wanted for it. */
  constructor(private readonly app: App, private readonly done: (clear?: boolean) => void) {
    this.strip = tabs('Places', TABS, 'places-body', (id) => this.show(id));
    this.element = h('div', {}, this.strip.element, this.body);
  }

  show(tab: Tab = this.tab): void {
    this.tab = tab;
    this.strip.select(tab);
    this.body.setAttribute('aria-labelledby', `tab-${tab}`);
    this.render();
  }

  opened(): void {
    this.open = true;
    this.show();
  }

  closed(): void {
    this.open = false;
  }

  sync(): void {
    // Never pull a text field away from under the cursor.
    if (this.open && this.tab !== 'coordinates' && !(document.activeElement instanceof HTMLInputElement && this.body.contains(document.activeElement))) this.render();
  }

  private render(): void {
    const scroll = this.element.parentElement?.scrollTop ?? 0;
    this.body.replaceChildren(...this[this.tab]().filter((c): c is Node | string => !!c));
    if (this.element.parentElement) this.element.parentElement.scrollTop = scroll;
  }

  private go(spot: Spot, clear = false): void {
    this.app.go(spot);
    this.done(clear);
  }

  private card(spot: Spot, picture: Node | null, open: () => void, note: string | null = null): HTMLButtonElement {
    const zoom = this.app.engine.camera.zoomForRadius(spot.radiusLog2);
    return h('button', { type: 'button', class: 'card', click: open },
      h('span', { class: 'frame' }, picture), h('span', { class: 'name' }, spot.name), h('span', { class: 'depth' }, ...depth(zoom)),
      note && h('span', { class: 'note' }, note));
  }

  private collected(place: Place): HTMLButtonElement {
    const { spot, picture, note, wide } = place;
    return this.card(spot, picture ? h('img', { src: picture, alt: '', loading: 'lazy' }) : null, () => {
      // Where the window is too narrow for the whole of it, a little more distance helps.
      const { w, h: height } = this.app.engine.camera;
      const missing = wide / (w / Math.min(w, height));
      this.go(missing > 1 ? { ...spot, radiusLog2: spot.radiusLog2 + Math.log2(missing) } : spot, place === UNREACHED);
    }, note);
  }

  private explore(): Child[] {
    const { discovery, palette } = this.app;
    const offers = discovery.offers.map((o) => {
      let p = this.painted.get(o);
      if (p?.palette !== palette.id) {
        const { w, h: height, data } = develop(o.preview, palette);
        const canvas = p?.canvas ?? h('canvas', { width: w, height });
        canvas.getContext('2d')!.putImageData(new ImageData(data, w, height), 0, 0);
        this.painted.set(o, (p = { palette: palette.id, canvas }));
      }
      return this.card(o.spot, p!.canvas, () => {
        discovery.drop(o);
        this.go(o.spot);
      });
    });
    const waiting = Math.max(0, 2 - offers.length);
    return [
      h('h3', {}, 'The unreached place'),
      h('p', { class: 'hint' }, 'Found for this collection on 24 December 2026. Its address has more than 4,000 digits: nobody comes across that by chance.'),
      h('div', { class: 'cards wide' }, this.collected(UNREACHED)),
      h('h3', {}, 'Ten wonders'),
      h('p', { class: 'hint' }, 'Places without an equal, each for a reason of its own.'),
      h('div', { class: 'cards' }, ...WONDERS.map((p) => this.collected(p))),
      h('h3', {}, 'Fresh finds'),
      h('p', { class: 'hint' }, 'Discovered just now by searching the edge of the set for structure. There is no end to these.'),
      h('div', { class: 'cards' }, ...offers, ...Array.from({ length: waiting }, () => h('div', { class: 'card empty' }, h('span', { class: 'frame' }), h('span', { class: 'name' }, 'Searching')))),
      h('h3', {}, 'Atlas'),
      h('p', { class: 'hint' }, 'A collection to keep coming back to, ordered by depth.'),
      h('div', { class: 'cards' }, ...ATLAS.map((p) => this.collected(p))),
    ];
  }

  private bookmarks(): Child[] {
    const { app } = this;
    const add = h('button', { type: 'button', class: 'button', click: () => {
      const b = app.addBookmark();
      this.body.querySelector<HTMLInputElement>(`#name-${app.bookmarks.indexOf(b)}`)?.select();
    } }, icon('places'), 'Keep this view');
    if (app.bookmarks.length === 0) {
      return [add, h('p', { class: 'hint' }, `Bookmarks remember a view exactly, down to the last digit. They stay ${platform.desktop ? 'on this computer' : 'in this browser'}.`)];
    }
    return [add, h('ul', { class: 'list' }, ...app.bookmarks.map((b, i) => this.bookmark(b, i)))];
  }

  private bookmark(b: Bookmark, i: number): HTMLElement {
    const { app } = this;
    const zoom = app.engine.camera.zoomForRadius(b.spot.r);
    const name = h('input', { type: 'text', id: `name-${i}`, value: b.spot.name, 'aria-label': 'Name of the bookmark', maxlength: 80 });
    name.addEventListener('change', () => app.renameBookmark(b, name.value.trim() || b.spot.name));
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    return h('li', { class: 'row' },
      h('button', { type: 'button', class: 'thumb', 'aria-label': `Go to ${b.spot.name}`, click: () => { app.openBookmark(b); this.done(); } }, h('img', { src: b.picture, alt: '' })),
      h('div', { class: 'row-text' }, name, h('span', { class: 'depth' }, ...depth(zoom))),
      h('button', { type: 'button', class: 'quiet', 'aria-label': `Remove ${b.spot.name}`, title: 'Remove', click: () => app.removeBookmark(b) }, icon('remove')),
    );
  }

  private log(): Child[] {
    const { voyage, engine } = this.app;
    if (voyage.log.length === 0) return [h('p', { class: 'hint' }, 'The places you visit are listed here.')];
    const rows = voyage.log.map((e, i) => h('li', {},
      h('button', { type: 'button', class: 'row entry', 'aria-current': i === voyage.cursor ? 'true' : null, click: () => { voyage.moveTo(i); this.done(); } },
        h('span', { class: 'thumb' }, e.picture ? h('img', { src: e.picture, alt: '' }) : null),
        h('span', { class: 'row-text' }, h('span', { class: 'name' }, e.spot.name), h('span', { class: 'depth' }, ...depth(engine.camera.zoomForRadius(e.spot.radiusLog2)), `, ${clock.format(e.at)}`)),
      )));
    return [h('ul', { class: 'list' }, ...rows.reverse())];
  }

  private coordinates(): Child[] {
    this.input.value = this.app.location;
    this.note.textContent = 'Two coordinates, and a magnification if you like. Any number of digits will do, and so will a link to a place.';
    delete this.note.dataset.error;
    return [
      h('form', { submit: (e) => { e.preventDefault(); this.travel(); } },
        h('label', { for: 'location' }, 'Position'), this.input, this.note,
        h('div', { class: 'buttons' },
          h('button', { type: 'submit', class: 'button' }, 'Go there'),
          h('button', { type: 'button', class: 'button plain', click: () => void this.copy() }, 'Copy'),
          linkable() ? h('button', { type: 'button', class: 'button plain', click: () => void this.copyLink() }, 'Copy link') : null,
          h('button', { type: 'button', class: 'button plain', click: () => { this.input.value = ''; this.input.focus(); } }, 'Clear'))),
    ];
  }

  private travel(): void {
    if (this.app.goTo(this.input.value)) {
      this.done();
      return;
    }
    this.note.textContent = looksLikeLink(this.input.value)
      ? 'This link is incomplete or damaged. Copy the whole of it and try again.'
      : 'This needs two numbers between \u22124 and 4, for example \u22120.7436 + 0.1318i, 1e6.';
    this.note.dataset.error = '';
    this.input.focus();
  }

  /** Put the position on the clipboard, or at least where it can be copied by hand. */
  async copy(): Promise<boolean> {
    return this.toClipboard(this.app.location, 'Coordinates copied');
  }

  private async copyLink(): Promise<void> {
    const { center, radiusLog2, roll, name } = this.app.voyage.here();
    const link = encodeLink({ center, radiusLog2, roll, name, palette: this.app.palette.id });
    const address = `${location.origin}${location.pathname}${location.search}${link}`;
    if (!(await this.toClipboard(address, 'Link copied'))) this.note.textContent = 'Copy the link from the field above.';
  }

  private async toClipboard(text: string, done: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      this.app.onMessage?.(done);
      return true;
    } catch {
      this.input.value = text;
      this.input.focus();
      this.input.select();
      return false;
    }
  }
}

/** Depth of a place as text. */
export function depth(zoom: number): Child[] {
  if (zoom < 13.3) return [`${Math.max(1, Math.round(2 ** zoom)).toLocaleString('en')}\u00d7`];
  return powerOfTen(null, decimal(zoom).exponent);
}
