/**
 * Every way to move, every control, in a real browser.
 *
 *   npm run build && node tests/e2e/interaction.mjs
 */

import { fileURLToPath } from 'node:url';
import { check, finish, open, settle } from './browser.mjs';

const { browser, context, page, complaints } = await open({ width: 800, height: 500, quality: 'draft' });
const zoom = () => page.evaluate(() => __engine.camera.zoom);
const state = () => page.evaluate(() => {
  const { camera } = __engine;
  return { zoom: camera.zoom, roll: camera.roll, speed: camera.zoomSpeed, stage: __app.voyage.stage, dive: __autopilot.active };
});
/** Remember the point under a screen position; later, tell how far it has moved. */
const mark = (x, y) => page.evaluate(([x, y]) => { window.__mark = __engine.camera.pointAt(x - innerWidth / 2, innerHeight / 2 - y); }, [x, y]);
const where = () => page.evaluate(() => { const p = __engine.camera.locate(window.__mark); return { x: p.x + innerWidth / 2, y: innerHeight / 2 - p.y }; });
const distance = (p, x, y) => Math.hypot(p.x - x, p.y - y);
const until = (test, arg, timeout = 60000) => page.waitForFunction(test, arg, { timeout }).then(() => true, () => false);
/** Wait for the camera to come to rest. Returns how long that took, in seconds. */
const rest = async () => {
  const start = Date.now();
  await until(() => !__engine.camera.moving, null, 5000);
  return (Date.now() - start) / 1000;
};
const home = async () => {
  await page.keyboard.press('h');
  await until(() => __app.voyage.stage === 'idle' && Math.abs(__engine.camera.zoom) < 1e-6);
};

await settle(page);

console.log('\nMouse');
await page.mouse.move(250, 170);
await mark(250, 170);
for (let k = 0; k < 6; k++) await page.mouse.wheel(0, -120);
await page.waitForTimeout(100);
await rest();
let z = await zoom();
check('the wheel zooms in', z > 2, `${z.toFixed(2)} octaves`);
check('the point under the pointer stays put', distance(await where(), 250, 170) < 0.01);
for (let k = 0; k < 6; k++) await page.mouse.wheel(0, 120);
await page.waitForTimeout(100);
await rest();
check('the wheel zooms out again, to the same view', Math.abs(await zoom()) < 0.01 && distance(await where(), 250, 170) < 0.01);

await page.mouse.move(300, 200);
await mark(300, 200);
await page.mouse.down();
await page.waitForTimeout(1500);
const falling = await state();
await page.mouse.up();
const stopped = await rest();
z = await zoom();
check('press and hold falls towards the pointer', falling.speed > 0.5 && z > 1.5 && distance(await where(), 300, 200) < 0.5, `${z.toFixed(2)} octaves`);
check('letting go brings the fall to a gentle stop', stopped < 2.5 && z - falling.zoom < 1, `${(z - falling.zoom).toFixed(2)} octaves later`);
await page.mouse.down({ button: 'right' });
await page.waitForTimeout(1000);
await page.mouse.up({ button: 'right' });
await rest();
check('the right button climbs out', (await zoom()) < z - 0.7);

await mark(400, 250);
await page.mouse.move(400, 250);
await page.mouse.down();
await page.mouse.move(460, 280, { steps: 6 });
check('dragging moves the picture with the pointer', distance(await where(), 460, 280) < 0.01);
await page.waitForTimeout(120);
await page.mouse.up();
await page.waitForTimeout(300);
check('a drag that has come to rest does not slide on', distance(await where(), 460, 280) < 0.01);
// However long each of them takes to be drawn here, these events carry the times of a quick hand.
await page.mouse.move(300, 250);
const hand = await context.newCDPSession(page);
const moment = Date.now() / 1000;
const send = (type, x, ms) => hand.send('Input.dispatchMouseEvent', { type, x, y: 250, button: 'left', buttons: 1, clickCount: 1, timestamp: moment + ms / 1000 });
await send('mousePressed', 300, 0);
for (let k = 1; k <= 8; k++) await send('mouseMoved', 300 + 12 * k, 12 * k);
await send('mouseReleased', 396, 104);
const thrown = await where();
await page.waitForTimeout(250);
const sliding = await where();
await page.mouse.down();
await page.mouse.up();
const caught = await where();
await page.waitForTimeout(300);
check('a throw slides on, a press catches it', sliding.x > thrown.x + 2 && distance(await where(), caught.x, caught.y) < 0.01,
  `${(sliding.x - thrown.x).toFixed(0)} px`);

