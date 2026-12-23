/**
 * Runs the desktop application itself and checks it from the inside.
 *
 *   node tests/e2e/desktop.mjs [program] [--places=2,8,14] [--pictures=folder] [--port=9222]
 *
 * Linux:   needs WebKitWebDriver (Fedora: webkitgtk-driver, Debian: webkit2gtk-driver)
 *          and a display, which may be a virtual one: xvfb-run -a node …
 * Windows: needs Playwright, see browser.mjs
 */

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, finish, options, playwright } from './browser.mjs';

const windows = process.platform === 'win32';
const root = fileURLToPath(new URL('../..', import.meta.url));
const program = process.argv.slice(2).find((a) => !a.startsWith('--'))
  ?? join(root, 'desktop/target/release', windows ? 'infinite-mandelbrot.exe' : 'infinite-mandelbrot');
const places = JSON.parse(readFileSync(join(root, 'src/app/atlas/places.json'), 'utf8'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, attempt, seconds) {
  let last;
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(250)) {
    try {
      const result = await attempt();
      if (result) return result;
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`${what} did not happen within ${seconds} s${last ? `: ${last.message}` : ''}`);
}

/** Start the application under WebKit's own driver. */
async function webkit() {
  const port = 4700 + (process.pid % 200);
  const address = `http://127.0.0.1:${port}`;
  const driver = spawn('WebKitWebDriver', [`--port=${port}`], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', TAURI_AUTOMATION: 'true' } });
  const call = async (method, path, body) => {
    const reply = await (await fetch(address + path, { method, ...(body && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) })).json();
    if (reply.value?.error) throw new Error(`${reply.value.error}: ${reply.value.message}`);
    return reply.value;
  };
  await until('the start of WebKitWebDriver', () => call('GET', '/status'), 15);
  const session = await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: program, args: [] } } } });
  const at = `/session/${session.sessionId}`;
  await call('POST', `${at}/timeouts`, { script: 600_000 });
  return {
    async run(f, ...args) {
      const reply = await call('POST', `${at}/execute/async`, {
        script: `const args = [...arguments]; const done = args.pop();
          (${f})(...args).then((value) => done({ value }), (e) => done({ error: String(e && e.stack || e) }));`,
        args,
      });
      if (reply.error) throw new Error(reply.error);
      return reply.value;
    },
    picture: async () => Buffer.from(await call('GET', `${at}/screenshot`), 'base64'),
    async close() {
      await call('DELETE', at).catch(() => {});
      driver.kill();
    },
  };
}

