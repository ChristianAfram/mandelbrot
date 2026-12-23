/** The choice of palettes. */

import type { App } from '../app/app';
import { PALETTES, rampCss } from '../gpu/palettes';
import { h, toggle } from './dom';
import type { Page } from './panel';

export class ColourPanel implements Page {
  readonly id = 'colour';
  readonly title = 'Colour';
  readonly element: HTMLElement;
  private readonly radios = new Map<string, HTMLInputElement>();

  constructor(app: App) {
    const list = h('div', { class: 'palettes', role: 'radiogroup', 'aria-label': 'Palette' }, ...PALETTES.map((p) => {
      const radio = h('input', { type: 'radio', name: 'palette', value: p.id, class: 'sr', change: () => app.set('palette', p.id) });
      this.radios.set(p.id, radio);
      return h('label', { class: 'palette' }, radio,
        h('span', { class: 'ramp', style: `background: ${rampCss(p.gas)}` }), h('span', { class: 'ramp light', style: `background: ${rampCss(p.filament)}` }),
        h('span', { class: 'name' }, p.name), h('small', {}, p.note));
    }));
    this.element = h('div', {}, list,
      toggle('Let the colours drift', 'They wander slowly through the palette', app.settings.drift, (on) => app.set('drift', on)));
    this.radios.get(app.palette.id)!.checked = true;
    this.sync = () => { this.radios.get(app.palette.id)!.checked = true; };
  }

  sync: () => void;
}
