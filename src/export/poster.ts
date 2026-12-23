/**
 * Pictures of any size, computed in parts and written from top to bottom.
 *
 * The parts show no seams: samples lie on a grid that knows nothing of them, and
 * everything that refers to the picture as a whole (exposure, glow, vignette) comes
 * from a small version of it, which is computed first.
 */

import type { Engine } from '../engine';
import { createTarget, deleteTarget, type Target } from '../gpu/gl';
import type { Place } from '../view/camera';
import type { PngWriter } from './png';
import { crop, Stage, viewOf } from './stage';

/** Samples per pixel along each axis: between half of this and all of it. */
const DENSITY = 2.83;
/** Largest part, px. */
const PART = { w: 1024, h: 512 };
/** Height of the small version, px: that of a common screen, for which the glow was designed. */
const SMALL = 1080;

export interface Watch {
  stopped(): boolean;
  done(count: number): void;
}

/** How a picture is divided. */
export function partsOf(w: number, h: number): { cols: number; rows: number; w: number; h: number } {
  const cols = Math.ceil(w / PART.w);
  const rows = Math.ceil(h / PART.h);
  return { cols, rows, w: Math.ceil(w / cols), h: Math.ceil(h / rows) };
}

/** Resolves to false if it was stopped. */
export async function printPoster(engine: Engine, place: Place, w: number, h: number, png: PngWriter, watch: Watch): Promise<boolean> {
  const { gl, canvas, compositor } = engine;
  const stage = new Stage(engine);
  let glow: Target | null = null;
  let target: Target | null = null;
  try {
    const k = Math.min(1, SMALL / h);
    const small = viewOf(place, Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
    stage.set(small.w, small.h, 2, true);
    canvas.width = small.w;
    canvas.height = small.h;
    const stopped = (): boolean => watch.stopped();
    if (!(await stage.complete(small, null, stopped))) return false;
    stage.inherit(small);
    stage.draw(small, { fbo: null, w: small.w, h: small.h });
    glow = compositor.keepGlow();

    const whole = viewOf(place, w, h);
    const parts = partsOf(w, h);
    const { cols, rows } = parts;
    stage.set(parts.w, parts.h, DENSITY, false);
    target = createTarget(gl, gl.RGBA8, parts.w, parts.h, gl.NEAREST);
    const pixels = new Uint8Array(parts.w * parts.h * 4);
    // The last parts may reach beyond the edge; what is outside is dropped.
    const corner = (n: number): { x: number; y: number } => ({ x: (n % cols) * parts.w, y: h - (Math.floor(n / cols) + 1) * parts.h });
    const viewAt = (n: number) => {
      const { x, y } = corner(n);
      return crop(whole, x, y, parts.w, parts.h);
    };
    for (let row = 0; row < rows; row++) {
      const height = Math.min(parts.h, h - row * parts.h);
      const band = new Uint8Array(w * height * 4);
      for (let col = 0; col < cols; col++) {
        const n = row * cols + col;
        const view = viewAt(n);
        if (!(await stage.complete(view, n + 1 < rows * cols ? viewAt(n + 1) : null, stopped))) return false;
        const { x, y } = corner(n);
        stage.draw(view, { fbo: target.fbo, w: parts.w, h: parts.h }, { w, h, x, y, glow });
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
        gl.readPixels(0, 0, parts.w, parts.h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        stage.check();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        // The GPU counts rows from the bottom.
        const width = Math.min(parts.w, w - x);
        for (let r = 0; r < height; r++) {
          const from = (parts.h - 1 - r) * parts.w * 4;
          band.set(pixels.subarray(from, from + width * 4), (r * w + x) * 4);
        }
        watch.done(n + 1);
      }
      await png.rows(band);
    }
    await png.finish();
    return true;
  } finally {
    if (stage.intact) {
      deleteTarget(gl, glow);
      deleteTarget(gl, target);
    }
    stage.release();
  }
}
