/** Turns sample tiles into the final image: shading, HDR blend, bloom, grading. */

import { createTarget, createTexture, deleteTarget, type GL, type Program, type Target } from './gl';
import { bakeRamp, LUT_SIZE, type Palette } from './palettes';
import { FULLSCREEN_VERT } from './shaders/common';
import { COMPOSITE_FRAG, COMPOSITE_VERT, DOWNSAMPLE_FRAG, ECHO_FRAG, FINISH_FRAG, UPSAMPLE_FRAG } from './shaders/display';

export interface DrawTile {
  /** Lower-left corner relative to the view centre and edge length, in px. */
  x: number;
  y: number;
  size: number;
  alpha: number;
  /** Atlas position of the first core texel. */
  atlasX: number;
  atlasY: number;
  /** Sample texels per screen pixel. */
  density: number;
}

export interface Look {
  /** Iteration count that maps to the start of the palette. */
  base: number;
  spread: number;
  cycles: number;
  phase: number;
  /** Light on the boundary, and the distance (log2 of line widths) at which it peaks. */
  glow: number;
  density: number;
  relief: number;
  /** How strongly open space falls off into darkness. */
  haze: number;
  bloom: number;
  exposure: number;
  vignette: number;
  /** Overall fade, 0 = black. */
  fade: number;
  /** How much is left of the picture frozen by `hold`, 1..0. */
  echo: number;
  lightAngle: number;
}

/** How samples become pixels: a tent of the given half-width in px, over at most `taps` by `taps` samples. */
export interface Filter {
  taps: number;
  width: number;
}

/** Where the picture goes. */
export interface Output {
  /** null for the canvas. */
  fbo: WebGLFramebuffer | null;
  w: number;
  h: number;
}

/** A part of a picture that is too large to be drawn at once. */
export interface Part {
  /** Size of the whole, px. */
  w: number;
  h: number;
  /** Lower-left corner of the part within it, px. */
  x: number;
  y: number;
  /** Glow of the whole, taken from a small version of it by `keepGlow`. */
  glow: Target;
}

const MAX_TILES = 2048;
const BLOOM_LEVELS = 6;
/** Height for which the glow was designed, px. */
const BLOOM_HEIGHT = 1080;

export class Compositor {
  private scene: Target | null = null;
  /** The last picture before a cut. */
  private ghost: Target | null = null;
  private bloom: Target[] = [];
  /** Number of finest levels that a large picture has on top of the usual ones. */
  private extra = 0;
  private readonly palette: WebGLTexture;
  private paletteMix = 1;
  private current: Float32Array | null = null;
  private readonly vao: WebGLVertexArrayObject;
  private readonly empty: WebGLVertexArrayObject;
  private readonly instances: WebGLBuffer;
  private readonly data = new Float32Array(MAX_TILES * 8);
  private readonly composite: Program;
  private readonly down: Program;
  private readonly up: Program;
  private readonly finish: Program;
  private readonly echo: Program;
  private readonly format: number;

