/**
 * What is being made, and how far along it is. While it is on screen it is all
 * there is: nothing behind it can be touched.
 */

import type { App } from '../app/app';
import type { Job } from '../export/studio';
import { h, setText } from './dom';
import { count, period } from './format';

export class JobCard {
  readonly element: HTMLElement;
  private readonly heading = h('h2', { id: 'job-title' });
  private readonly name = h('p', { class: 'job-name' });
  private readonly fill = h('span');
  private readonly bar = h('div', { class: 'progress', role: 'progressbar', 'aria-label': 'Progress', 'aria-valuemin': 0 }, this.fill);
  private readonly tally = h('span');
  private readonly left = h('span');
  private readonly keep: HTMLButtonElement;
  private readonly discard: HTMLButtonElement;
  private readonly card: HTMLElement;
  private job: Job | null = null;
  /** `stop` has been called for the current job. */
  private stopped = false;

  constructor(app: App) {
    const stop = (keep: boolean): void => {
      this.stopped = true;
      this.card.focus({ preventScroll: true });
      app.studio.stop(keep);
      // The studio may have finished with the job by now.
      if (this.job) this.show(this.job);
    };
    this.keep = h('button', { type: 'button', class: 'button', click: () => stop(true) }, 'Stop and keep');
    this.discard = h('button', { type: 'button', class: 'button plain', click: () => stop(false) }, 'Discard');
    this.card = h('section', { class: 'job', role: 'dialog', 'aria-labelledby': 'job-title', tabindex: '-1' },
      this.heading, this.name, this.bar,
      h('p', { class: 'job-count' }, this.tally, this.left),
      h('div', { class: 'buttons' }, this.keep, this.discard));
    this.element = h('div', { class: 'studio', hidden: true }, this.card);
  }

  get shown(): boolean {
    return !this.element.hidden;
  }

  /** Bring the card up to date, or take it away. */
  show(job: Job | null): void {
    const fresh = job !== this.job;
    this.job = job;
    this.element.hidden = job === null;
    if (!job) return;
    if (fresh) this.stopped = false;
    const film = job.kind === 'film';
    setText(this.heading, film ? 'Making a film' : 'Making a picture');
    setText(this.name, job.name);
    const total = Math.max(1, job.total);
    const done = Math.min(total, Math.max(0, job.done));
    this.fill.style.width = `${(100 * done) / total}%`;
    const tally = `${count(done)} of ${count(total)} ${film ? 'frames' : 'parts'}`;
    this.bar.setAttribute('aria-valuemax', String(total));
    this.bar.setAttribute('aria-valuenow', String(done));
    this.bar.setAttribute('aria-valuetext', tally);
    setText(this.tally, tally);
    setText(this.left, job.closing ? 'Completing the file' : job.remaining === null ? '' : `${period(job.remaining)} left`);
    this.keep.hidden = !film;
    this.keep.disabled = this.stopped || job.closing;
    this.discard.disabled = this.stopped;
    // The card itself takes the focus, not a button: a stray key must not end anything.
    if (fresh) this.card.focus({ preventScroll: true });
  }
}
