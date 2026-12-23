/**
 * Runs the built application in a real browser. Used by the other scripts here.
 *
 * Playwright is not a dependency of the project. If it is missing:
 *   npm install --no-save playwright && npx playwright install chromium
 *
 * Options, for all scripts:
 *   --channel=msedge   use an installed Chrome or Edge instead of Playwright's Chromium
 *   --headed           show the window; needed on most systems to run on the real GPU
 *   --angle=gl-egl     another way to the graphics driver; on Linux without a GPU, this one
 *                      leads to Mesa's software driver, which offers timer queries
 *   --size=1280x720    size of the page
 *   --quality=draft    draft, balanced, high or ultra
 *   --page=file.html   test this build instead of dist/index.html
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const options = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
  const [k, v] = a.slice(2).split('=');
  return [k, v ?? true];
}));

export const PAGE = options.page ? pathToFileURL(resolve(String(options.page))) : new URL('../../dist/index.html', import.meta.url);

export function playwright() {
  try {
    return createRequire(import.meta.url)('playwright');
  } catch {
    console.error('Playwright is not installed. Run:\n  npm install --no-save playwright && npx playwright install chromium');
    process.exit(2);
  }
}

/**
 * Open the application. Everything it complains about ends up in `complaints`.
 * @param {{ width?: number, height?: number, quality?: string, touch?: boolean, storage?: object }} [setup]
 */
export async function open({ width, height, quality, touch = false, storage } = {}) {
  if (!existsSync(fileURLToPath(PAGE))) {
    console.error('There is no build yet. Run: npm run build');
    process.exit(2);
  }
  const [w, h] = String(options.size ?? '').split('x').map(Number);
  const browser = await playwright().chromium.launch({
    headless: !options.headed,
    ...(options.channel && { channel: options.channel }),
    args: [
      ...(options.headed || options.angle ? ['--ignore-gpu-blocklist'] : []),
      ...(options.angle ? [`--use-angle=${options.angle}`, '--disable-gpu-sandbox'] : []),
    ],
  });
  const context = await browser.newContext({ viewport: { width: w || width || 640, height: h || height || 400 }, hasTouch: touch, storageState: storage });
  const page = await context.newPage();
  const complaints = [];
  page.on('console', (m) => {
    // Reading pixels back for the tests themselves makes Chrome talk about stalls.
    if ((m.type() === 'error' || m.type() === 'warning') && !/ReadPixels|GPU stall/.test(m.text())) complaints.push(m.text());
  });
  page.on('pageerror', (e) => complaints.push(e.message));
  page.on('request', (r) => {
    if (!/^(file|data|blob):/.test(r.url())) complaints.push(`request to ${r.url()}`);
  });
  await page.goto(PAGE.href);
  await page.waitForFunction(() => window.__app);
  await page.evaluate((q) => window.__app.set('quality', q), options.quality ?? quality ?? 'balanced');
  return { browser, context, page, complaints };
}

/** Tenths of a second without any work that count as finished. */
const CALM = 7;

/** Wait until the picture is finished. Returns the time it took, in seconds. */
export async function settle(page, seconds = 120) {
  const start = Date.now();
  let calm = 0;
  while (Date.now() - start < seconds * 1000) {
    const done = await page.evaluate(() => {
      const { pyramid, iterator, camera } = window.__engine;
      return window.__app.voyage.stage === 'idle' && !camera.moving && pyramid.settled && !iterator.busy && !pyramid.dirty && !pyramid.fading;
    });
    // Half a second after the last movement the engine goes on to a finer picture.
    calm = done ? calm + 1 : 0;
    if (calm > CALM) return (Date.now() - start) / 1000 - CALM * 0.1;
    await page.waitForTimeout(100);
  }
  throw new Error(`the picture was not finished after ${seconds} s`);
}

let failures = 0;

export function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? '  ok  ' : 'FAILED'}  ${name}${detail === '' ? '' : `  (${detail})`}`);
  return ok;
}

/** Print the outcome and end the process accordingly. */
export function finish() {
  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} checks failed.`);
  process.exit(failures === 0 ? 0 : 1);
}
