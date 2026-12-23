/** The sheet at the side of the picture that holds one page of settings at a time. */

import { h, icon } from './dom';

export interface Page {
  id: string;
  title: string;
  element: HTMLElement;
  opened?(): void;
  closed?(): void;
  /** Something in the application changed. */
  sync?(): void;
  /** Several times a second while the page is open. */
  tick?(now: number): void;
}

export class Panel {
  readonly element: HTMLElement;
  page: Page | null = null;
  private readonly heading = h('h2', { id: 'panel-title', tabindex: '-1' });
  private readonly content = h('div', { class: 'panel-content' });
  private trigger: HTMLElement | null = null;

  constructor(private readonly changed: () => void) {
    this.element = h('aside', { class: 'panel', hidden: true, 'aria-labelledby': 'panel-title' },
      h('header', {}, this.heading, h('button', { type: 'button', class: 'quiet', 'aria-label': 'Close', title: 'Close (Esc)', click: () => this.close() }, icon('close'))),
      this.content);
  }

  toggle(page: Page): void {
    if (this.page === page) this.close();
    else this.open(page);
  }

  open(page: Page): void {
    if (this.page === page) return;
    if (this.page) this.page.closed?.();
    else this.trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.page = page;
    this.heading.textContent = page.title;
    this.content.replaceChildren(page.element);
    this.element.dataset.page = page.id;
    this.element.hidden = false;
    this.content.scrollTop = 0;
    page.opened?.();
    this.heading.focus({ preventScroll: true });
    this.changed();
  }

  close(): void {
    if (!this.page) return;
    const inside = this.element.contains(document.activeElement);
    this.page.closed?.();
    this.page = null;
    this.element.hidden = true;
    if (inside) this.trigger?.focus({ preventScroll: true });
    this.trigger = null;
    this.changed();
  }
}
