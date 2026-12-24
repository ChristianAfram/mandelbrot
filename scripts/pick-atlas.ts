/**
 * Turns finds of make-atlas.ts into the atlas that ships with the application.
 *
 *   npx tsx scripts/pick-atlas.ts finds.jsonl picks.json [output.json]
 *
 * picks.json lists the chosen places in order: { "seed": 27, "name": "…" }, or for
 * places known by their coordinates { "re": "…", "im": "…", "magnification": 1e6,
 * "roll": 0, "name": "…" }. Places on a shelf of their own, such as the wonders, stay
 * where they are, after the atlas.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseLocation, store, type StoredSpot } from '../src/explore/places';
import { HOME } from '../src/view/camera';

interface FoundPlace {
  seed: number;
  radiusLog2: number;
  roll: number;
  period: number;
  prec: number;
  re: string;
  im: string;
}

interface Pick {
  name: string;
  seed?: number;
  re?: string;
  im?: string;
  magnification?: number;
  roll?: number;
}

const [finds, picks, out = new URL('../src/app/atlas/places.json', import.meta.url)] = process.argv.slice(2) as [string, string, string?];
const found = readFileSync(finds, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as FoundPlace);

const atlas: StoredSpot[] = (JSON.parse(readFileSync(picks, 'utf8')) as Pick[]).map((p) => {
  if (p.seed !== undefined) {
    const f = found.find((x) => x.seed === p.seed);
    if (!f) throw new Error(`no find with seed ${p.seed}`);
    return { name: p.name, at: { re: f.re, im: f.im, prec: f.prec }, r: f.radiusLog2, roll: f.roll, guide: { period: f.period } };
  }
  const at = parseLocation(`${p.re} ${p.im} ${p.magnification}`);
  if (!at) throw new Error(`cannot read the coordinates of ${p.name}`);
  // Half the height of the home view, brought to the wanted magnification.
  const radiusLog2 = Math.log2(HOME.height / 2) - at.zoom;
  return store({ name: p.name, center: at.center, radiusLog2, roll: p.roll ?? 0, guide: null });
});

const others = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as (StoredSpot & { shelf?: string })[]).filter((p) => p.shelf) : [];
writeFileSync(out, `${JSON.stringify([...atlas, ...others], null, 1)}\n`);
console.log(`${atlas.length} places in the atlas, ${others.length} on other shelves`);