/** Start the application and talk to its WebView2 the way developer tools do. */
async function webview2() {
  // An application started by an administrator ignores the variable below; the same switch then
  // has to come from the registry, which needs a port that is known beforehand.
  const port = Number(options.port ?? 9300 + (process.pid % 200));
  const app = spawn(program, [], { stdio: 'inherit', env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` } });
  const browser = await until('the start of the application', () => playwright().chromium.connectOverCDP(`http://127.0.0.1:${port}`), 60);
  const page = await until('the page', () => browser.contexts()[0]?.pages()[0], 30);
  return {
    run: (f, ...args) => page.evaluate(`(${f})(...${JSON.stringify(args)})`),
    picture: () => page.screenshot(),
    async close() {
      await browser.close().catch(() => {});
      app.kill();
    },
  };
}

const app = await (windows ? webview2() : webkit());
const pictures = typeof options.pictures === 'string' ? options.pictures : null;
if (pictures) mkdirSync(pictures, { recursive: true });
const shoot = async (name) => { if (pictures) writeFileSync(join(pictures, `${name}.png`), await app.picture()); };

try {
  await until('the start of the page', () => app.run(async () => !!window.__engine), 60);
  const about = await app.run(async () => {
    const { gl, compute } = window.__engine;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER), native: compute.native !== null, threaded: compute.threaded,
      agent: navigator.userAgent, size: `${innerWidth}x${innerHeight} at ${devicePixelRatio}`, films: typeof VideoEncoder === 'function',
    };
  });
  console.log(`${about.agent}\n${about.renderer}\n${about.size}`);
  check('The native core is in use', about.native);
  check('Planning runs in a worker', about.threaded);

  // Direct3D's compiler can work on large shaders for a long time, and the first start has to wait for it.
  const compiled = await app.run(async () => {
    const { gl, iterator } = window.__engine;
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    const start = performance.now();
    const copies = iterator.programs.map(({ label, handle }) => {
      const copy = gl.createProgram();
      for (const old of gl.getAttachedShaders(handle)) {
        const shader = gl.createShader(gl.getShaderParameter(old, gl.SHADER_TYPE));
        // No cache has seen this source before.
        gl.shaderSource(shader, `${gl.getShaderSource(old)}\nconst float NEW = ${Math.random()};\n`);
        gl.compileShader(shader);
        gl.attachShader(copy, shader);
      }
      gl.linkProgram(copy);
      return { label, copy, seconds: 0 };
    });
    while (copies.some((c) => !c.seconds)) {
      await new Promise((r) => setTimeout(r, 10));
      for (const c of copies) {
        if (c.seconds || (parallel && !gl.getProgramParameter(c.copy, parallel.COMPLETION_STATUS_KHR))) continue;
        if (!gl.getProgramParameter(c.copy, gl.LINK_STATUS)) throw new Error(`${c.label} does not compile`);
        c.seconds = (performance.now() - start) / 1000;
        gl.deleteProgram(c.copy);
      }
    }
    return copies.map((c) => `${c.label} ${c.seconds.toFixed(1)} s`).join(', ');
  });
  console.log(`Compiled anew: ${compiled}`);

  // The web view of Linux has its video encoders from GStreamer, which the installers must bring along.
  const codecs = await app.run(async () => {
    const can = async (codec, more) => {
      try {
        return (await VideoEncoder.isConfigSupported({ codec, width: 1280, height: 720, framerate: 30, bitrate: 5e6, ...more })).supported === true;
      } catch {
        return false;
      }
    };
    return { vp9: await can('vp09.00.31.08'), h264: await can('avc1.640028', { avc: { format: 'avc' } }) };
  });
  check('Films can be encoded', codecs.vp9 || codecs.h264, `VP9 ${codecs.vp9 ? 'yes' : 'no'}, H.264 ${codecs.h264 ? 'yes' : 'no'}`);

  const numbers = String(options.places ?? '2,11,14,22,24').split(',').map(Number);
  for (const n of numbers) {
    const spot = places[n - 1];
    const r = await app.run(async (spot) => {
      const { __app: app, __engine: engine } = window;
      app.set('quality', 'draft');
      app.set('sights', false);
      const start = performance.now();
      app.openBookmark({ spot, picture: '' });
      let calm = 0;
      while (calm < 8 && performance.now() - start < 300_000) {
        await new Promise((r) => setTimeout(r, 100));
        const { pyramid, iterator, camera } = engine;
        calm = app.voyage.stage === 'idle' && !camera.moving && pyramid.settled && !iterator.busy && !pyramid.dirty && !pyramid.fading ? calm + 1 : 0;
      }
      const seconds = (performance.now() - start) / 1000 - 0.8;
      return { seconds, calm, verdict: await app.verify(32), digits: Math.round(engine.camera.zoom * Math.log10(2)) };
    }, spot);
    const v = r.verdict;
    check(`${spot.name}, 10^${r.digits}`, r.calm >= 8 && v !== null && v.wrong === 0 && v.points + v.undecidable >= 16,
      v ? `${v.points - v.wrong} of ${v.points} pixels exact, largest difference ${v.worst.toFixed(4)} iterations, ${r.seconds.toFixed(1)} s` : 'nothing to compare');
    await shoot(`place-${n}`);
  }

  const dive = await app.run(async () => {
    const { __app: app, __engine: engine, __autopilot: pilot } = window;
    app.home();
    await new Promise((r) => setTimeout(r, 4000));
    const from = engine.camera.zoom;
    app.toggleDive();
    await new Promise((r) => setTimeout(r, 25_000));
    const to = engine.camera.zoom;
    const on = pilot.active;
    app.toggleDive();
    return { from, to, on, fps: engine.fps };
  });
  check('The dive goes on by itself', dive.on && dive.to - dive.from > 3, `${(dive.to - dive.from).toFixed(1)} octaves in 25 s, ${dive.fps.toFixed(0)} pictures per second`);

  if (codecs.vp9 || codecs.h264) {
    // One real film, from encoder to file. Only the file is replaced: nobody can answer
    // the system's dialog here, so the bytes are collected in the page.
    const film = await app.run(async () => {
      const { __app: app, __engine: engine, __platform: platform } = window;
      const pause = () => new Promise((r) => setTimeout(r, 100));
      app.goTo('-0.743643887037158704752191506114774 0.131825904205311970493132056385139 64');
      const start = performance.now();
      do await pause(); while ((app.voyage.stage !== 'idle' || engine.camera.moving) && performance.now() - start < 60_000);
      const parts = [];
      const create = platform.create;
      platform.create = async (name) => ({
        name, reveal: null,
        write: async (bytes) => { parts.push(bytes.slice()); },
        finish: async () => {},
        discard: async () => { parts.length = 0; },
      });
      try {
        const began = performance.now();
        const outcome = await app.studio.film({ shape: 'square', size: 320, fps: 30, speed: 8, direction: 'in' });
        const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
        // One character per byte, so that the names of the boxes can be searched for.
        const text = new TextDecoder('latin1').decode(bytes);
        return { state: outcome?.state, message: outcome?.message ?? '', size: bytes.length, ftyp: text.includes('ftyp'), moov: text.includes('moov'), seconds: (performance.now() - began) / 1000 };
      } finally {
        platform.create = create;
      }
    });
    check('A film is made and saved', film.state === 'saved' && film.ftyp && film.moov,
      `${film.state}${film.message && `: ${film.message}`}, ${film.size} bytes, ftyp ${film.ftyp ? 'yes' : 'no'}, moov ${film.moov ? 'yes' : 'no'}, ${film.seconds.toFixed(1)} s`);
  } else console.log('  --    No film was made: this system encodes neither VP9 nor H.264');

  const full = await app.run(async () => {
    const size = () => [innerWidth, innerHeight];
    const fills = () => innerHeight >= screen.height - 1;
    const shell = window.__TAURI__.window.getCurrentWindow();
    // A machine that renders in software may take a while to follow, so wait for the change
    // itself rather than for a fixed time, and then a moment for it to be complete.
    const press = async (wanted) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
      for (let i = 0; i < 150 && fills() !== wanted; i++) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => setTimeout(r, 1500));
      return { page: size(), window: await shell.isFullscreen() };
    };
    const before = size();
    const on = await press(true);
    const off = await press(false);
    return { before, during: on.page, after: off.page, window: [on.window, off.window], screen: [screen.width, screen.height] };
  });
  check('Fullscreen fills the screen, and is left again', full.during[1] >= full.screen[1] - 1 && full.after[1] < full.during[1], JSON.stringify(full));
  await shoot('home');
} catch (e) {
  check('The application could be driven to the end', false, e.message);
} finally {
  await app.close();
}
finish();
