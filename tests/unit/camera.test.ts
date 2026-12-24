import { describe, expect, it } from 'vitest';
import { cparse, crescale } from '../../src/math/bigfixed';
import { Camera, HOME, type Place } from '../../src/view/camera';
import { distanceLog2 } from '../support/distance';
import { rng } from '../support/random';

const DEEP = '1e-999';
const at = (zoom: number, re = '-0.743643887037158704752191506114774', im = DEEP): Camera => {
  const c = new Camera();
  c.resize(1280, 800);
  c.jump({ center: cparse(re, im, Math.ceil(zoom) + 160), zoom, roll: 0.4 });
  return c;
};
/** Distance on screen between where a point is and where it should be, px. */
const off = (c: Camera, p: ReturnType<Camera['pointAt']>, x: number, y: number): number => {
  const s = c.locate(p);
  return Math.hypot(s.x - x, s.y - y);
};
const DEPTHS = [0, 20, 100, 1000, 3322];

describe('camera', () => {
  it('converts between screen and plane at any depth', () => {
    for (const zoom of DEPTHS) {
      const c = at(zoom);
      for (const [x, y] of [[0, 0], [600, -390], [-3.25, 17]] as const) expect(off(c, c.pointAt(x, y), x, y)).toBeLessThan(1e-6);
    }
  });

  it('zooms about the pointer without moving what lies under it', () => {
    for (const zoom of DEPTHS) {
      const c = at(zoom);
      const p = c.pointAt(-411, 222);
      for (let k = 0; k < 200; k++) c.zoomAt(0.05, -411, 222);
      expect(c.zoom).toBeCloseTo(zoom + 10, 9);
      expect(off(c, p, -411, 222)).toBeLessThan(1e-5);
      // And back again: reversing leads exactly to where it came from.
      for (let k = 0; k < 200; k++) c.zoomAt(-0.05, -411, 222);
      expect(off(c, p, -411, 222)).toBeLessThan(1e-5);
    }
  });

  it('drags the picture along with the pointer', () => {
    for (const zoom of DEPTHS) {
      const c = at(zoom);
      const p = c.pointAt(10, 20);
      c.drag(100, -50);
      expect(off(c, p, 110, -30)).toBeLessThan(1e-6);
      c.turn(1, 110, -30);
      expect(off(c, p, 110, -30)).toBeLessThan(1e-6);
    }
  });

  it('looks ahead while a hand drags the picture, and no longer once the hand rests', () => {
    for (const zoom of DEPTHS) {
      const c = at(zoom);
      for (let k = 0; k < 30; k++) {
        c.drag(-20, 5);
        c.update(1 / 60, 1);
      }
      // 1200 px per second to the left: what comes into view next lies on the right.
      expect(off(c, c.predict(0.5).center, 300, -75)).toBeLessThan(10);
      const { center } = c;
      for (let k = 0; k < 30; k++) c.update(1 / 60, 1);
      expect(off(c, c.predict(0.5).center, 0, 0)).toBeLessThan(1);
      // It was a forecast, not a motion of its own.
      expect(off(c, center, 0, 0)).toBeLessThan(1e-6);
    }
  });

  it('has no lower end', () => {
    const c = at(0);
    c.drive = 40;
    for (let k = 0; k < 60 * 300; k++) c.update(1 / 60, 1);
    expect(c.zoom).toBeGreaterThan(11_000);
    expect(c.center.prec).toBeGreaterThan(c.zoom);
    expect(off(c, c.pointAt(5, 5), 5, 5)).toBeLessThan(1e-6);
  });

  it('reverses within a fraction of a second', () => {
    const c = at(500);
    c.drive = 1;
    for (let k = 0; k < 120; k++) c.update(1 / 60, 1);
    expect(c.zoomSpeed).toBeCloseTo(1, 2);
    c.drive = -1;
    let t = 0;
    while (c.zoomSpeed > 0) (c.update(1 / 60, 1), (t += 1 / 60));
    expect(t).toBeLessThan(0.15);
  });

  it('moves smoothly: no jumps in position or speed while driving, wheeling and steering', () => {
    const c = at(100);
    const random = rng(3);
    let last = c.zoom;
    let speed = 0;
    for (let k = 0; k < 600; k++) {
      if (k % 60 === 0) c.nudge((random() - 0.4) * 0.8, 300 * random(), 200 * random());
      if (k === 300) c.target = c.pointAt(200, 100);
      if (k === 200) c.drive = 1;
      c.update(1 / 60, 1);
      const v = (c.zoom - last) * 60;
      expect(Math.abs(v - speed)).toBeLessThan(6);
      speed = v;
      last = c.zoom;
    }
  });

  it('steers its target to the middle of the screen', () => {
    const c = at(1000);
    const goal = c.pointAt(380, -220);
    c.target = goal;
    c.drive = 1;
    let far = Infinity;
    for (let k = 0; k < 60 * 8; k++) {
      c.update(1 / 60, 1);
      const { x, y } = c.locate(goal);
      const d = Math.hypot(x, y);
      expect(d).toBeLessThan(far + 3);
      far = Math.min(far, d);
    }
    expect(far).toBeLessThan(1);
    // For as long as it lasts.
    for (let k = 0; k < 60 * 60; k++) c.update(1 / 60, 1);
    expect(off(c, goal, 0, 0)).toBeLessThan(1e-3);
  });

  it('predicts where it is going', () => {
    const c = at(200);
    c.target = c.pointAt(100, 50);
    c.drive = 0.8;
    for (let k = 0; k < 90; k++) c.update(1 / 60, 1);
    const v = c.predict(0.5);
    for (let k = 0; k < 30; k++) c.update(1 / 60, 1);
    expect(v.scale).toBeCloseTo(c.scale, 1);
    expect(distanceLog2(v.center, c.center)).toBeLessThan(Math.log2(12) - c.scale);
  });
});