await home();
await page.mouse.dblclick(350, 200);
await page.waitForTimeout(100);
await rest();
check('a double-click glides closer', Math.abs((await zoom()) - 2) < 0.05);

console.log('\nKeyboard');
await mark(400, 250);
await page.keyboard.down('ArrowRight');
await page.waitForTimeout(600);
await page.keyboard.up('ArrowRight');
await page.waitForTimeout(900);
check('arrow keys pan', (await where()).x < 360);
z = await zoom();
await page.keyboard.down('Equal');
await page.waitForTimeout(700);
await page.keyboard.up('Equal');
check('plus zooms in', (await zoom()) > z + 0.4);
await page.keyboard.down('Comma');
await page.waitForTimeout(700);
await page.keyboard.up('Comma');
check('comma rolls the camera', Math.abs((await state()).roll) > 0.05);
await home();
check('H resets the view', Math.abs((await state()).roll) < 1e-6);

console.log('\nThe endless dive');
await page.keyboard.press('Space');
check('Space starts it', (await state()).dive);
await until(() => __engine.camera.zoom > 1.5);
const down = await state();
check('it goes down on its own', down.speed > 0.05, `${down.speed.toFixed(2)} octaves per second`);
await page.keyboard.press('r');
const turned = await until(() => __engine.camera.zoomSpeed < 0, null, 1000);
check('R reverses it at once', turned);
await page.keyboard.press('r');
check('and back', await until(() => __engine.camera.zoomSpeed > 0, null, 5000));
const before = await page.evaluate(() => __app.settings.speed);
await page.keyboard.press(']');
check('] makes it faster', (await page.evaluate(() => __app.settings.speed)) > before);
await page.keyboard.press('[');
await page.keyboard.press('Space');
await page.waitForTimeout(900);
check('Space stops it', !(await state()).dive && Math.abs((await state()).speed) < 0.02);

console.log('\nDiscoveries, log, bookmarks');
await home();
await until(() => __app.discovery.offers.length > 0, null, 120000);
await page.click('button[aria-label="Discover"]');
check('Discover sets off for a new place', await until(() => __app.voyage.stage !== 'idle', null, 30000));
await until(() => __app.voyage.stage === 'idle' && __engine.camera.zoom > 6, null, 180000);
const found = await state();
check('and gets there', found.zoom > 6, `10^${(found.zoom * Math.log10(2)).toFixed(1)}`);
await settle(page, 240);
await page.keyboard.press('b');
await page.keyboard.press('Backspace');
check('Back returns to where it came from', await until(() => __app.voyage.stage === 'idle' && Math.abs(__engine.camera.zoom) < 0.5, null, 180000));
await page.keyboard.press('Shift+Backspace');
check('Forward goes there again', await until((z) => __app.voyage.stage === 'idle' && Math.abs(__engine.camera.zoom - z) < 1e-6, found.zoom, 180000));
await page.reload();
await page.waitForFunction(() => window.__app);
check('bookmarks survive a reload', await page.evaluate(() => __app.bookmarks.length === 1 && __app.bookmarks[0].picture.startsWith('data:image/')));
await page.keyboard.press('l');
await page.click('#tab-bookmarks');
await page.click('.panel [class*="row"] button, .panel li button');
check('a bookmark leads back to its place', await until((z) => __app.voyage.stage === 'idle' && Math.abs(__engine.camera.zoom - z) < 1e-6, found.zoom, 180000));

console.log('\nWonders');
await page.click('#tab-explore');
const shelves = await page.evaluate(() => [...document.querySelectorAll('#places-body .cards')].slice(0, 2).map((s) => [...s.querySelectorAll('button.card')]
  .filter((c) => c.querySelector('img')?.src.startsWith('data:image/') && c.querySelector('.name').textContent && c.querySelector('.note').textContent).length));
