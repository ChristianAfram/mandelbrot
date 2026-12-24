/**
 * Takes the pictures of the atlas with the application itself.
 *
 *   npm run build && node scripts/render-atlas.mjs [numbers…] [--from=places.json] [--to=directory]
 *
 * Without numbers, every place is rendered. Pictures end up next to the list of
 * places, as 1.webp, 2.webp and so on; the next build includes them. See
 * tests/e2e/browser.mjs for more options.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { open, options, settle } from '../tests/e2e/browser.mjs';

const ATLAS = fileURLToPath(new URL('../src/app/atlas', import.meta.url));
const WIDTH = 400;
const HEIGHT = 250;

const places = JSON.parse(readFileSync(options.from ?? join(ATLAS, 'places.json'), 'utf8'));
const to = options.to ?? ATLAS;
mkdirSync(to, { recursive: true });
const chosen = process.argv.slice(2).filter((a) => /^\d+$/.test(a)).map(Number);

const { browser, page, complaints } = await open({ width: WIDTH * 2, height: HEIGHT * 2, quality: 'balanced' });
await page.evaluate(() => __app.set('sights', false));
for (const [i, spot] of places.entries()) {
  if (chosen.length > 0 && !chosen.includes(i + 1)) continue;
  // This one is shown twice as large.
  const size = spot.shelf === 'unreached' ? 2 : 1;
  await page.setViewportSize({ width: WIDTH * 2 * size, height: HEIGHT * 2 * size });
  await page.evaluate((spot) => __app.openBookmark({ spot, picture: '' }), spot);
  await page.waitForTimeout(300);
  const seconds = await settle(page, 900);
  const url = await page.evaluate(([w, h]) => __engine.snapshot(w, h), [WIDTH * size, HEIGHT * size]);
  const data = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  writeFileSync(join(to, `${i + 1}.webp`), data);
  console.log(`${String(i + 1).padStart(3)}  ${spot.name}  ${(data.length / 1024).toFixed(0)} KB  ${seconds.toFixed(0)} s`);
}
if (complaints.length > 0) console.log(complaints);
await browser.close();
