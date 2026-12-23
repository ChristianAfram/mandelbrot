/**
 * Makes a picture and films with the real application, and looks at the files with
 * the browser's own decoders: is the picture the view that was on the screen, does the
 * film start with the whole set and end at the view, and do both know their place?
 *
 *   npm run build && node tests/e2e/export.mjs [--keep=directory]
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { check, finish, open, options, settle } from './browser.mjs';

const { browser, page, complaints } = await open({ width: 1100, height: 620, quality: 'balanced' });
if (options.keep) mkdirSync(String(options.keep), { recursive: true });
// Without a file dialog the page downloads its files.
await page.evaluate(() => { window.showSaveFilePicker = undefined; });

/** Run one job of the studio and hand its file back to the page as `window.file`. */
async function make(kind, settings, during) {
  const start = Date.now();
  const incoming = page.waitForEvent('download', { timeout: 600_000 });
  incoming.catch(() => {});
  const outcome = page.evaluate(async ([k, s]) => {
    // Keep a hand on the file, which otherwise only goes to the disk.
    const create = URL.createObjectURL;
    URL.createObjectURL = (blob) => {
      window.file = blob;
      return create.call(URL, blob);
    };
    try {
      return await window.__app.studio[k](s);
    } finally {
      URL.createObjectURL = create;
    }
  }, [kind, settings]);
  await during?.();
  const result = await outcome;
  if (result?.state === 'saved') {
    const download = await incoming;
    if (options.keep) await download.saveAs(join(String(options.keep), download.suggestedFilename()));
  }
  return { ...result, seconds: (Date.now() - start) / 1000 };
}

/** Mean and worst difference between two pictures, after averaging blocks of 8 x 8 px of a 640 px wide version. 0..255 */
const COMPARE = `(a, b) => {
  const at = (image) => {
    const c = new OffscreenCanvas(640, 360);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    g.drawImage(image, 0, 0, 640, 360);
    const d = g.getImageData(0, 0, 640, 360).data;
    const out = new Float32Array(80 * 45 * 3);
    for (let y = 0; y < 360; y++) for (let x = 0; x < 640; x++) for (let k = 0; k < 3; k++) {
      out[((y >> 3) * 80 + (x >> 3)) * 3 + k] += d[(y * 640 + x) * 4 + k] / 64;
    }
    return out;
  };
  const p = at(a), q = at(b);
  let sum = 0, worst = 0;
  for (let i = 0; i < p.length; i++) {
    const e = Math.abs(p[i] - q[i]);
    sum += e;
    worst = Math.max(worst, e);
  }
  return { mean: sum / p.length, worst };
}`;

/** Keep what is on the screen as `window.seen`. */
const look = () => page.evaluate(async () => {
  const { __engine: engine } = window;
  engine.exposure.snap();
  engine.paint(performance.now(), engine.renderView(engine.camera.view), false);
  window.seen = await createImageBitmap(engine.canvas);
});

const film = (at) => page.evaluate(async ([time, compare]) => {
  const video = document.createElement('video');
  video.muted = true;
  video.src = URL.createObjectURL(window.file);
  await new Promise((r, x) => { video.onloadeddata = r; video.onerror = () => x(new Error(video.error?.message)); });
  const { duration, videoWidth: w, videoHeight: h } = video;
  video.currentTime = time < 0 ? duration + time : time;
  await new Promise((r) => { video.onseeked = r; });
  // Being there does not mean that the picture is decoded, and not even readyState can be relied on.
  let picture = null;
  for (let k = 0; !picture; k++) {
    picture = await createImageBitmap(video).catch((e) => { if (k > 200) throw e; });
    if (!picture) await new Promise((r) => setTimeout(r, 50));
  }
  URL.revokeObjectURL(video.src);
  return { duration, w, h, ...(0, eval)(compare)(picture, window.seen) };
}, [at, COMPARE]);

// ---------------------------------------------------------------------------

await settle(page);
await look();

/** Compare the picture in the latest file with the screen. */
const differs = () => page.evaluate(async (compare) => {
  const image = await createImageBitmap(window.file);
  return { w: image.width, h: image.height, ...(0, eval)(compare)(image, window.seen) };
}, COMPARE);
const told = ({ mean, worst }) => `mean ${mean.toFixed(2)}, worst ${worst.toFixed(1)} of 255`;

// As large as the window, so nothing may differ, and still made of four parts.
const screen = { shape: 'screen', size: 1100 };
const home = await make('picture', screen);
check('a picture of the whole set is saved', home.state === 'saved', `${home.name ?? home.message}, ${home.seconds.toFixed(1)} s`);
const whole = await differs();
check('it has the right size', whole.w === 1100 && whole.h === 620, `${whole.w} x ${whole.h}`);
check('it shows what was on the screen', whole.mean < 1 && whole.worst < 20, told(whole));

