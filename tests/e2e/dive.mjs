/**
 * A long automatic dive from the home view, watched from inside the page.
 *
 *   npm run build && node tests/e2e/dive.mjs [--minutes=3]
 *
 * The depth has to keep growing, the view must not stay incomplete, memory must stay
 * bounded, the dive must turn round at once, and the picture it ends on must be exact.
 *
 * See browser.mjs for more options.
 */

import { check, finish, open, options, settle } from './browser.mjs';

const minutes = Number(options.minutes ?? 3);
/** Longest tolerable stretch of time with a part of the view missing, seconds. */
const HOLE = 0.5;

const { browser, context, page, complaints } = await open({ width: 640, height: 400, quality: 'balanced' });
const cdp = await context.newCDPSession(page);
/** performance.memory is rounded and rarely updated; the debugger reports the heap as it is. */
const heap = async () => (await cdp.send('Runtime.getHeapUsage')).usedSize;
await settle(page, 600);

await page.evaluate(() => {
  const samples = (window.__samples = []);
  const sample = () => {
    const { camera, pyramid, pace } = window.__engine;
    samples.push({
      t: performance.now(), zoom: camera.zoom, pace, hole: pyramid.hole, lag: pyramid.lag,
      resident: pyramid.resident, capacity: pyramid.capacity, heap: performance.memory?.usedJSHeapSize,
      stage: window.__app.voyage.stage, dive: window.__autopilot.active,
    });
  };
  sample();
  window.__sampler = setInterval(sample, 200);
});
await page.keyboard.press('Space');
console.log(`Diving for ${minutes} minutes, seed ${await page.evaluate(() => window.__autopilot.seed)}\n`);

const heaps = [];
const start = Date.now();
let reported = 0;
while (Date.now() - start < minutes * 60000) {
  await page.waitForTimeout(5000);
  heaps.push(await heap());
  if (Date.now() - start >= (reported + 1) * 60000) {
    reported++;
    const s = await page.evaluate(() => window.__samples.at(-1));
    console.log(`  minute ${reported}: 10^${(s.zoom * Math.log10(2)).toFixed(1)}, pace ${s.pace.toFixed(2)}, ${s.resident} of ${s.capacity} tiles, heap ${(heaps.at(-1) / 1e6).toFixed(0)} MB`);
  }
}
const samples = await page.evaluate(() => { clearInterval(window.__sampler); return window.__samples; });

const seconds = (samples.at(-1).t - samples[0].t) / 1000;
const last = samples.at(-1);
const paces = samples.map((s) => s.pace).sort((a, b) => a - b);
const mean = paces.reduce((a, b) => a + b, 0) / paces.length;

// Progress, minute by minute. A last piece of less than a minute joins the one before.
const gains = [];
const whole = Math.max(1, Math.floor(seconds / 60 + 0.05));
const deepest = (until) => samples.reduce((z, s) => (s.t - samples[0].t <= until * 1000 ? Math.max(z, s.zoom) : z), 0);
for (let m = 0; m < whole; m++) gains.push(deepest(m === whole - 1 ? Infinity : (m + 1) * 60) - deepest(m * 60));

// Stretches with holes: from the first sample that shows one to the first that does not.
let since = null;
let longest = 0;
let holes = 0;
let widest = 0;
let blind = 0;
samples.forEach((s, i) => {
  if (i > 0) blind = Math.max(blind, (s.t - samples[i - 1].t) / 1000);
  widest = Math.max(widest, s.hole);
  if (s.hole > 0) {
    if (since === null) { since = s.t; holes++; }
    longest = Math.max(longest, (s.t - since) / 1000);
  } else if (since !== null) {
    longest = Math.max(longest, (s.t - since) / 1000);
    since = null;
  }
});

const quarter = Math.max(1, Math.floor(heaps.length / 4));
const low = Math.min(...heaps.slice(0, quarter));
const late = Math.min(...heaps.slice(-quarter));
const most = Math.max(...samples.map((s) => s.resident));
const mb = (b) => `${(b / 1e6).toFixed(0)} MB`;

console.log(`\ndepth 10^${(last.zoom * Math.log10(2)).toFixed(1)} (${last.zoom.toFixed(0)} octaves) after ${seconds.toFixed(0)} s`);
console.log(`mean speed ${(last.zoom / seconds).toFixed(2)} octaves per second`);
console.log(`pace: mean ${mean.toFixed(2)}, median ${paces[paces.length >> 1].toFixed(2)}, lowest ${paces[0].toFixed(2)}`);
console.log(`${samples.length} samples, at most ${blind.toFixed(2)} s apart\n`);

check('the depth keeps growing', gains.every((g) => g > 1), `octaves gained per minute: ${gains.map((g) => g.toFixed(0)).join(', ')}`);
check('the dive is still running', last.dive && samples.every((s) => s.stage === 'idle'));
check('the view never has holes for more than half a second', longest <= HOLE,
  `longest ${longest.toFixed(2)} s, ${holes} stretches, at worst ${(widest * 100).toFixed(1)} % of the view`);
check('resident tiles never exceed the capacity', samples.every((s) => s.resident <= s.capacity), `at most ${most} of ${last.capacity}`);
// A leak would show as a floor that keeps rising. Allow for caches that are still filling.
check('the heap does not grow without bound', late < 2 * low + 50e6,
  `minimum of the first quarter ${mb(low)}, of the last ${mb(late)}, peak ${mb(Math.max(...heaps))}`);

// --- turning round -----------------------------------------------------------
await page.evaluate(() => {
  window.__turn = new Promise((resolve) => {
    addEventListener('keydown', () => {
      const from = performance.now();
      const watch = () => {
        const waited = performance.now() - from;
        if (window.__engine.camera.zoomSpeed < 0 || waited > 5000) resolve({ waited, speed: window.__engine.camera.zoomSpeed });
        else requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    }, { once: true, capture: true });
  });
});
await page.keyboard.press('r');
const turn = await page.evaluate(() => window.__turn);
check('R turns the camera round within half a second', turn.speed < 0 && turn.waited <= 500, `${turn.waited.toFixed(0)} ms`);

// --- exactness of the picture it stops on -------------------------------------
await page.waitForTimeout(2000);
await page.keyboard.press('Space');
const took = await settle(page, 900);
const stopped = await page.evaluate(() => window.__engine.camera.zoom);
const verdict = await page.evaluate(() => window.__app.verify(48));
check('after stopping, no pixel is wrong', !!verdict && verdict.wrong === 0 && verdict.points > 0,
  verdict ? `at 10^${(stopped * Math.log10(2)).toFixed(1)}: ${verdict.points - verdict.wrong} of ${verdict.points} exact, ${verdict.undecidable} undecidable, off by at most ${verdict.shift.toFixed(4)} pixels, ${verdict.digits} digits, finished after ${took.toFixed(1)} s` : 'nothing to check');
check('nothing was logged as a warning or an error', complaints.length === 0, complaints[0] ?? '');
await browser.close();
finish();
