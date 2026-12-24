/**
 * The real engine on a simulated clock, display and graphics card.
 *
 *   node tests/e2e/hardware.mjs [--speed=100] [--draw=1] [--hz=60] [--timers=0] [--size=1920x1080] [--quality=balanced] [--scene=home,deep,drag,dive]
 *
 * A software renderer says nothing about frame rates on a graphics card. Here the page
 * runs one frame after the other, however long that takes, while the clock it sees goes
 * by the display and by a card that needs a given time for its work. That shows where the
 * engine itself wastes time: waiting for results, or handing out too little work.
 *
 *   --speed    10^9 weighted steps per second. Rough guesses: 5 for a weak laptop chip, 100 for a
 *              gaming card of the middle class, 500 for a fast one.
 *   --draw     milliseconds it takes to draw a picture
 *   --timers=0 a browser without timer queries
 *
 * Everything outside of the graphics card, such as the orbits in the worker, runs in real
 * time and therefore looks faster than it is.
 */

import { options, PAGE, playwright } from './browser.mjs';

const [width, height] = String(options.size ?? '1920x1080').split('x').map(Number);
const card = {
  speed: Number(options.speed ?? 100) * 1e6, draw: Number(options.draw ?? 1), refresh: 1000 / Number(options.hz ?? 60),
  timers: options.timers !== '0',
  /** ms it takes to start a round of work, and the step in which the timers count. */
  start: 0.05, tick: 0.001,
};

/** Runs in the page, before anything else. */
function simulate(card) {
  const sim = { now: 1, busy: 0, issued: 0, fences: [] };
  window.__sim = sim;
  const real = { timeout: window.setTimeout.bind(window), now: performance.now.bind(performance) };

  let id = 0;
  let callbacks = [];
  const timers = new Map();
  performance.now = () => sim.now;
  window.requestAnimationFrame = (f) => { callbacks.push(f); return ++id; };
  window.setTimeout = (f, ms = 0) => { timers.set(++id, { at: sim.now + Math.max(0, ms), f }); return id; };
  window.clearTimeout = (n) => { timers.delete(n); };

  // The card works through what it is given, in order. Fences and queries know when it gets there.
  const spend = (ms) => { sim.busy = Math.max(sim.busy, sim.now) + ms; sim.issued += ms; };
  const due = new WeakMap();
  const gl = WebGL2RenderingContext.prototype;
  const { fenceSync, getExtension, getParameter } = gl;
  gl.fenceSync = function (...args) {
    const fence = fenceSync.apply(this, args);
    due.set(fence, sim.busy);
    sim.fences.push(fence);
    return fence;
  };
  gl.getSyncParameter = function (fence) { return sim.now >= due.get(fence) ? this.SIGNALED : this.UNSIGNALED; };
  gl.clientWaitSync = function (fence) { return sim.now >= due.get(fence) ? this.ALREADY_SIGNALED : this.TIMEOUT_EXPIRED; };
  const ext = { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb };
  let open = null;
  gl.getExtension = function (name) {
    return name !== 'EXT_disjoint_timer_query_webgl2' ? getExtension.call(this, name) : card.timers ? ext : null;
  };
  gl.createQuery = () => ({ ms: 0, at: 0 });
  gl.beginQuery = (_, query) => { open = query; open.ms = -sim.issued; };
  gl.endQuery = () => { open.ms += sim.issued; open.at = sim.busy; };
  gl.getParameter = function (name) { return name === ext.GPU_DISJOINT_EXT ? false : getParameter.call(this, name); };
  gl.getQueryParameter = function (query, name) {
    return name === this.QUERY_RESULT_AVAILABLE ? sim.now >= query.at : Math.floor(query.ms / card.tick) * card.tick * 1e6;
  };

  sim.attach = ({ governor, compositor }) => {
    const { iterate, draw } = governor;
    const charge = (cost) => (f) => () => {
      sim.fences = [];
      const result = f();
      spend(cost(result));
      for (const fence of sim.fences) due.set(fence, sim.busy);
      return result;
    };
    const iterating = charge((work) => { sim.work = work; return work > 0 ? work / card.speed + card.start : 0; });
    const drawing = charge(() => card.draw);
    governor.iterate = (f) => iterate.call(governor, iterating(f));
    governor.draw = (f) => draw.call(governor, drawing(f));
    // Nobody looks at the pictures.
    compositor.draw = () => {};
  };

  /** On to the next refresh of the display. A card that is behind by more than two frames holds the page back. */
  sim.step = async (engine) => {
    const began = real.now();
    let next = sim.now + card.refresh;
    if (sim.busy > next + 2 * card.refresh) next += Math.ceil((sim.busy - next) / card.refresh - 2) * card.refresh;
    for (;;) {
      const first = [...timers].filter(([, t]) => t.at <= next).sort((a, b) => a[1].at - b[1].at)[0];
      if (!first) break;
      timers.delete(first[0]);
      sim.now = Math.max(sim.now, first[1].at);
      first[1].f();
    }
    sim.now = next;
    sim.work = 0;
    const now = callbacks;
    callbacks = [];
    for (const f of now) f(sim.now);
    engine?.gl.finish();
    // Messages of the worker need a moment, and the worker itself at least as long as this frame.
    do await new Promise((r) => real.timeout(r, 0)); while (real.now() - began < card.refresh);
  };
}

