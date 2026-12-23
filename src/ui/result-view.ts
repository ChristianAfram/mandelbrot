/**
 * A finished file shown on the page itself, for where the page may not save files
 * on its own: the browser's own menu still can.
 */

import type { Outcome } from '../export/studio';
import { h, icon } from './dom';

export type Ready = Extract<Outcome, { state: 'ready' }>;

export class ResultView {
  readonly element: HTMLElement;
  private readonly hint = h('p', { id: 'result-hint' });
  private readonly stage = h('div', { class: 'result-stage' });
  private readonly leave: HTMLButtonElement;
  private url: string | null = null;

  constructor(private readonly closed: () => void) {
    this.leave = h('button', { type: 'button', class: 'quiet', 'aria-label': 'Close', title: 'Close (Esc)', click: () => this.close() }, icon('close'));
    this.element = h('section', { class: 'result', role: 'dialog', 'aria-labelledby': 'result-hint', hidden: true },
      h('header', {}, this.hint, this.leave), this.stage);
  }

  get shown(): boolean {
    return this.url !== null;
  }

  show({ name, kind, url }: Ready): void {
    this.release();
    this.url = url;
    const film = kind === 'film';
    this.hint.textContent = `This page may not save files by itself. Right-click the ${film ? 'film' : 'picture'} and choose Save ${film ? 'video' : 'image'} as.`;
    this.stage.replaceChildren(film
      ? h('video', { src: url, controls: true, loop: true, playsinline: true, 'aria-label': name })
      : h('img', { src: url, alt: name }));
    this.element.hidden = false;
    this.leave.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.shown) return;
    this.release();
    this.element.hidden = true;
    this.closed();
  }

  /** Let go of the file that was on show. */
  private release(): void {
    if (this.url === null) return;
    this.stage.replaceChildren();
    URL.revokeObjectURL(this.url);
    this.url = null;
  }
}
