/** Rings around the minibrots that hide in the current view. */

import type { App } from '../app/app';
import type { Sight } from '../app/discovery';
import { h } from './dom';
import { count } from './format';

export class Sights {
  readonly element = h('div', { class: 'sights' });
  private rings: { sight: Sight; button: HTMLButtonElement }[] = [];

  /** @param controls parts of the interface that must stay free */
  constructor(private readonly app: App, private readonly controls: readonly Element[]) {}

  sync(): void {
    const taken = this.controls.map((c) => c.getBoundingClientRect());
    const { camera } = this.app.engine;
    const sights = this.app.discovery.sights.filter(({ point }) => {
      const { x, y } = camera.locate(point);
      const [a, b] = [camera.w / 2 + x, camera.h / 2 - y];
      return !taken.some((r) => a > r.left - 14 && a < r.right + 14 && b > r.top - 14 && b < r.bottom + 14);
    });
    this.rings.forEach((r) => r.button.remove());
    this.rings = sights.map((sight, i) => {
      const button = h('button', {
        type: 'button', class: 'sight', style: `--order: ${i}`,
        'aria-label': `Dive to the copy of the set with period ${count(sight.find.period)}`, click: () => void this.app.visit(sight),
      }, h('span', {}, `Period ${count(sight.find.period)}`));
      this.element.append(button);
      return { sight, button };
    });
    this.place();
  }

  place(): void {
    const { camera } = this.app.engine;
    for (const { sight, button } of this.rings) {
      const { x, y } = camera.locate(sight.point);
      button.style.transform = `translate(${(camera.w / 2 + x).toFixed(1)}px, ${(camera.h / 2 - y).toFixed(1)}px)`;
    }
  }
}