check('one unreached place and ten wonders, each with a picture and a sentence', shelves.join() === '1,10', shelves.join(' and '));
const arrived = (name) => until((name) => __app.voyage.stage === 'idle' && __app.voyage.here().name === name, name, 180000);
await page.click('.card:has-text("Snowflake")');
check('a click leads to a wonder', await arrived('Snowflake') && Math.abs((await zoom()) * Math.log10(2) - 4.96) < 0.1, `10^${((await zoom()) * Math.log10(2)).toFixed(1)}`);
await page.click('.card:has-text("Infinity")');
const start = Date.now();
check('and another one to the unreached place', await arrived('Infinity') && Math.floor((await zoom()) * Math.log10(2)) === 2026,
  `10^${((await zoom()) * Math.log10(2)).toFixed(1)} after ${((Date.now() - start) / 1000).toFixed(0)} s`);
check('which is shown by its name, with no panel in front of it', await until(() => document.querySelector('.region').textContent === 'Infinity', null, 5000) && !(await page.isVisible('.panel')));
await page.keyboard.press('l');

console.log('\nCoordinates');
await page.click('#tab-coordinates');
const typed = '-1.7548776662466927600495088963585286918946066177727931439892839706460806551280810907382270928422503037 0.0 1e40';
await page.fill('.panel textarea', typed);
await page.click('.panel button:has-text("Go there")');
check('typed coordinates lead there', await until(() => __app.voyage.stage === 'idle' && Math.abs(__engine.camera.zoom - 40 * Math.log2(10)) < 1e-3, null, 180000));
check('and there is a picture, although the place lies on the real axis, between two rows of tiles', await until(() => __engine.pyramid.hole === 0, null, 20000));
const text = await page.evaluate(() => __app.location);
check('and are shown exactly', text.includes('-1.75487766624669276004950889635852869189460'), text.split('\n')[0]);
await page.keyboard.press('Escape');

console.log('\nLooks');
await home();
await settle(page);
const pictures = new Set();
for (let k = 0; k < 8; k++) {
  await page.keyboard.press('p');
  await page.waitForTimeout(1500);
  pictures.add(await page.evaluate(() => __engine.snapshot(64, 40)));
}
check('all 8 palettes look different', pictures.size === 8);
await page.keyboard.press('c');
await page.waitForTimeout(3500);
const hidden = await page.evaluate(() => getComputedStyle(document.querySelector('.hud')).visibility);
check('cinema mode hides everything but the picture', hidden === 'hidden');
await page.keyboard.press('Escape');
await page.waitForTimeout(900);
check('Escape leaves it', await page.evaluate(() => getComputedStyle(document.querySelector('.hud')).visibility) === 'visible');

console.log('\nExport, with a studio that only pretends');
await page.evaluate(() => {
  const s = __app.studio;
  const f = window.__fake = { calls: [], stops: [], revoked: [], shown: 0, answer: null };
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.revokeObjectURL = (url) => { f.revoked.push(url); revoke(url); };
  const begin = (kind, settings) => new Promise((resolve) => {
    f.calls.push({ kind, ...settings });
    f.answer = resolve;
    s.job = { kind, name: `test.${kind === 'film' ? 'mp4' : 'png'}`, done: 0, total: kind === 'film' ? 2400 : 16, remaining: null, closing: false };
    s.onChange();
  });
  s.films = true;
  s.picture = (x) => begin('picture', x);
  s.film = (x) => begin('film', x);
  s.stop = (keep) => f.stops.push(keep);
  f.progress = (done, remaining) => { Object.assign(s.job, { done, remaining }); s.onChange(); };
  f.end = (outcome) => { s.job = null; s.onChange(); f.answer(outcome); };
});
const told = (selector) => page.evaluate((s) => document.querySelector(s)?.textContent ?? '', selector);
const appState = () => page.evaluate(() => document.getElementById('app').dataset.state);
const openExport = async (tab) => {
  await page.keyboard.press('x');
  await page.click(`#tab-${tab}`);
};
await home();
await openExport('film');
check('X opens the export panel, and a film needs a destination first',
  (await page.isDisabled('.panel button:has-text("Save film")')) && (await told('.panel-content')).includes('Zoom in first'));