describe('flights', () => {
  const goals: { from: Place; to: Place }[] = [
    { from: { center: cparse(String(HOME.re), '0', 128), zoom: 0, roll: 0 }, to: { center: cparse('-0.7436438870371587', '0.13182590420531197', 256), zoom: 40, roll: 2 } },
    { from: { center: cparse('0.3', '0.5', 128), zoom: 12, roll: 0 }, to: { center: cparse('-1.75', '0.0001', 128), zoom: 14, roll: -1 } },
    { from: { center: cparse('-1.75', '0', 5000), zoom: 3000, roll: 0 }, to: { center: cparse('-1.75', '1e-1000', 5000), zoom: 3320, roll: 0 } },
    { from: { center: cparse('-1.75', '0', 1500), zoom: 900, roll: 0 }, to: { center: cparse('0.25', '0.5', 1500), zoom: 800, roll: 0 } },
    { from: { center: cparse('0.25', '0.5', 256), zoom: 30, roll: 0 }, to: { center: cparse('0.25', '0.5', 256), zoom: 4, roll: 0 } },
  ];

  it('end exactly at their destination', () => {
    for (const { from, to } of goals) {
      const c = at(0);
      c.jump(from);
      const route = c.route(to);
      c.fly(route);
      let t = 0;
      for (; c.flight && t < 100; t += 1 / 60) c.update(1 / 60, 1);
      expect(t).toBeGreaterThan(1);
      expect(c.flight).toBeNull();
      expect(c.zoom).toBeCloseTo(to.zoom, 9);
      expect(crescale(c.center, 128)).toEqual(crescale(to.center, 128));
      expect(distanceLog2(c.center, to.center)).toBeLessThan(-c.scale - 20);
      expect(Math.cos(c.roll - to.roll)).toBeCloseTo(1, 9);
    }
  });

  it('are smooth all the way: what is on screen never jumps', () => {
    for (const { from, to } of goals) {
      const c = at(0);
      c.jump(from);
      const route = c.route(to);
      // Octaves per second, at most: the profile peaks at 15/8 of the mean, and a pure
      // zoom covers √2 octaves per unit of path.
      const top = (route.length / route.duration) * 1.875 * Math.SQRT2 * 1.01;
      c.fly(route);
      let last = { ...c.place, scale: c.scale };
      while (c.flight) {
        c.update(1 / 60, 1);
        const wide = Math.max(-last.scale, -c.scale) + Math.log2(1280);
        // Movement in this frame, in screen widths.
        const moved = 2 ** Math.min(20, distanceLog2(last.center, c.center) - wide);
        expect(moved).toBeLessThan(top / 60 + 1e-9);
        expect(Math.abs(c.zoom - last.zoom)).toBeLessThan(top / 60 + 1e-9);
        last = { ...c.place, scale: c.scale };
      }
    }
  });
});
