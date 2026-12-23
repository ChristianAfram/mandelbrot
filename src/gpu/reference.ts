import type { CPoint } from '../math/bigfixed';
import type { OrbitEnd } from '../math/orbit';
import type { OrbitChunk } from '../worker/protocol';
import { createTexture, uploadTexels, type GL } from './gl';
import { ORBIT_TEX_WIDTH } from './shaders/common';

/** A growable row-major RGBA32F array living in a texture. */
class TexelStore {
  tex: WebGLTexture | null = null;
  private rows = 0;
  private mirror = new Float32Array(0);
  private used = 0;

  constructor(private readonly gl: GL, private readonly expected: number) {}

  /** Writes `count` texels at `start`; contents survive reallocation. */
  write(start: number, count: number, data: Float32Array, dataStart = 0): void {
    if (count === 0) return;
    const end = start + count;
    if (end * 4 > this.mirror.length) {
      const next = new Float32Array(Math.max(end, this.expected, Math.floor(this.mirror.length / 2)) * 4);
      next.set(this.mirror);
      this.mirror = next;
    }
    this.mirror.set(data.subarray(dataStart * 4, (dataStart + count) * 4), start * 4);
    this.used = Math.max(this.used, end);
    const rows = Math.ceil(end / ORBIT_TEX_WIDTH);
    if (rows > this.rows) {
      const max = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number;
      this.rows = Math.min(max, Math.max(rows, Math.ceil(this.expected / ORBIT_TEX_WIDTH), this.rows * 4, 4));
      if (this.tex) this.gl.deleteTexture(this.tex);
      this.tex = createTexture(this.gl, this.gl.RGBA32F, ORBIT_TEX_WIDTH, this.rows, this.gl.NEAREST);
      uploadTexels(this.gl, this.tex, ORBIT_TEX_WIDTH, 0, this.used, this.mirror, 0);
    } else {
      uploadTexels(this.gl, this.tex!, ORBIT_TEX_WIDTH, start, count, data, dataStart);
    }
  }

  /** No further growth: drop the CPU copy. */
  seal(): void {
    this.mirror = new Float32Array(0);
  }

  get bytes(): number {
    return this.rows * ORBIT_TEX_WIDTH * 16 + this.mirror.byteLength;
  }

  dispose(): void {
    if (this.tex) this.gl.deleteTexture(this.tex);
    this.tex = null;
    this.seal();
  }
}

/** A reference orbit and its BLA table on the GPU, usable while still growing. */
export class GpuReference {
  /** Number of orbit entries available to shaders. */
  length = 0;
  end: OrbitEnd = 'open';
  lastUsed = 0;
  /** Worker milliseconds spent so far. */
  cost = 0;
  private readonly orbit: TexelStore;
  private readonly bla: TexelStore;

  constructor(
    gl: GL,
    readonly id: number,
    readonly center: CPoint,
    readonly prec: number,
    readonly period: number,
  ) {
    this.orbit = new TexelStore(gl, period > 0 ? period + 1 : 0);
    this.bla = new TexelStore(gl, period > 0 ? period + 8 : 0);
  }

  append(chunk: OrbitChunk): void {
    this.orbit.write(chunk.from, chunk.to - chunk.from, chunk.orbit);
    this.bla.write(chunk.slotFrom * 2, (chunk.slotTo - chunk.slotFrom) * 2, chunk.bla);
    for (let i = 0; i < chunk.lateSlots.length; i++) this.bla.write(chunk.lateSlots[i]! * 2, 2, chunk.lateBla, i * 2);
    this.length = chunk.to;
    this.end = chunk.end;
    this.cost += chunk.ms;
    if (this.closed) {
      this.orbit.seal();
      this.bla.seal();
    }
  }

  get closed(): boolean {
    return this.end !== 'open';
  }

  get orbitTex(): WebGLTexture | null {
    return this.orbit.tex;
  }

  get blaTex(): WebGLTexture | null {
    return this.bla.tex;
  }

  get bytes(): number {
    return this.orbit.bytes + this.bla.bytes;
  }

  dispose(): void {
    this.orbit.dispose();
    this.bla.dispose();
  }
}
