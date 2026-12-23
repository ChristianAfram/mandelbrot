/** The flight controls, with one line of text that says what is going on. */

import { SPEED, type App } from '../app/app';
import { decimal } from '../explore/places';
import { h, icon, powerOfTen, setIcon, setText, svg } from './dom';
import { count } from './format';

const RING = 2 * Math.PI * 34;

const doubling = (speed: number): string => {
  const s = 1 / speed;
  return `The picture doubles in size every ${s < 1 ? s.toFixed(2) : s.toFixed(1)} seconds`;
};

export class Dock {
  readonly element: HTMLElement;
  readonly controls: HTMLElement;
  private readonly caption = h('p', { class: 'caption', role: 'status' });
  private readonly dive: HTMLButtonElement;
  private readonly diveLabel = h('span', { class: 'sr' }, 'Dive');
  private readonly arc = svg('circle', { cx: 36, cy: 36, r: 34, class: 'arc', 'stroke-dasharray': RING, 'stroke-dashoffset': RING });
  private readonly turn: HTMLButtonElement;
  private readonly speed: HTMLButtonElement;
  private readonly slider: HTMLInputElement;
  private readonly sliderNote = h('p', {}, '');
  private readonly popover: HTMLElement;
  private shown = '';
  private offset = -1;

  constructor(private readonly app: App) {
    this.dive = h('button', { type: 'button', class: 'dive', title: 'Dive without end (Space)', 'aria-keyshortcuts': 'Space', click: () => app.toggleDive() },
      svg('svg', { viewBox: '0 0 72 72', class: 'ring', 'aria-hidden': 'true' }, svg('circle', { cx: 36, cy: 36, r: 34 }), this.arc),
      icon('dive'), this.diveLabel);
    this.turn = h('button', { type: 'button', class: 'round', title: 'Reverse (R)', 'aria-label': 'Reverse direction', 'aria-keyshortcuts': 'R', click: () => app.reverse() }, icon('climb'));
    this.slider = h('input', { type: 'range', min: '0', max: '1', step: '0.01', id: 'speed', 'aria-describedby': 'speed-note' });
    this.sliderNote.id = 'speed-note';
    this.slider.addEventListener('input', () => {
      app.set('speed', Math.round(SPEED.min * (SPEED.max / SPEED.min) ** Number(this.slider.value) * 100) / 100);
    });
    this.popover = h('div', { class: 'speed-popover', hidden: true }, h('label', { for: 'speed' }, 'Speed'), this.slider, this.sliderNote);
    this.speed = h('button', { type: 'button', class: 'round', title: 'Speed ([ and ])', 'aria-label': 'Speed', 'aria-expanded': 'false', click: () => this.openSpeed(!this.speedOpen) }, icon('speed'));
    this.controls = h('div', { class: 'controls' }, this.turn, this.push(-1), this.dive, this.push(1), this.speed);
    this.element = h('section', { class: 'dock', 'aria-label': 'Flight controls' }, this.popover, this.caption, this.controls);
    this.sync();
  }

