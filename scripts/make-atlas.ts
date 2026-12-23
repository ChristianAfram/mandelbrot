/**
 * Generates the deep entries of the atlas by flying the planner down to a given
 * depth and picking the most beautiful view there.
 *
 *   npx tsx scripts/make-atlas.ts <seed> <decades> [gateway]
 *
 * Prints one JSON object per line: the view, its nucleus and how it was reached.
 */

import { ReferenceOrbit } from '../src/math/orbit';
import { complete } from '../src/math/task';
import { arrivalLog2, choose, GATEWAYS, ORIGIN, planLeg, randomizer, type Leg, type Station } from '../src/explore/planner';
import { judge, renderPreview } from '../src/explore/preview';
import { CENTRE } from '../src/explore/scout';

const seed = Number(process.argv[2] ?? 1);
const decades = Number(process.argv[3] ?? 50);
const wish = process.argv[4];
const random = randomizer(seed);
const depth = -decades * Math.log2(10);

let station: Station = { nucleus: ORIGIN, fromLog2: arrivalLog2(ORIGIN), onward: 'enter' };
let orbit = new ReferenceOrbit(ORIGIN.center, ORIGIN.center.prec, 1);
orbit.advance(3);
const path: Leg[] = [];
const avoid = wish ? GATEWAYS.map((g) => g.name).filter((n) => n !== wish) : [];

for (let k = 0; k < 400; k++) {
  const t0 = performance.now();
  const leg = complete(planLeg(orbit, station, { random, recent: k === 0 ? avoid : [], budgetMs: 1500 + 40 * decades }));
  if (!leg) throw new Error(`no way on from period ${station.nucleus.period}`);
  const { nucleus } = leg;
  path.push(leg);
  orbit = new ReferenceOrbit(nucleus.center, nucleus.center.prec, nucleus.period);
  orbit.advance(nucleus.period + 1);
  console.error(`leg ${k}: period ${nucleus.period}, turn at 2^${leg.departLog2.toFixed(0)}, minibrot 2^${nucleus.sizeLog2.toFixed(0)}, ${Math.round(performance.now() - t0)} ms`);
  station = { nucleus, fromLog2: leg.departLog2, onward: choose(path, random) };
  if (leg.departLog2 <= depth) break;
}

const { nucleus, fromLog2 } = station;
const hi = fromLog2 - 4;
const lo = Math.max(arrivalLog2(nucleus) + 6, fromLog2 - Math.min(70, 0.6 * (fromLog2 - nucleus.sizeLog2)));
const views: { r: number; score: number }[] = [];
const n = 48;
for (let k = 0; k < n; k++) {
  const r = lo + ((hi - lo) * k) / (n - 1);
  const view = complete(renderPreview(orbit, CENTRE, r, { w: 72, h: 45, maxIter: nucleus.period * 60 + 8000, maxSteps: 6000 }));
  views.push({ r, score: judge(view).score });
}
views.sort((a, b) => b.score - a.score);
const best = views[0]!;
console.error(`best view 2^${best.r.toFixed(1)} with score ${best.score.toFixed(3)}`);
const { center } = nucleus;
console.log(JSON.stringify({
  seed, decades: -best.r * Math.log10(2), radiusLog2: +best.r.toFixed(2), roll: +((random() - 0.5) * 1.2).toFixed(2), score: +best.score.toFixed(3),
  via: path.flatMap((l) => l.gateway ?? []), copies: path.filter((l) => l.fromCopy).length, period: nucleus.period, sizeLog2: +nucleus.sizeLog2.toFixed(3), angle: +nucleus.angle.toFixed(4),
  prec: center.prec, re: center.re.toString(36), im: center.im.toString(36),
}));
