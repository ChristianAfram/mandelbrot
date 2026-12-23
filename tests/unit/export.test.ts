import { describe, expect, it } from 'vitest';
import { candidates } from '../../src/export/codec';
import { Course } from '../../src/export/course';
import { partsOf } from '../../src/export/poster';
import { crop, filmTiles, viewOf } from '../../src/export/stage';
import { bigToFloatExp, cpoint, crescale, csub, type CPoint } from '../../src/math/bigfixed';
import { feNormalize, feMul, feToNumber } from '../../src/math/floatexp';
import { HOME, type Place, type View } from '../../src/view/camera';

const TOP: Place = { center: cpoint(HOME.re, HOME.im, 128), zoom: 0, roll: 0 };
const place = (zoom: number, roll = 0.4): Place => ({ center: crescale(cpoint(-0.7436438870371587, 0.13182590420531198, 128), Math.ceil(zoom) + 128), zoom, roll });
const SPAN = Math.log2(1920 / Math.min(1920 / HOME.width, 1080 / HOME.height));

/** Distance between two points in pixels of a view. */
function apart(a: CPoint, b: CPoint, scale: number): number {
  const prec = Math.max(a.prec, b.prec);
  const d = csub(crescale(a, prec), crescale(b, prec));
  const up = feNormalize(2 ** (scale - Math.floor(scale)), Math.floor(scale));
  return Math.hypot(feToNumber(feMul(bigToFloatExp(d.re, prec), up)), feToNumber(feMul(bigToFloatExp(d.im, prec), up)));
}

describe('the course of a film', () => {
  for (const zoom of [0.5, 3, 17, 33.2, 1000]) {
    it(`leads from the whole set down ${zoom} octaves, without a jerk`, () => {
      const speed = 1.5;
      const bottom = place(zoom);
      const course = new Course(TOP, bottom, speed, 'in', SPAN);
      const first = course.at(0);
      const last = course.at(course.duration);
      expect(first.zoom).toBeCloseTo(0, 9);
      expect(apart(first.center, TOP.center, 9)).toBeLessThan(1e-3);
      expect(last.zoom).toBeCloseTo(zoom, 9);
      expect(last.roll).toBeCloseTo(0.4, 9);
      expect(apart(last.center, bottom.center, 9 + zoom)).toBeLessThan(1e-3);
      // It rests at both ends.
      expect(course.at(0.3).zoom).toBeCloseTo(0, 9);
      expect(course.at(course.duration - 1.5).zoom).toBeCloseTo(zoom, 9);

      const dt = 1 / 60;
      let before = viewOf(first, 1920, 1080);
      let rate = 0;
      for (let t = dt; t < course.duration; t += dt) {
        const view = viewOf(course.at(t), 1920, 1080);
        const next = (view.scale - before.scale) / dt;
        // Never faster than asked for, and speed changes gently.
        expect(Math.abs(next)).toBeLessThan(speed * 1.02);
        expect(Math.abs(next - rate)).toBeLessThan(0.08);
        // Sideways, less than two widths of the picture per second.
        expect(apart(view.center, before.center, before.scale)).toBeLessThan(1920 * 2 * dt);
        rate = next;
        before = view;
      }
      if (zoom > 30) {
        const middle = course.duration / 2;
        expect(course.at(middle + 0.5).zoom - course.at(middle - 0.5).zoom).toBeCloseTo(speed, 2);
      }
    });
  }

  it('runs the same way back', () => {
    const there = new Course(TOP, place(20), 2, 'in', SPAN);
    const back = new Course(TOP, place(20), 2, 'out', SPAN);
    expect(back.duration).toBe(there.duration);
    for (const t of [0, 1, 4, 9]) expect(back.at(t).zoom).toBeCloseTo(there.at(there.duration - t).zoom, 9);
  });
});

describe('the format of a film', () => {
  const codecs = (w: number, h: number, fps: number): string[] => candidates(w, h, fps).map((c) => c.codec);
  it('names the lowest level that allows size and rate', () => {
    expect(codecs(1280, 720, 30)).toEqual(['avc1.64001f', 'vp09.00.31.08', 'av01.0.05M.08']);
    expect(codecs(1920, 1080, 30)).toEqual(['avc1.640028', 'vp09.00.40.08', 'av01.0.08M.08']);
    expect(codecs(1920, 1080, 60)).toEqual(['avc1.64002a', 'vp09.00.41.08', 'av01.0.09M.08']);
    expect(codecs(3840, 2160, 60)).toEqual(['avc1.640034', 'vp09.00.51.08', 'av01.0.13M.08']);
    expect(codecs(2160, 3840, 30)).toEqual(['avc1.640033', 'vp09.00.50.08', 'av01.0.12M.08']);
  });
});

describe('a picture in parts', () => {
  const whole: View = viewOf(place(40, 0.7), 7680, 4320);

  it('covers the picture', () => {
    for (const [w, h] of [[1920, 1080], [2, 2], [1024, 512], [1025, 513], [8640, 15360], [15360, 8640]] as const) {
      const p = partsOf(w, h);
      expect(p.cols * p.w).toBeGreaterThanOrEqual(w);
      expect(p.rows * p.h).toBeGreaterThanOrEqual(h);
      expect((p.cols - 1) * p.w).toBeLessThan(w);
      expect((p.rows - 1) * p.h).toBeLessThan(h);
    }
  });

  it('leaves every point in its place', () => {
    /** The plane point at a position of a view, px from its lower-left corner. */
    const at = (v: View, x: number, y: number): CPoint => crop(v, x, y, 0, 0).center;
    const parts = partsOf(whole.w, whole.h);
    for (const [col, row] of [[0, 0], [3, 2], [parts.cols - 1, parts.rows - 1]] as const) {
      const x = col * parts.w;
      const y = whole.h - (row + 1) * parts.h;
      const part = crop(whole, x, y, parts.w, parts.h);
      expect(part.scale).toBe(whole.scale);
      for (const [a, b] of [[0, 0], [parts.w, 0], [100.5, 300.25], [parts.w, parts.h]] as const) {
        expect(apart(at(part, a, b), at(whole, x + a, y + b), whole.scale)).toBeLessThan(1e-6);
      }
    }
  });
});

describe('graphics memory', () => {
  it('suffices for films in all sizes, with close to one sample per pixel or more at all times', () => {
    for (const [w, h] of [[3840, 2160], [2160, 3840], [2160, 2160], [3840, 1600], [3840, 2400]] as const) {
      expect(24 + filmTiles(w, h, 1.85)).toBeLessThan(1024);
    }
    expect(24 + filmTiles(2560, 1440, 2.4)).toBeLessThan(1024);
  });
});
