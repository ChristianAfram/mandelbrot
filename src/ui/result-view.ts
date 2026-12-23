/**
 * A finished file shown on the page itself, for where the page may not save files
 * on its own: whoever embeds it may offer to, and the browser's own menu still can.
 */

import type { Outcome } from '../export/studio';
import { saverOfHost, type Saved } from '../platform/files';
import { h, icon } from './dom';

export type Ready = Extract<Outcome, { state: 'ready' }>;

export class ResultView {
  readonly element: HTMLElement;
  private readonly hint = h('p', { id: 'result-hint', role: 'status' });
  private readonly stage = h('div', { class: 'result-stage' });
  private readonly save = h('button', { type: 'button', class: 'button', hidden: true }, 'Save');
  private readonly leave: HTMLButtonElement;
  private url: string | null = null;

  constructor(private readonly closed: () => void) {
    this.leave = h('button', { type: 'button', class: 'quiet', 'aria-label': 'Close', title: 'Close (Esc)', click: () => this.close() }, icon('close'));
    this.element = h('section', { class: 'result', role: 'dialog', 'aria-labelledby': 'result-hint', hidden: true },
      h('header', {}, this.hint, h('div', {}, this.save, this.leave)), this.stage);
  }

  get shown(): boolean {
    return this.url !== null;
  }

  show({ name, kind, file }: Ready): void {
    this.release();
    const url = URL.createObjectURL(file);
    this.url = url;
    const film = kind === 'film';
    const byHand = `This page may not save files by itself. Right-click the ${film ? 'film' : 'picture'} and choose Save ${film ? 'video' : 'image'} as.`;
    this.hint.textContent = byHand;
    this.stage.replaceChildren(film
      ? h('video', { src: url, controls: true, loop: true, playsinline: true, 'aria-label': name })
      : h('img', { src: url, alt: name }));
    this.save.hidden = true;
    this.element.hidden = false;
    this.leave.focus({ preventScroll: true });

    void saverOfHost().then((saver) => {
      if (!saver || this.url !== url) return;
      const news: Record<Saved, string> = {
        saved: `Saved ${name}`, declined: `Your ${kind} is ready`, busy: 'Too many files at once. Try again in a moment.', impossible: byHand,
      };
      this.hint.textContent = news.declined;
      this.save.hidden = false;
      this.save.onclick = async () => {
        const outcome = await saver(name, file);
        if (this.url !== url) return;
        this.hint.textContent = news[outcome];
        this.save.hidden = outcome === 'impossible';
      };
    });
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
    this.save.onclick = null;
    URL.revokeObjectURL(this.url);
    this.url = null;
  }
}