const browser = await playwright().chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width, height } });
page.on('pageerror', (e) => console.error(e.message));
await page.addInitScript(simulate, card);
await page.goto(PAGE.href);
await page.evaluate(async (quality) => {
  while (!window.__app) await window.__sim.step();
  window.__sim.attach(window.__engine);
  window.__app.set('quality', quality);
  window.__app.set('sights', false);
}, options.quality ?? 'balanced');

console.log(`${options.speed ?? 100} billion steps per second, ${card.draw} ms per picture, ${width} x ${height} at ${options.hz ?? 60} Hz, ${card.timers ? 'timer queries' : 'fences alone'}`);
for (const scene of String(options.scene ?? 'home,deep').split(',')) {
  const r = await page.evaluate(async ({ scene, refresh }) => {
    const { __app: app, __engine: engine, __sim: sim } = window;
    const { camera, pyramid, iterator } = engine;
    const start = sim.now;
    const issued = sim.issued;
    const zoom = camera.zoom;
    if (scene === 'dive') app.toggleDive();
    if (scene === 'deep') app.goTo('-0.743643887037158704752191506114774 0.131825904205311970493132056385139 1e20');
    const pace = [];
    let arrived = 0;
    let frames = 0;
    let slowest = 0;
    let hole = 0;
    let lag = 0;
    // Three seconds of pulling the picture to the side, 1500 px per second.
    if (scene === 'drag') {
      while (sim.now - start < 3000) {
        const before = sim.now;
        camera.drag(-1.5 * refresh, 0.4 * refresh);
        engine.stir();
        await sim.step(engine);
        slowest = Math.max(slowest, sim.now - before);
        pace.push(engine.pace);
        hole = Math.max(hole, pyramid.hole);
        lag += pyramid.lag;
        frames++;
      }
      lag /= frames;
      camera.halt();
    }
    for (let calm = 0; calm < 3 && sim.now - start < (scene === 'dive' ? 10_000 : 30_000); frames++) {
      const before = sim.now;
      await sim.step(engine);
      slowest = Math.max(slowest, sim.now - before);
      pace.push(engine.pace);
      const still = app.voyage.stage === 'idle' && !camera.moving && scene !== 'dive';
      if (still && !arrived) arrived = sim.now - start;
      calm = still && pyramid.settled && !iterator.busy ? calm + 1 : 0;
    }
    if (scene === 'dive') app.toggleDive();
    const seconds = (sim.now - start) / 1000;
    return {
      seconds, arrived: arrived / 1000, done: pyramid.settled, octaves: camera.zoom - zoom, fps: frames / seconds, slowest: slowest / refresh,
      load: (sim.issued - issued) / (sim.now - start), pace: pace.reduce((a, b) => a + b, 0) / pace.length, hole, lag,
    };
  }, { scene, refresh: card.refresh });
  const all = `${r.fps.toFixed(0)} pictures per second, the slowest took ${r.slowest.toFixed(0)} refresh(es), card ${(r.load * 100).toFixed(0)} % busy`;
  const complete = r.done ? `complete after ${r.seconds.toFixed(2)} s` : `not complete after ${r.seconds.toFixed(1)} s`;
  if (scene === 'home') console.log(`first view    ${complete}; ${all}`);
  if (scene === 'deep') console.log(`to 10^20      there after ${r.arrived.toFixed(2)} s, ${complete}; ${all}`);
  if (scene === 'drag') console.log(`pulled aside  ${complete}, letting go after 3 s; meanwhile at most ${(r.hole * 100).toFixed(1)} % empty and ${r.lag.toFixed(2)} levels behind; ${all}`);
  if (scene === 'dive') console.log(`ten s of dive ${r.octaves.toFixed(1)} octaves, mean pace ${r.pace.toFixed(2)}; ${all}`);
}
await browser.close();
