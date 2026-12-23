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

const MAX_TILES = 2048;
const BLOOM_LEVELS = 6;

export class Compositor {
  private scene: Target | null = null;
  /** The last picture before a cut. */
  private ghost: Target | null = null;
  private bloom: Target[] = [];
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
    private readonly samples: Target,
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
    let bw = w;
    let bh = h;
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      bw = Math.max(2, bw >> 1);
      bh = Math.max(2, bh >> 1);
      this.bloom.push(createTarget(gl, this.format, bw, bh, gl.LINEAR));
    }
  }

  /** Freeze the current picture, to dissolve it over what comes next. */
  hold(): void {
    const { gl, scene } = this;
    if (!scene) return;
    deleteTarget(gl, this.ghost);
    this.ghost = createTarget(gl, this.format, scene.w, scene.h, gl.LINEAR);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scene.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.ghost.fbo);
    gl.blitFramebuffer(0, 0, scene.w, scene.h, 0, 0, scene.w, scene.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  draw(tiles: DrawTile[], look: Look, roll: number, taps: number, outW: number, outH: number, seed: number): void {
    const { gl } = this;
    const scene = this.scene!;
    const { w, h } = scene;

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
        .f2('uScale', Math.max(0, Math.log2(h / 1000)), Math.log2(h)).i('uTaps', taps);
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

    // --- Bloom -----------------------------------------------------------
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
    gl.blendFunc(gl.ONE, gl.ONE);
    this.up.use();
    for (let i = BLOOM_LEVELS - 1; i > 0; i--) {
      const from = this.bloom[i]!;
      const to = this.bloom[i - 1]!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
      gl.viewport(0, 0, to.w, to.h);
      this.up.tex('uTex', 0, from.tex).f2('uPx', 1 / from.w, 1 / from.h).f('uGain', 0.85);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);

    // --- Grade -----------------------------------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, outW, outH);
    this.finish.use().tex('uScene', 0, scene.tex).tex('uBloom', 1, this.bloom[0]!.tex)
      .f4('uGrade', look.exposure, look.bloom / BLOOM_LEVELS, look.vignette, look.fade)
      .f2('uView', outW, outH).f('uSeed', seed);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