// Somewhere with detail all over, turned, and deep enough for perturbation.
await page.evaluate(() => window.__app.goTo('-0.743643887037158704752191506114774 0.131825904205311970493132056385139 1e5 roll 0.35'));
await page.waitForFunction(() => window.__app.voyage.stage === 'idle' && !window.__engine.camera.moving, null, { timeout: 60_000 });
await settle(page, 300);
await look();
const before = await page.evaluate(() => window.__app.location);
await page.evaluate(() => { window.screenshot = window.seen; });

const deep = await make('picture', screen);
check('a picture of a deep view is saved', deep.state === 'saved', `${deep.name ?? deep.message}, ${deep.seconds.toFixed(1)} s`);
const same = await differs();
check('it shows what was on the screen', same.mean < 2 && same.worst < 30, told(same));

const plunge = { shape: 'screen', size: 550, fps: 30, speed: 8, direction: 'in' };
await make('picture', { shape: 'screen', size: 550 });
await page.evaluate(async () => { window.seen = await createImageBitmap(window.file); });
const down = await make('film', plunge);
check('a film is saved', down.state === 'saved', `${down.name ?? down.message}, ${down.seconds.toFixed(1)} s`);
if (down.state === 'saved') {
  const end = await film(-0.02);
  const expected = await page.evaluate((s) => window.__app.studio.duration(s), plunge);
  check('it plays', end.w === 550 && end.h === 310 && Math.abs(end.duration - expected) < 0.1, `${end.w} x ${end.h}, ${end.duration.toFixed(2)} s`);
  // The film's exposure adapts along the way, and its codec takes its toll.
  check('it ends at the view', end.mean < 6, told(end));
}

const cut = await make('film', { shape: 'square', size: 320, fps: 30, speed: 1, direction: 'out' }, async () => {
  await page.waitForFunction(() => window.__app.studio.job?.done > 20, null, { timeout: 300_000 });
  await page.evaluate(() => window.__app.studio.stop(true));
});
check('a film that is stopped can be kept', cut.state === 'saved', cut.message ?? '');
if (cut.state === 'saved') {
  const part = await film(0);
  check('it plays as far as it got', part.w === 320 && part.h === 320 && part.duration > 0.6 && part.duration < 10, `${part.duration.toFixed(2)} s`);
}

const dropped = await make('picture', { shape: 'tall', size: 3840 }, async () => {
  await page.waitForFunction(() => window.__app.studio.job?.done > 0, null, { timeout: 120_000 });
  await page.evaluate(() => window.__app.studio.stop(false));
});
check('a picture can be abandoned', dropped.state === 'discarded', dropped.message ?? '');

// Not even at the last moment is a file kept that is not wanted any more.
const late = await make('picture', { shape: 'square', size: 320 }, async () => {
  await page.evaluate(() => {
    const { studio } = window.__app;
    const tell = studio.onChange;
    studio.onChange = () => {
      if (studio.job?.closing) studio.stop(false);
      if (!studio.job) studio.onChange = tell;
      tell();
    };
  });
});
check('nor is it kept if it was abandoned just before the end', late.state === 'discarded', late.message ?? '');

// The graphics driver may be reset in the middle, and be back at once.
const reset = await make('film', { shape: 'square', size: 320, fps: 30, speed: 1, direction: 'out' }, async () => {
  await page.waitForFunction(() => window.__app.studio.job?.done > 5, null, { timeout: 300_000 });
  await page.evaluate(async () => {
    const lose = window.__engine.gl.getExtension('WEBGL_lose_context');
    lose.loseContext();
    await new Promise((r) => setTimeout(r, 0));
    lose.restoreContext();
  });
});
check('a film with a hole in it is not called complete', reset.state === 'failed' && /reset/.test(reset.message), `${reset.state}, ${reset.message}`);
check('the screen has its engine back', await page.evaluate(() => !window.__engine.claimed && !window.__engine.lost && window.__app.studio.job === null));

await settle(page, 300);
const after = await page.evaluate(() => window.__app.location);
check('the view is where it was', before === after);
const live = await page.evaluate(async (compare) => {
  const { __engine: engine } = window;
  engine.exposure.snap();
  engine.paint(performance.now(), engine.renderView(engine.camera.view), false);
  return (0, eval)(compare)(await createImageBitmap(engine.canvas), window.screenshot);
}, COMPARE);
check('and looks as it did', live.mean < 0.8 && live.worst < 20, told(live));
check('no errors or warnings', complaints.length === 0, complaints.slice(0, 3).join(' | '));

await browser.close();
finish();
