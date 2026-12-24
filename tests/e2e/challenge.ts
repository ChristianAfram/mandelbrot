/**
 * The deep zoom challenge: one descent towards a nucleus beyond 10^1000, with a stop
 * at every depth of interest. At each of them:
 *
 *   detail       every screen pixel has samples of its own, and neighbouring pixels differ
 *                as much as they do near the surface
 *   exactness    random pixels have the value that plain z² + c in arbitrary precision gives for
 *                a point less than 1/64 of a pixel away
 *   response     the camera answers to the wheel in the next frame, and frames stay cheap
 *   coordinates  what is displayed, typed back in, leads to the same pixel; panning away
 *                and back ends on the identical point
 *
 *   npm run build && npx tsx tests/e2e/challenge.ts [--depths=1,2,3,6] [--points=24] [--pictures=directory] [--from=places.json]
 *
 * See browser.mjs for more options.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StoredSpot } from '../../src/explore/places';
import { crescale, precisionFor, type CPoint } from '../../src/math/bigfixed';
import { judge, type Sample } from '../../src/math/judge';
import { HOME } from '../../src/view/camera';
import { Brute } from '../support/brute';
import { check, finish, open, options, settle } from './browser.mjs';

const DEPTHS = [1, 2, 3, 6, 9, 12, 15, 20, 30, 50, 100, 200, 300, 500, 1000];
const STRATEGY = ['direct', 'perturbed', 'extended'];

const depths = options.depths ? String(options.depths).split(',').map(Number) : DEPTHS;
const count = Number(options.points ?? 24);
const pictures = options.pictures as string | undefined;
if (pictures) mkdirSync(pictures, { recursive: true });

const source = options.from ? String(options.from) : new URL('../../src/app/atlas/places.json', import.meta.url);
const places = JSON.parse(readFileSync(source, 'utf8')) as (StoredSpot & { shelf?: string })[];
// The way to the unreached place follows one bare thread, with little to see before the end.
const goal = places.filter((p) => p.shelf !== 'unreached').reduce((a, b) => (b.r < a.r ? b : a));

const { browser, page, complaints } = await open({ width: 640, height: 400, quality: 'balanced' });
// tsx wraps functions in a helper that does not exist inside the page.
await page.evaluate('window.__name = (f) => f');
await page.evaluate(() => {
  (window as any).__app.set('sights', false);
  // Time spent on the main thread per frame.
  const engine = (window as any).__engine;
  const frame = engine.frame.bind(engine);
  engine.cost = [];
  engine.frame = (now: number): void => {
    const t = performance.now();
    frame(now);
    engine.cost.push(performance.now() - t);
  };
});
const brute = new Brute();
const rows: string[][] = [];
console.log(`Descent towards "${goal.name}", 10^${(-goal.r * Math.log10(2)).toFixed(0)}\n`);

for (const depth of depths) {
  // Half the height of the home view, brought to the wanted magnification.
  const r = Math.log2(HOME.height / 2) - depth * Math.log2(10);
  if (r < goal.r - 1) {
    console.log(`10^${depth} is deeper than the deepest place of the atlas, skipped`);
    continue;
  }
  const label = `10^${depth}`;
  // No hint about the nucleus: the engine has to find its references by itself.
  await page.evaluate((spot: StoredSpot) => (window as any).__app.openBookmark({ spot, picture: '' }), { name: label, at: goal.at, r, roll: 0 });
  await page.waitForTimeout(300);
  const seconds = await settle(page, 900);

  // --- exactness ---------------------------------------------------------
  const probes = (await page.evaluate((n: number) => (window as any).__engine.probe(n).map((p: any) => ({
    ...p, point: { re: p.point.re.toString(16), im: p.point.im.toString(16), prec: p.point.prec },
  })), count)) as (Sample & { point: { re: string; im: string; prec: number }; level: number })[];
  const hex = (t: string): bigint => (t.startsWith('-') ? -BigInt(`0x${t.slice(1)}`) : BigInt(`0x${t}`));
  const deepest = Math.max(0, ...probes.map((p) => (p.verdict === 'escaped' ? p.nu : 0)));
  const maxIter = Math.ceil(Math.max(4000, deepest * 1.2 + 100));
  let wrong = 0;
  let exact = 0;
  let undecidable = 0;
  let worst = 0;
  let shift = 0;
  let digits = 0;
  await Promise.all(probes.filter((p) => p.verdict !== 'open').map(async (p) => {
    const prec = precisionFor(p.level + 64);
    digits = Math.round(prec * Math.log10(2));
    const point: CPoint = crescale({ re: hex(p.point.re), im: hex(p.point.im), prec: p.point.prec }, prec);
    const truth = await brute.iterate({ point, prec, maxIter });
    const j = judge(p, truth, p.level);
    worst = Math.max(worst, j.off);
    shift = Math.max(shift, j.shift);
    if (j.verdict === 'undecidable') undecidable++;
    else if (j.verdict === 'wrong') wrong++;
    else exact++;
  }));

  // --- detail --------------------------------------------------------------
  const look = await page.evaluate(() => {
    const engine = (window as any).__engine;
    const view = engine.renderView(engine.camera.view);
    engine.paint(performance.now(), view, false);
    const { width, height } = engine.canvas;
    const copy = document.createElement('canvas');
    copy.width = width;
    copy.height = height;
    const ctx = copy.getContext('2d')!;
    ctx.drawImage(engine.canvas, 0, 0);
    const { data } = ctx.getImageData(0, 0, width, height);
    const luma = (x: number, y: number): number => {
      const o = (y * width + x) * 4;
      return 0.2126 * data[o]! + 0.7152 * data[o + 1]! + 0.0722 * data[o + 2]!;
    };
    let fine = 0;
    let coarse = 0;
    let n = 0;
    for (let y = 8; y < height - 8; y += 1) {
      for (let x = 8; x < width - 8; x += 1) {
        fine += Math.abs(luma(x + 1, y) - luma(x, y));
        coarse += Math.abs(luma(x + 8, y) - luma(x, y));
        n++;
      }
    }
    return {
      density: 2 ** (engine.pyramid.finestLevel(view) - view.scale), ready: engine.pyramid.readiness(view), strategy: engine.strategy,
      fine: fine / n, coarse: coarse / n,
    };
  });
  if (pictures) {
    const url = await page.evaluate(() => (window as any).__engine.snapshot(640, 400) as string);
    writeFileSync(join(pictures, `1e${depth}.webp`), Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
  }

  // --- coordinates ---------------------------------------------------------
  const place = await page.evaluate(() => {
    const app = (window as any).__app;
    const { camera } = app.engine;
    const before = camera.center;
    for (let k = 0; k < 5; k++) camera.drag(123.25, -77.5);
    for (let k = 0; k < 5; k++) camera.drag(-123.25, 77.5);
    const back = camera.center;
    const up = (v: bigint, p: number, q: number): bigint => v << BigInt(q - p);
    const prec = Math.max(before.prec, back.prec);
    const same = up(before.re, before.prec, prec) === up(back.re, back.prec, prec) && up(before.im, before.prec, prec) === up(back.im, back.prec, prec);
    return { text: app.location as string, same, magnification: camera.zoom as number };
  });
  const typed = await page.evaluate((text: string) => {
    const app = (window as any).__app;
    const go = app.go;
    let spot: any = null;
    app.go = (s: any): void => { spot = s; };
    app.goTo(text);
    app.go = go;
    const { x, y } = app.engine.camera.locate(spot.center);
    return Math.hypot(x, y);
  }, place.text);

  // --- response ------------------------------------------------------------
  const motion = await page.evaluate(async () => {
    const engine = (window as any).__engine;
    const { camera, canvas } = engine;
    const wheel = (y: number): void => {
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: y, clientX: innerWidth / 2, clientY: innerHeight / 2, bubbles: true, cancelable: true }));
    };
    const frame = (): Promise<number> => new Promise(requestAnimationFrame);
    await frame();
    engine.cost.length = 0;
    const zoom = camera.zoom;
    wheel(120);
    let latency = 0;
    while (camera.zoom === zoom && latency < 60) {
      await frame();
      latency++;
    }
    let last = await frame();
    const gaps: number[] = [];
    for (let k = 0; k < 90; k++) {
      if (k % 6 === 0) wheel(k < 45 ? 60 : -60);
      const now = await frame();
      gaps.push(now - last);
      last = now;
    }
    const cost = [...engine.cost].sort((a: number, b: number) => a - b);
    gaps.sort((a, b) => a - b);
    return { latency, gap: gaps[45]!, script: cost[cost.length >> 1]!, slowest: cost[Math.floor(cost.length * 0.95)]! };
  });
  await page.evaluate(() => (window as any).__engine.camera.halt());

  const row = [
    label, STRATEGY[look.strategy as number]!, String(digits), Math.round(deepest).toLocaleString('en'), `${seconds.toFixed(1)} s`,
    `${exact}/${exact + wrong}`, String(undecidable), shift.toFixed(4), worst.toFixed(4), look.density.toFixed(2), `${look.fine.toFixed(1)} / ${look.coarse.toFixed(1)}`,
    `${motion.latency}`, `${motion.script.toFixed(1)} ms`,
  ];
  rows.push(row);
  console.log(`\n${label}`);
  check('finished', look.ready === 1, row[4]);
  check('exact', wrong === 0 && exact > 0, `${exact} of ${exact + wrong} pixels, off by at most ${shift.toFixed(4)} pixels and ${worst.toFixed(4)} iterations, ${undecidable} undecidable, ${digits} digits, up to ${row[3]} iterations`);
  check('at least one sample per pixel', look.density >= 0.99, row[8]);
  check('full of detail', look.fine > 1 && look.coarse > 4, `mean difference of neighbours ${look.fine.toFixed(1)}, of pixels 8 apart ${look.coarse.toFixed(1)} of 255`);
  check('displayed coordinates lead back to the same pixel', typed < 0.01, `${typed.toExponential(1)} px off`);
  check('panning there and back ends on the identical point', place.same);
  check('the camera answers within two frames', motion.latency <= 2, `${motion.latency}`);
  check('a frame costs the main thread little', motion.script < 6, `median ${motion.script.toFixed(1)} ms, 95 % below ${motion.slowest.toFixed(1)} ms; ${(1000 / motion.gap).toFixed(0)} frames per second here`);
}

const head = ['magnification', 'method', 'digits', 'iterations', 'finished in', 'exact', 'undecidable', 'largest shift, pixels', 'largest difference, iterations', 'samples per pixel', 'detail 1 px / 8 px', 'latency (frames)', 'script per frame'];
console.log(`\n| ${head.join(' | ')} |\n|${head.map(() => '---').join('|')}|\n${rows.map((r) => `| ${r.join(' | ')} |`).join('\n')}`);
check('nothing was logged as a warning or an error', complaints.length === 0, complaints[0] ?? '');
await brute.close();
await browser.close();
finish();
