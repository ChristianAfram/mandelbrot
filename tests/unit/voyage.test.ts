import { describe, expect, it, vi } from 'vitest';
import { Voyage } from '../../src/app/voyage';
import type { Engine } from '../../src/engine';
import type { Autopilot } from '../../src/explore/autopilot';
import type { Spot } from '../../src/explore/places';
import { cparse } from '../../src/math/bigfixed';
import { Camera } from '../../src/view/camera';

/** Just enough of the engine for the camera to travel. */
function setup(): { voyage: Voyage; camera: Camera; ready: { value: number; coarse: number }; jumps: number[]; run(seconds: number): void } {
  const camera = new Camera();
  camera.resize(1200, 800);
  const ready = { value: 0, coarse: 0 };
  const jumps: number[] = [];
  const engine = {
    camera, look: { echo: 0 }, refs: { hold: vi.fn() }, touch: vi.fn(), prepare: vi.fn(), guide: () => null,
    readiness: (_: unknown, coarser = 0) => (coarser > 0 ? Math.max(ready.value, ready.coarse) : ready.value),
    jump: (p: Parameters<Camera['jump']>[0]) => {
      jumps.push(p.zoom);
      camera.jump(p);
      engine.look.echo = 1;
    },
  };
  const autopilot = { stop: vi.fn(), forget: vi.fn(), adopt: vi.fn() };
  const voyage = new Voyage(engine as unknown as Engine, autopilot as unknown as Autopilot);
  let now = 0;
  return {
    voyage, camera, ready, jumps,
    run(seconds) {
      for (let t = 0; t < seconds; t += 1 / 60) {
        now += 1000 / 60;
        camera.update(1 / 60, 1);
        voyage.update(1 / 60, now);
      }
    },
  };
}

const spot = (name: string, re: string, im: string, radiusLog2: number): Spot =>
  ({ name, center: cparse(re, im, Math.ceil(-radiusLog2) + 128), radiusLog2, roll: 0, guide: null });
const NEAR = spot('Near', '-0.75', '0.1', -8);
const DEEP = spot('Deep', '-1.75', '1e-300', -1050);

describe('travelling', () => {
  it('flies to places nearby', () => {
    const { voyage, camera, run, jumps } = setup();
    const arrived = vi.fn();
    voyage.onArrival = arrived;
    voyage.go(NEAR);
    expect(voyage.stage).toBe('flying');
    run(20);
    expect(voyage.stage).toBe('idle');
    expect(jumps).toHaveLength(0);
    expect(arrived).toHaveBeenCalledWith(NEAR);
    expect(camera.radiusLog2).toBeCloseTo(-8, 6);
    expect(Math.hypot(camera.locate(NEAR.center).x, camera.locate(NEAR.center).y)).toBeLessThan(1e-3);
  });

  it('waits where it is until a far place can be shown, then falls into it', () => {
    const { voyage, camera, run, ready, jumps } = setup();
    voyage.go(DEEP);
    expect(voyage.stage).toBe('preparing');
    run(3);
    expect(voyage.stage).toBe('preparing');
    expect(camera.zoom).toBe(0);
    ready.value = 1;
    run(0.05);
    expect(voyage.stage).toBe('entering');
    expect(jumps).toHaveLength(1);
    run(6);
    expect(voyage.stage).toBe('idle');
    expect(camera.radiusLog2).toBeCloseTo(-1050, 6);
  });

  it('never waits for long, even if the last pixels take their time', () => {
    const { voyage, run, ready } = setup();
    voyage.go(DEEP);
    run(5);
    expect(voyage.stage).toBe('preparing');
    ready.coarse = 1;
    ready.value = 0.8;
    run(0.5);
    expect(voyage.stage).toBe('entering');
  });

  it('lets the user take over at any time', () => {
    const { voyage, camera, run } = setup();
    voyage.go(DEEP);
    run(1);
    expect(voyage.interrupt()).toBe(true);
    expect(voyage.interrupt()).toBe(false);
    run(3);
    expect(voyage.stage).toBe('idle');
    expect(camera.zoom).toBe(0);
  });
});

describe('travel log', () => {
  it('leads back and forth between the places seen', () => {
    const { voyage, run, ready, camera } = setup();
    ready.value = 1;
    expect(voyage.canGoBack).toBe(false);
    voyage.go(NEAR);
    run(20);
    voyage.go(DEEP);
    run(20);
    expect(voyage.log.map((e) => e.spot.name)).toEqual(['The Mandelbrot set', 'Near', 'Deep']);
    voyage.back();
    run(20);
    expect(camera.radiusLog2).toBeCloseTo(-8, 6);
    voyage.back();
    run(20);
    expect(camera.zoom).toBeCloseTo(0, 6);
    expect(voyage.canGoBack).toBe(false);
    voyage.forward();
    voyage.forward();
    run(20);
    expect(camera.radiusLog2).toBeCloseTo(-1050, 6);
    expect(voyage.canGoForward).toBe(false);
  });

  it('returns to the last entry first after straying from it', () => {
    const { voyage, run, camera } = setup();
    voyage.go(NEAR);
    run(20);
    voyage.back();
    run(20);
    camera.jump({ ...camera.place, zoom: 6 });
    voyage.back();
    run(20);
    expect(camera.zoom).toBeCloseTo(0, 6);
    expect(voyage.canGoForward).toBe(true);
  });

  it('drops what lay ahead when a new way is taken', () => {
    const { voyage, run } = setup();
    voyage.go(NEAR);
    run(20);
    voyage.back();
    run(20);
    voyage.go(spot('Elsewhere', '0.3', '0.5', -6));
    run(20);
    expect(voyage.log.map((e) => e.spot.name)).toEqual(['The Mandelbrot set', 'Elsewhere']);
  });
});
