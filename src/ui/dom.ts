/** Small helpers for building the interface without a framework. */

export type Child = Node | string | null | false;
type Props = Record<string, string | number | boolean | null | ((e: Event) => void)>;

/** Create an element. Functions become listeners, everything else attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === 'function') el.addEventListener(name, value);
    else if (value === true) el.setAttribute(name, '');
    else if (value !== false && value !== null) el.setAttribute(name, String(value));
  }
  el.append(...children.filter((c): c is Node | string => c !== null && c !== false));
  return el;
}

const SVG = 'http://www.w3.org/2000/svg';

export function svg(tag: string, attributes: Record<string, string | number>, ...children: Node[]): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, String(value));
  el.append(...children);
  return el;
}

/** Line icons on a 24-unit grid. */
const ICONS = {
  minus: 'M6 12h12',
  plus: 'M6 12h12M12 6v12',
  dive: 'M6.5 7.5 12 13l5.5-5.5M6.5 12.5 12 18l5.5-5.5',
  climb: 'M6.5 16.5 12 11l5.5 5.5M6.5 11.5 12 6l5.5 5.5',
  pause: 'M9 6.5v11M15 6.5v11',
  speed: 'M5 17.5a8.2 8.2 0 1 1 14 0M12 14l3.6-5',
  home: 'M4.5 11.5 12 5l7.5 6.5M7 9.8V19h10V9.8',
  back: 'M14.5 6l-6 6 6 6',
  forward: 'M9.5 6l6 6-6 6',
  discover: 'M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0ZM15.6 8.4l-2.1 5.1-5.1 2.1 2.1-5.1Z',
  places: 'M7 4.5h10V20l-5-4.2L7 20Z',
  colour: 'M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0ZM12 3.5v17M12 8l5.6-1.4M12 12h8.5M12 16l5.6 1.4',
  rendering: 'M4 8h8.5M17 8h3M4 16h3M11.5 16H20M17 8a2.2 2.2 0 1 1-4.4 0A2.2 2.2 0 0 1 17 8ZM11.4 16A2.2 2.2 0 1 1 7 16a2.2 2.2 0 0 1 4.4 0Z',
  export: 'M12 14.5v-10M7.8 8.7 12 4.5l4.2 4.2M5 14v5.5h14V14',
  help: 'M9.3 9.4a2.8 2.8 0 1 1 4.2 2.4c-1 .6-1.5 1.1-1.5 2.2M12 17.4v.1',
  cinema: 'M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4',
  close: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  remove: 'M5 7.2h14M10 7V5h4v2M7.2 7.2 8 19h8l.8-11.8',
} as const;

export type IconName = keyof typeof ICONS;

export const icon = (name: IconName): SVGElement =>
  svg('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' }, svg('path', { d: ICONS[name] }));

export function setIcon(button: Element, name: IconName): void {
  const path = button.querySelector('.icon path');
  if (path && path.getAttribute('d') !== ICONS[name]) path.setAttribute('d', ICONS[name]);
}

/** Only touch the document when something changed. */
export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** A power of ten, or a plain number while it is short. */
export function powerOfTen(mantissa: string | null, exponent: number): Node[] {
  const sup = h('sup', {}, String(exponent).replace('-', '\u2212'));
  return mantissa === null ? [document.createTextNode('10'), sup] : [document.createTextNode(`${mantissa} \u00d7 10`), sup];
}

/** A switch with a label and an explanation. */
export function toggle(label: string, note: string, on: boolean, change: (on: boolean) => void): HTMLElement {
  const button = h('button', { type: 'button', role: 'switch', class: 'switch', 'aria-checked': String(on) },
    h('span', { class: 'switch-text' }, h('span', {}, label), h('small', {}, note)), h('span', { class: 'switch-track' }));
  button.addEventListener('click', () => {
    const next = button.getAttribute('aria-checked') !== 'true';
    button.setAttribute('aria-checked', String(next));
    change(next);
  });
  return button;
}

/** A row of tabs over one body of content; the arrow keys step through them. */
export function tabs<T extends string>(label: string, entries: readonly (readonly [T, string])[], body: string, show: (id: T) => void): { element: HTMLElement; select(id: T): void } {
  const element = h('div', { class: 'tabs', role: 'tablist', 'aria-label': label });
  const buttons = new Map<T, HTMLButtonElement>();
  let selected = entries[0]![0];
  for (const [id, name] of entries) {
    const b = h('button', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': body, click: () => show(id) }, name);
    buttons.set(id, b);
    element.append(b);
  }
  element.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const i = entries.findIndex(([id]) => id === selected);
    const next = entries[(i + step + entries.length) % entries.length]![0];
    show(next);
    buttons.get(next)!.focus();
  });
  return {
    element,
    select(id) {
      selected = id;
      for (const [other, b] of buttons) {
        b.setAttribute('aria-selected', String(other === id));
        b.tabIndex = other === id ? 0 : -1;
      }
    },
  };
}