await page.click('#tab-picture');
await page.click('.panel label:has-text("16:9")');
await page.click('.panel label:has-text("8K")');
check('the size of a picture is told', (await told('.panel .measure')) === '7680 \u00d7 4320 pixels', await told('.panel .measure'));
await page.click('.panel button:has-text("Save picture")');
const asked = await page.evaluate(() => __fake.calls.at(-1));
check('the studio is asked for what was chosen', asked.kind === 'picture' && asked.shape === 'wide' && asked.size === 7680);
await page.waitForTimeout(900);
check('the card takes the place of everything else', (await page.isVisible('.job')) && !(await page.isVisible('.panel')) && !(await page.isVisible('.bar')) && (await appState()) === 'studio');
const frozen = await state();
await page.keyboard.press('Escape');
await page.keyboard.press('Space');
await page.keyboard.press('l');
await page.keyboard.down('ArrowRight');
await page.waitForTimeout(300);
await page.keyboard.up('ArrowRight');
await page.mouse.move(100, 100);
await page.mouse.wheel(0, -240);
await page.mouse.down();
await page.mouse.move(160, 130, { steps: 4 });
await page.mouse.up();
await page.waitForTimeout(400);
const still = await state();
check('meanwhile neither keys nor the mouse move anything, and Escape discards nothing',
  still.zoom === frozen.zoom && !still.dive && (await page.evaluate(() => __fake.stops.length === 0)) && (await page.isVisible('.job')) && !(await page.isVisible('.panel')));
await page.evaluate(() => __fake.progress(5, 90));
check('a picture counts its parts and the time left', (await told('.job-count')) === '5 of 16 parts1 min 30 s left', await told('.job-count'));
check('and can only be discarded', !(await page.isVisible('.job button:has-text("Stop and keep")')));
await page.click('.job button:has-text("Discard")');
await page.evaluate(() => __fake.end({ state: 'discarded' }));
await page.waitForTimeout(100);
const after = await page.evaluate(() => ({ stops: __fake.stops.join(), card: !document.querySelector('.studio').hidden, state: document.getElementById('app').dataset.state }));
check('Discard ends it and brings the controls back',
  after.stops === 'false' && !after.card && after.state === 'awake' && (await page.isVisible('.bar')), JSON.stringify(after));

await page.evaluate(() => __app.goTo('-0.743643887 0.131825904 1e5'));
await until(() => __app.voyage.stage === 'idle' && __engine.camera.zoom > 16);
await openExport('film');
await page.click('.panel input[value="60"] + span');
await page.click('.panel label:has-text("Up from this view")');
await page.fill('#export-speed', '0.5');
const length = await page.evaluate(() => Math.round(__app.studio.duration({ shape: 'wide', size: 1920, fps: 60, speed: 1, direction: 'out' })));
check('speed and length of a film are told', (await told('#export-speed-note')) === '\u00d72 every 1.0 s' && (await told('.panel-content')).includes(`The film will run ${length} s.`), `${length} s`);
await page.click('.panel button:has-text("Save film")');
const film = await page.evaluate(() => __fake.calls.at(-1));
check('a film is asked for as chosen', film.kind === 'film' && film.fps === 60 && film.direction === 'out' && film.speed === 1 && film.size === 1920 && film.shape === 'wide');
await page.evaluate(() => __fake.progress(128, null));
check('a film counts its frames', (await told('.job-count')) === '128 of 2,400 frames', await told('.job-count'));
await page.click('.job button:has-text("Stop and keep")');
check('Stop and keep asks the studio for just that', await page.evaluate(() => __fake.stops.at(-1) === true));
await page.evaluate(() => __fake.end({ state: 'saved', name: 'test.mp4', reveal: () => __fake.shown++ }));
check('the result is announced', (await told('.toast p')) === 'Saved test.mp4');
await page.click('.toast button:has-text("Show in folder")');
check('and can be shown in its folder', await page.evaluate(() => __fake.shown === 1));
await openExport('picture');
await page.click('.panel button:has-text("Save picture")');
await page.evaluate(() => __fake.end({ state: 'failed', message: 'The disk is full.' }));
check('a failure is told in plain words', (await told('.toast p')) === 'The disk is full.' && !(await page.isVisible('.toast button')));
await openExport('picture');
await page.click('.panel button:has-text("Save picture")');
const present = () => page.evaluate(async () => {
  const file = await new Promise((done) => __engine.canvas.toBlob(done));
  __fake.end({ state: 'ready', kind: 'picture', name: 'test.png', file });
});
await present();
await page.waitForTimeout(900);
const url = await page.getAttribute('.result img', 'src');
check('a file that cannot be saved is shown instead', (await page.isVisible('.result img')) && (await told('.result')).includes('Save image as')
  && !(await page.isVisible('.result button:has-text("Save")')) && !(await page.isVisible('.bar')));