  /** A button that zooms for as long as it is held down, or by one step when tapped. */
  private push(direction: 1 | -1): HTMLButtonElement {
    const { app } = this;
    let pressed = 0;
    const button = h('button', {
      type: 'button', class: 'round', title: direction > 0 ? 'Zoom in (+)' : 'Zoom out (\u2212)', 'aria-label': direction > 0 ? 'Zoom in' : 'Zoom out',
    }, icon(direction > 0 ? 'plus' : 'minus'));
    const end = (): void => {
      if (pressed === 0) return;
      const brief = performance.now() - pressed < 220;
      pressed = 0;
      app.push(0);
      if (brief) app.step(direction);
    };
    button.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      button.setPointerCapture(e.pointerId);
      pressed = performance.now();
      app.push(direction);
    });
    button.addEventListener('pointerup', end);
    button.addEventListener('pointercancel', end);
    button.addEventListener('lostpointercapture', end);
    // Keyboard activation arrives as a click without a pointer.
    button.addEventListener('click', (e) => { if (e.detail === 0) app.step(direction); });
    return button;
  }

  openSpeed(open: boolean): void {
    this.popover.hidden = !open;
    this.speed.setAttribute('aria-expanded', String(open));
    if (open) this.slider.focus();
  }

  get speedOpen(): boolean {
    return !this.popover.hidden;
  }

  /** After a change of state. */
  sync(): void {
    const { autopilot, settings } = this.app;
    const active = autopilot.active;
    const rising = active && autopilot.direction < 0;
    setIcon(this.dive, active ? 'pause' : 'dive');
    setText(this.diveLabel, active ? 'Pause' : 'Dive');
    this.dive.dataset.active = String(active);
    setIcon(this.turn, rising ? 'dive' : 'climb');
    this.turn.title = rising ? 'Fall again (R)' : active ? 'Turn round and climb (R)' : 'Climb back out (R)';
    this.turn.setAttribute('aria-label', this.turn.title.slice(0, -4));
    this.slider.value = String(Math.log(settings.speed / SPEED.min) / Math.log(SPEED.max / SPEED.min));
    setText(this.sliderNote, doubling(settings.speed));
    this.slider.setAttribute('aria-valuetext', doubling(settings.speed));
  }

  /** Each frame, cheaply. */
  update(untouched: boolean): void {
    const { autopilot, voyage } = this.app;
    const busy = voyage.stage === 'preparing' || (autopilot.active && autopilot.phase === 'seeking');
    this.dive.dataset.busy = String(busy);
    const progress = busy ? 0.18 : autopilot.active ? autopilot.progress : 0;
    const offset = Math.round(RING * (1 - progress) * 10) / 10;
    if (offset !== this.offset) {
      this.offset = offset;
      this.arc.setAttribute('stroke-dashoffset', String(offset));
    }
    const text = this.narrate(untouched);
    const key = text.map((t) => (typeof t === 'string' ? t : `^${t.exponent}`)).join('');
    if (key !== this.shown) {
      this.shown = key;
      this.caption.replaceChildren(...text.flatMap((t) => (typeof t === 'string' ? [document.createTextNode(t)] : powerOfTen(null, t.exponent))));
    }
  }

  private narrate(untouched: boolean): (string | { exponent: number })[] {
    const { engine, autopilot, voyage, discovery, settings } = this.app;
    const { pyramid } = engine;
    const goal = voyage.destination;
    if (goal && voyage.stage !== 'idle') {
      const { exponent } = decimal(engine.camera.zoomForRadius(goal.radiusLog2));
      const name = goal.name.replace(/^The /, 'the ');
      const verb = voyage.stage === 'preparing' ? 'Computing' : 'On the way to';
      return exponent > 3 ? [`${verb} ${name} at `, { exponent }] : [`${verb} ${name}`];
    }
    if (autopilot.active) {
      const { leg, phase } = autopilot;
      if (phase === 'rising') return ['Climbing back out'];
      if (!leg) return ['Choosing a course'];
      const period = count(leg.nucleus.period);
      if (phase === 'arriving') return [`Arriving at a copy of the set, period ${period}`];
      if (engine.pace < 0.3) return ['Waiting for the picture to catch up'];
      const left = Math.max(1, Math.round(autopilot.remaining));
      return [`Heading for a copy of the set with period ${period}, ${count(left)} ${left === 1 ? 'doubling' : 'doublings'} away`];
    }
    if (pyramid.hole > 0.3) return ['Computing the reference orbit'];
    if (untouched) return ['Press and hold anywhere to fall in, or start a dive that never ends'];
    if (engine.moving) return [];
    if (!pyramid.settled) return pyramid.progress > 0.02 && pyramid.progress < 0.995 ? [`Refining, ${Math.floor(pyramid.progress * 100)}%`] : [];
    if (settings.sights && discovery.sights.length > 0) {
      const n = discovery.sights.length;
      return [n === 1 ? 'A copy of the set hides in this view. Select its ring to dive there' : `${n} copies of the set hide in this view. Select a ring to dive there`];
    }
    return [];
  }
}
