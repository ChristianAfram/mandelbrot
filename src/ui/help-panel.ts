/** How to fly, and what it is that one flies through. */

import { h } from './dom';
import type { Page } from './panel';

const KEYS: readonly (readonly [keys: string[], what: string])[] = [
  [['Space'], 'Start or pause the dive'],
  [['R'], 'Reverse at once'],
  [['[', ']'], 'Slower, faster'],
  [['+', '\u2212'], 'Zoom in, zoom out'],
  [['W', 'A', 'S', 'D'], 'Move, also with the arrow keys'],
  [[',', '.'], 'Roll the camera'],
  [['N'], 'Discover a new place'],
  [['B'], 'Bookmark this view'],
  [['X'], 'Save this view as a picture or a film'],
  [['Backspace'], 'Back, with Shift forward'],
  [['H'], 'Reset the view'],
  [['P'], 'Next palette, with Shift the one before'],
  [['V'], 'Check the picture against exact arithmetic'],
  [['C'], 'Cinema, without any controls'],
  [['F'], 'Fullscreen'],
];

const HANDS: readonly (readonly [how: string, what: string])[] = [
  ['Press and hold', 'Fall towards the pointer. With the right button or Shift, climb'],
  ['Wheel or pinch', 'Zoom about the pointer'],
  ['Drag', 'Move the picture'],
  ['Twist two fingers', 'Roll the camera'],
  ['Double-click', 'Glide closer'],
];

export class HelpPanel implements Page {
  readonly id = 'help';
  readonly title = 'Help';
  readonly element = h('div', {},
    h('dl', { class: 'keys' }, ...HANDS.flatMap(([how, what]) => [h('dt', {}, how), h('dd', {}, what)])),
    h('h3', {}, 'Keyboard'),
    h('dl', { class: 'keys' }, ...KEYS.flatMap(([keys, what]) => [h('dt', {}, ...keys.map((k) => h('kbd', {}, k))), h('dd', {}, what)])),
    h('h3', {}, 'What you are looking at'),
    h('p', {}, 'Take a point c, start at zero, and keep replacing z by z\u00b2 + c. If the numbers stay small for ever, the point belongs to the Mandelbrot set and is black. If they run away, its colour shows how soon, and how close to the set it lies.'),
    h('p', {}, 'Every pixel is computed that way, however deep you go: one orbit per view is followed with as many digits as the depth demands, and the graphics card tracks the tiny difference to it for every pixel. Where that takes longer, the dive slows down. What ends it is time or memory, never a switch to invented detail.'),
  );
}