  constructor(
    private readonly gl: GL,
    /** Where the samples of all tiles are found. */
    public samples: Target,
    private readonly core: number,
    makeProgram: (label: string, vert: string, frag: string) => Program,
  ) {
    const hdr = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
    this.format = hdr ? gl.RGBA16F : gl.RGBA8;
    this.composite = makeProgram('composite', COMPOSITE_VERT, COMPOSITE_FRAG);
    this.down = makeProgram('bloom-down', FULLSCREEN_VERT, DOWNSAMPLE_FRAG);
    this.up = makeProgram('bloom-up', FULLSCREEN_VERT, UPSAMPLE_FRAG);
    this.finish = makeProgram('finish', FULLSCREEN_VERT, FINISH_FRAG);
    this.echo = makeProgram('echo', FULLSCREEN_VERT, ECHO_FRAG);

    this.palette = createTexture(gl, gl.RGBA16F, LUT_SIZE, 4, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);

    this.empty = gl.createVertexArray()!;
    this.vao = gl.createVertexArray()!;
    this.instances = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    for (const [loc, offset] of [[0, 0], [1, 16]] as const) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 32, offset);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(this.empty);
  }

  get ready(): boolean {
    return this.composite.ready && this.down.ready && this.up.ready && this.finish.ready && this.echo.ready;
  }

  /** Switch palettes with a cross-fade. */
  setPalette(p: Palette, instant = false): void {
    const { gl } = this;
    const next = new Float32Array(LUT_SIZE * 8);
    next.set(bakeRamp(p.gas));
    next.set(bakeRamp(p.filament), LUT_SIZE * 4);
    gl.bindTexture(gl.TEXTURE_2D, this.palette);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 2, LUT_SIZE, 2, gl.RGBA, gl.FLOAT, this.current ?? next);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LUT_SIZE, 2, gl.RGBA, gl.FLOAT, next);
    this.paletteMix = instant || !this.current ? 1 : 0;
    this.current = next;
  }

  get animating(): boolean {
    return this.paletteMix < 1;
  }

  tick(dt: number): void {
    this.paletteMix = Math.min(1, this.paletteMix + dt / 0.9);
  }

  resize(w: number, h: number): void {
    if (this.scene && this.scene.w === w && this.scene.h === h) return;
    const { gl } = this;
    deleteTarget(gl, this.scene);
    this.bloom.forEach((t) => deleteTarget(gl, t));
    this.scene = createTarget(gl, this.format, w, h, gl.LINEAR);
    this.bloom = [];
    this.extra = Math.max(0, Math.round(Math.log2(h / BLOOM_HEIGHT)));
    let bw = w;
    let bh = h;
    for (let i = 0; i < BLOOM_LEVELS + this.extra; i++) {
      bw = Math.max(2, bw >> 1);
      bh = Math.max(2, bh >> 1);
      this.bloom.push(createTarget(gl, this.format, bw, bh, gl.LINEAR));
    }
  }

  /** Freeze the current picture, to dissolve it over what comes next. */
  hold(): void {
    if (!this.scene) return;
    deleteTarget(this.gl, this.ghost);
    this.ghost = this.copy(this.scene);
  }

  /** The glow of the picture drawn last, to be used for its parts. The caller deletes it. */
  keepGlow(): Target {
    return this.copy(this.bloom[0]!);
  }

  private copy(from: Target): Target {
    const { gl } = this;
    const to = createTarget(gl, this.format, from.w, from.h, gl.LINEAR);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to.fbo);
    gl.blitFramebuffer(0, 0, from.w, from.h, 0, 0, from.w, from.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return to;
  }

  /** Draw a picture, or a part of one that has the size set by `resize`. */
  draw(tiles: DrawTile[], look: Look, roll: number, filter: Filter, out: Output, seed: number, part: Part | null = null): void {
    const { gl } = this;
    const scene = this.scene!;
    const { w, h } = scene;
    const tall = part?.h ?? h;

    // --- Scene -----------------------------------------------------------
    const n = Math.min(tiles.length, MAX_TILES);
    for (let i = 0; i < n; i++) {
      const t = tiles[i]!;
      const o = i * 8;
      this.data[o] = t.x;
      this.data[o + 1] = t.y;
      this.data[o + 2] = t.size;
      this.data[o + 3] = t.alpha;
      this.data[o + 4] = t.atlasX;
      this.data[o + 5] = t.atlasY;
      this.data[o + 6] = this.core;
      this.data[o + 7] = t.density;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (n > 0) {
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, n * 8);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const p = this.composite.use();
      const baseInt = Math.floor(look.base);
      const la = look.lightAngle - roll;
      p.tex('uSamples', 0, this.samples.tex).tex('uPalette', 1, this.palette).f('uPaletteMix', this.paletteMix)
        .f2('uView', w, h).f2('uSpin', Math.cos(roll), Math.sin(roll))
        .i2('uBase', baseInt, 0).f4('uTone', look.base - baseInt, 1 / look.spread, look.cycles, look.phase)
        .f4('uLook', look.glow, look.relief, look.haze, look.density)
        .f2('uLight', Math.cos(la), Math.sin(la))
        // Lines are a pixel wide, or a thousandth of the picture on large screens.
        .f2('uScale', Math.max(0, Math.log2(tall / 1000)), Math.log2(tall)).i('uTaps', filter.taps).f('uWidth', filter.width);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(this.empty);
    }

    if (this.ghost && look.echo > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      this.echo.use().tex('uTex', 0, this.ghost.tex).f('uTime', 1 - look.echo).f('uAspect', w / h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
    } else if (this.ghost) {
      deleteTarget(gl, this.ghost);
      this.ghost = null;
    }

    if (!part) this.shine(scene);

    // --- Grade -----------------------------------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
    gl.viewport(0, 0, out.w, out.h);
    const whole = part ?? { w: out.w, h: out.h, x: 0, y: 0, glow: this.bloom[0]! };
    this.finish.use().tex('uScene', 0, scene.tex).tex('uBloom', 1, whole.glow.tex)
      .f4('uGrade', look.exposure, look.bloom / BLOOM_LEVELS, look.vignette, look.fade)
      .f4('uPart', whole.x / whole.w, whole.y / whole.h, out.w / whole.w, out.h / whole.h)
      .f2('uView', whole.w, whole.h).f('uSeed', seed);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (out.fbo) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Collect the light around bright spots in ever coarser copies of the picture, and add them up. */
  private shine(scene: Target): void {
    const { gl, extra } = this;
    let src = scene;
    this.down.use();
    this.bloom.forEach((dst, i) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, dst.w, dst.h);
      this.down.tex('uTex', 0, src.tex).f2('uPx', 1 / src.w, 1 / src.h).f('uFirst', i === 0 ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      src = dst;
    });
    gl.enable(gl.BLEND);
    this.up.use();
    for (let i = this.bloom.length - 1; i > 0; i--) {
      const from = this.bloom[i]!;
      const to = this.bloom[i - 1]!;
      // The additional levels of a large picture only pass the glow on. Otherwise it
      // would be narrower than in a small version of the same picture.
      const pass = i <= extra;
      gl.blendFunc(gl.ONE, pass ? gl.ZERO : gl.ONE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
      gl.viewport(0, 0, to.w, to.h);
      this.up.tex('uTex', 0, from.tex).f2('uPx', 1 / from.w, 1 / from.h).f('uGain', pass ? 1 : 0.85);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);
  }
}
