/** Quality settings, a look into the engine room, and the proof that nothing is made up. */

import type { App, Verdict } from '../app/app';
import { QUALITIES, type QualityId } from '../engine';
import { Strategy } from '../gpu/iterator';
import { h, setText, toggle } from './dom';
import { count } from './format';
import type { Page } from './panel';

const ARITHMETIC: Record<Strategy, string> = {
  [Strategy.Direct]: 'Direct, 32-bit',
  [Strategy.Perturbed]: 'Perturbation, 32-bit',
  [Strategy.Extended]: 'Perturbation, extended range',
};

const ROWS = ['Arithmetic', 'Coordinates', 'Reference orbit', 'Iterations in view', 'Tiles in memory', 'GPU time per frame', 'Frame rate'] as const;

export class RenderingPanel implements Page {
  readonly id = 'rendering';
  readonly title = 'Rendering';
  readonly element: HTMLElement;
  private readonly cells = new Map<string, HTMLElement>();
  private readonly verdict = h('p', { class: 'verdict', role: 'status' });
  private readonly check: HTMLButtonElement;
  private readonly radios: HTMLInputElement[] = [];
  private last = 0;

  constructor(private readonly app: App) {
    const quality = h('div', { class: 'choices', role: 'radiogroup', 'aria-label': 'Quality' }, ...(Object.keys(QUALITIES) as QualityId[]).map((id) => {
      const q = QUALITIES[id];
      const radio = h('input', { type: 'radio', name: 'quality', value: id, class: 'sr', change: () => app.set('quality', id) });
      this.radios.push(radio);
      return h('label', { class: 'choice' }, radio, h('span', {}, q.name), h('small', {}, q.note));
    }));
    this.check = h('button', { type: 'button', class: 'button', click: () => void this.verify() }, 'Check this picture');
    this.element = h('div', {},
      quality,
      toggle('Camera sway', 'Rolls and drifts a little during a dive', app.settings.sway, (on) => app.set('sway', on)),
      toggle('Rings around copies of the set', 'Shown once the view comes to rest', app.settings.sights, (on) => app.set('sights', on)),
      h('h3', {}, 'Engine'),
      h('dl', { class: 'engine' }, ...ROWS.flatMap((name) => {
        const dd = h('dd', {}, '\u2013');
        this.cells.set(name, dd);
        return [h('dt', {}, name), dd];
      })),
      h('h3', {}, 'Proof'),
      h('p', { class: 'hint' }, 'Compares random pixels with plain iteration of z\u00b2 + c at full precision, without any of the shortcuts used for speed.'),
      this.check, this.verdict,
    );
  }

  sync(): void {
    for (const r of this.radios) r.checked = r.value === this.app.settings.quality;
  }

  opened(): void {
    this.last = 0;
    this.verdict.replaceChildren();
  }

  tick(now: number): void {
    if (now - this.last < 250) return;
    this.last = now;
    const { engine } = this.app;
    const { camera, pyramid, refs, governor, strategy } = engine;
    const set = (name: (typeof ROWS)[number], text: string): void => setText(this.cells.get(name)!, text);
    const bits = camera.center.prec;
    set('Arithmetic', ARITHMETIC[strategy]);
    set('Coordinates', `${count(bits)} bits, ${count(Math.floor(bits * Math.log10(2)))} digits`);
    const ref = strategy === Strategy.Direct ? null : refs.pick(camera.center, pyramid.targetLevel(engine.renderView(camera.view)), 0);
    set('Reference orbit', ref ? `${count(ref.length)} steps${ref.period > 0 ? ', closed' : ''}` : strategy === Strategy.Direct ? 'Not needed' : 'On its way');
    let deepest = 0;
    pyramid.survey(engine.renderView(camera.view), (c) => { if (c.hi > deepest && c.hi < 0xfffffff0) deepest = c.hi; });
    set('Iterations in view', deepest > 0 ? `up to ${count(deepest)}` : '\u2013');
    set('Tiles in memory', `${count(pyramid.resident)} of ${count(pyramid.capacity)}`);
    set('GPU time per frame', governor.timed ? `${(governor.iterMs + governor.drawMs).toFixed(1)} ms` : 'Not reported here');
    set('Frame rate', `${Math.round(engine.fps)} per second`);
  }

  async verify(): Promise<void> {
    this.check.disabled = true;
    this.verdict.textContent = 'Computing at full precision';
    delete this.verdict.dataset.wrong;
    try {
      const v = await this.app.verify();
      this.verdict.textContent = v ? describe(v) : 'There is no finished part of the picture to check yet. Try again in a moment.';
      if (v && v.wrong > 0) this.verdict.dataset.wrong = '';
    } catch {
      this.verdict.textContent = 'The check was interrupted. Try again.';
    }
    this.check.disabled = false;
  }
}

export function describe(v: Verdict): string {
  const effort = `with ${count(v.digits)}-digit numbers and ${count(v.iterations)} iterations`;
  const skipped = v.undecidable > 0 ? ` ${count(v.undecidable)} more lie on the boundary itself, where no finite number of digits decides.` : '';
  if (v.points === 0) return `All ${count(v.undecidable)} pixels picked lie on the boundary itself. Try again for others.`;
  if (v.wrong > 0) return `${v.wrong} of ${v.points} pixels differ from the exact result, ${effort}.${skipped}`;
  // Rounding moves points a little, so this is the honest way to say how exact a value is.
  const shift = v.worst > 0 ? ` Each has the exact value of a point less than ${(Math.floor(v.shift * 1000 + 1) / 1000).toFixed(3)} pixels away.` : '';
  return `${v.points} of ${v.points} pixels are right, ${effort}.${shift}${skipped}`;
}