await page.keyboard.press('Escape');
await page.waitForTimeout(100);
check('Escape closes it and lets the file go', !(await page.isVisible('.result')) && (await page.isVisible('.bar')) && (await page.evaluate((u) => __fake.revoked.includes(u), url)));
await page.evaluate(() => {
  __fake.answers = ['declined', 'rate_limited', null];
  window.claude = { use: async (name) => name !== 'downloads' ? null : { async save(file) {
    __fake.asked = file;
    const code = __fake.answers.shift();
    if (code) throw { code, message: '' };
    return { status: 'saved' };
  } } };
});
await openExport('picture');
await page.click('.panel button:has-text("Save picture")');
await present();
const heard = [];
for (let k = 0; k < 3; k++) {
  await page.click('.result button:has-text("Save")');
  await page.waitForTimeout(100);
  heard.push(await told('#result-hint'));
}
check('whoever embeds the page can save it, if asked', heard.join('; ') === 'Your picture is ready; Too many files at once. Try again in a moment.; Saved test.png'
  && await page.evaluate(() => __fake.asked.filename === 'test.png' && __fake.asked.data.size > 0), heard.join('; '));
await page.keyboard.press('Escape');
await page.evaluate(() => { delete window.claude; });
await page.evaluate(() => { __app.studio.films = false; __app.studio.onChange(); });
await openExport('film');
check('without an encoder there is a sentence instead of the button',
  !(await page.isVisible('.panel button:has-text("Save film")')) && (await told('.panel-content')).includes('no video encoder'));
await page.keyboard.press('Escape');
await home();

console.log('\nLinks');
await page.keyboard.press('l');
await page.click('#tab-coordinates');
check('a page opened from a file offers no link', !(await page.isVisible('.panel button:has-text("Copy link")')));
// The same build, as if it were a web site.
const file = fileURLToPath(page.url().split('#')[0]);
await context.route('https://explorer.test/**', (route) => route.fulfill({ contentType: 'text/html', path: file }));
const visit = async (address) => {
  const tab = await context.newPage();
  tab.on('pageerror', (e) => complaints.push(e.message));
  await tab.goto(address);
  await tab.waitForFunction(() => window.__app);
  await tab.evaluate(() => __app.set('quality', 'draft'));
  return tab;
};
const there = (tab, octaves) => tab.waitForFunction((z) => __app.voyage.stage === 'idle' && Math.abs(__engine.camera.zoom - z) < 1e-3, octaves, { timeout: 180000 }).then(() => true, () => false);
const deep = 40 * Math.log2(10);
const site = await visit('https://explorer.test/index.html');
await site.evaluate((t) => { __app.set('palette', 'abyss'); __app.goTo(t); }, typed);
await there(site, deep);
await site.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.__copied = text; }; });
await site.keyboard.press('l');
await site.click('#tab-coordinates');
await site.click('.panel button:has-text("Copy link")');
const link = await site.evaluate(() => window.__copied ?? '');
const sent = await site.evaluate(() => __app.location);
check('on the web the view can be copied as a link', link.startsWith('https://explorer.test/index.html#m1~') && link.length < 600, `${link.length} characters`);
await site.close();

