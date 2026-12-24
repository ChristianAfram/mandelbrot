/** Where the camera is: magnification, a sense of scale, coordinates. */

import { digitsFor, regionOf } from '../explore/places';
import type { Camera } from '../view/camera';
import { analogy, excerpt, magnification, OPENING_WIDTH } from './format';
import { h, powerOfTen, setText } from './dom';

export class Readout {
  readonly element: HTMLElement;
  private readonly region = h('p', { class: 'region' });
  private readonly mantissa = document.createTextNode('');
  private readonly times = h('span', { class: 'times' }, '\u00d7');
  private readonly power = h('span', { class: 'power' });
  private readonly analogy = h('p', { class: 'analogy', title: `If the set was ${OPENING_WIDTH * 100} centimetres wide on your screen at the start` });
  private readonly re = h('span');
  private readonly im = h('span');
  private last = { zoom: NaN, center: null as unknown, at: 0, exponent: NaN, analogy: '' };

  /** `place` gives the name of the place in view, if it has one of its own. */
  constructor(copy: () => void, private readonly place: () => string | null) {
    this.element = h('section', { class: 'readout', 'aria-label': 'Position' },
      this.region,
      h('p', { class: 'magnification', 'aria-label': 'Magnification' }, h('span', { class: 'mantissa' }, this.mantissa), this.times, this.power),
      this.analogy,
      h('button', { type: 'button', class: 'coordinates', title: 'Copy the exact coordinates', click: copy },
        h('span', { class: 'axis' }, 'Re'), this.re, h('span', { class: 'axis' }, 'Im'), this.im),
    );
  }

  update(camera: Camera, now: number, force = false): void {
    const { last } = this;
    const { center, zoom } = camera;
    if (!force && last.center === center && last.zoom === zoom) return;
    if (last.zoom !== zoom) {
      const m = magnification(zoom);
      if (this.mantissa.data !== m.mantissa) this.mantissa.data = m.mantissa;
      const exponent = m.exponent ?? -1;
      if (exponent !== last.exponent) {
        last.exponent = exponent;
        this.power.replaceChildren(...(exponent < 0 ? [] : powerOfTen(null, exponent)));
      }
    }
    // Digits that change faster than this cannot be read anyway.
    if (!force && now - last.at < 110) return;
    last.at = now;
    last.zoom = zoom;
    last.center = center;
    const radius = camera.radiusLog2;
    setText(this.region, this.place() ?? regionOf(center, radius));
    const parts = analogy(zoom);
    const key = JSON.stringify(parts);
    if (key !== last.analogy) {
      last.analogy = key;
      this.analogy.replaceChildren(...parts.flatMap((p) => (typeof p === 'string' ? [document.createTextNode(p)] : powerOfTen(p.mantissa, p.exponent))));
    }
    const digits = digitsFor(radius);
    setText(this.re, excerpt(center.re, center.prec, digits, 16, 6));
    setText(this.im, excerpt(center.im, center.prec, digits, 16, 6));
  }
}
