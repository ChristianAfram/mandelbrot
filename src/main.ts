import { App } from './app/app';
import { decodeLink } from './app/link';
import { onDrop } from './export/note';
import { platform } from './platform';
import { h } from './ui/dom';
import { Interface } from './ui/interface';
import './ui/style.css';

const root = document.getElementById('app')!;
const surface = document.getElementById('view') as HTMLCanvasElement;

function fail(reason: string | null): void {
  root.querySelector('.failure')?.remove();
  if (reason === null) return;
  root.append(h('div', { class: 'failure', role: 'alert' },
    h('h1', {}, 'The graphics engine has stopped'),
    h('p', {}, reason),
    h('p', {}, platform.desktop
      ? 'It needs a graphics driver with WebGL2, that is, OpenGL ES 3 or Direct3D 11. Updating the driver usually helps.'
      : 'This page needs WebGL2. Check that hardware acceleration is switched on in the browser settings, then load the page again.')));
}

try {
  const app = new App(surface);
  app.onFailure = fail;
  const ui = new Interface(app, root, surface);
  window.addEventListener('resize', () => app.engine.resize());
  app.engine.start();
  // A link leads straight to its place, also when it arrives on a page that is open.
  const follow = (): void => {
    if (!app.studio.job && decodeLink(location.hash)) app.goTo(location.hash);
  };
  window.addEventListener('hashchange', follow);
  follow();
  // So does a picture or film that was made here.
  onDrop((note) => {
    if (app.studio.job) return;
    if (note === null || !app.goTo(note)) app.onMessage?.('This file does not say where it was taken.');
  });
  // Hours of work should not end with a slip of the finger.
  window.addEventListener('beforeunload', (e) => {
    if (app.studio.job) e.preventDefault();
  });
  // The desktop application wants to know whether its window works.
  let since = 0;
  const watch = (now: number): void => {
    if (since === 0 && app.engine.pyramid.finished > 0) since = now;
    if (since > 0 && now - since > 3000) platform.alive();
    else requestAnimationFrame(watch);
  };
  requestAnimationFrame(watch);
  // For tests, and for the curious.
  Object.assign(window, { __app: app, __engine: app.engine, __autopilot: app.autopilot, __ui: ui, __platform: platform });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