const fresh = await visit(link);
check('opening the link leads to the same place, digit for digit and in the same colours',
  (await there(fresh, deep)) && (await fresh.evaluate(() => __app.location)) === sent && (await fresh.evaluate(() => __app.palette.id)) === 'abyss');
await fresh.close();

await page.fill('.panel textarea', link.slice(0, link.length / 2));
await page.click('.panel button:has-text("Go there")');
check('half a link is turned down', (await page.evaluate(() => __app.voyage.stage)) === 'idle' && (await told('#location-note')).includes('damaged'), await told('#location-note'));
await page.fill('.panel textarea', link);
await page.click('.panel button:has-text("Go there")');
check('a pasted link leads there', (await there(page, deep)) && (await page.evaluate(() => __app.location)) === sent);
await page.keyboard.press('Escape');
await home();
await page.evaluate((hash) => { location.hash = hash; }, link.slice(link.indexOf('#')));
check('so does a link that arrives on the open page', await there(page, deep));
await home();

console.log('\nTrouble');
const lost = await page.evaluate(async () => {
  const ext = __engine.gl.getExtension('WEBGL_lose_context');
  ext.loseContext();
  await new Promise((r) => setTimeout(r, 7000));
  const told = document.querySelector('.failure') !== null;
  ext.restoreContext();
  await new Promise((r) => setTimeout(r, 1000));
  return { told, again: __engine.gl.isContextLost() || document.querySelector('.failure') !== null };
});
await settle(page);
const verdict = await page.evaluate(() => __app.verify(24));
check('a graphics context that stays lost is reported', lost.told);
check('once it is back, so is a correct picture', !lost.again && verdict.points > 0 && verdict.wrong === 0);
check('nothing was logged as a warning or an error, and nothing was requested from the network',
  complaints.filter((c) => !/CONTEXT_LOST/.test(c)).length === 0, complaints[0] ?? '');
await browser.close();

console.log('\nTouch, on a phone');
const phone = await open({ width: 390, height: 780, quality: 'draft', touch: true });
{
  const { page } = phone;
  await settle(page);
  const cdp = await phone.context.newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  await touch('touchStart', [[150, 380], [240, 380]]);
  for (let k = 1; k <= 10; k++) await touch('touchMove', [[150 - 6 * k, 380], [240 + 6 * k, 380]]);
  await touch('touchEnd', []);
  const pinched = await page.evaluate(() => __engine.camera.zoom);
  check('a pinch zooms by the ratio of the finger distances', Math.abs(pinched - Math.log2(210 / 90)) < 0.05, `${pinched.toFixed(3)} octaves`);
  await touch('touchStart', [[150, 380], [240, 380]]);
  for (let k = 1; k <= 10; k++) {
    const a = (k / 10) * 0.5;
    await touch('touchMove', [[195 - 45 * Math.cos(a), 380 - 45 * Math.sin(a)], [195 + 45 * Math.cos(a), 380 + 45 * Math.sin(a)]]);
  }
  await touch('touchEnd', []);
  check('a twist rolls the picture', Math.abs(Math.abs(await page.evaluate(() => __engine.camera.roll)) - 0.5) < 0.05);
  const layout = await page.evaluate(() => {
    const wide = document.documentElement.scrollWidth > innerWidth;
    const buttons = [...document.querySelectorAll('.bar button, .controls button')].map((b) => ({ name: b.getAttribute('aria-label') ?? b.title, ...b.getBoundingClientRect().toJSON() })).filter((r) => r.width > 0);
    return { wide, outside: buttons.filter((r) => r.left < 0 || r.right > innerWidth || r.bottom > innerHeight).map((r) => r.name), small: buttons.filter((r) => r.width < 43.5 || r.height < 43.5).map((r) => r.name) };
  });
  check('all controls fit and are large enough to hit', !layout.wide && layout.outside.length === 0 && layout.small.length === 0, [...layout.outside, ...layout.small].join(', '));
  check('no complaints there either', phone.complaints.length === 0, phone.complaints[0] ?? '');
  await phone.browser.close();
}

finish();
