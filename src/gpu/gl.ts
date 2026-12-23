/** Thin helpers over WebGL2. No state tracking beyond uniform-location caching. */

export type GL = WebGL2RenderingContext;

export class GpuError extends Error {}

interface ParallelCompile {
  readonly COMPLETION_STATUS_KHR: number;
}

export class Program {
  readonly handle: WebGLProgram;
  private readonly locations = new Map<string, WebGLUniformLocation | null>();
  private linked = false;
  private readonly shaders: WebGLShader[] = [];

  constructor(
    private readonly gl: GL,
    readonly label: string,
    vertex: string,
    fragment: string,
    private readonly parallel: ParallelCompile | null,
  ) {
    this.handle = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      gl.attachShader(this.handle, sh);
      this.shaders.push(sh);
    }
    gl.linkProgram(this.handle);
  }

  /** True once the driver has finished; never blocks when the extension exists. */
  get ready(): boolean {
    if (this.linked) return true;
    if (this.parallel && !this.gl.getProgramParameter(this.handle, this.parallel.COMPLETION_STATUS_KHR)) return false;
    this.check();
    return true;
  }

  private check(): void {
    const { gl } = this;
    if (!gl.getProgramParameter(this.handle, gl.LINK_STATUS) && !gl.isContextLost()) {
      const logs = this.shaders.map((s) => gl.getShaderInfoLog(s)).filter(Boolean).join('\n');
      throw new GpuError(`${this.label}: ${logs || gl.getProgramInfoLog(this.handle) || 'link failed'}`);
    }
    for (const s of this.shaders) gl.deleteShader(s);
    this.linked = true;
  }

  use(): this {
    if (!this.linked) this.check();
    this.gl.useProgram(this.handle);
    return this;
  }

  loc(name: string): WebGLUniformLocation | null {
    let l = this.locations.get(name);
    if (l === undefined) {
      l = this.gl.getUniformLocation(this.handle, name);
      this.locations.set(name, l);
    }
    return l;
  }

  i(name: string, v: number): this { this.gl.uniform1i(this.loc(name), v); return this; }
  f(name: string, v: number): this { this.gl.uniform1f(this.loc(name), v); return this; }
  f2(name: string, x: number, y: number): this { this.gl.uniform2f(this.loc(name), x, y); return this; }
  f3(name: string, x: number, y: number, z: number): this { this.gl.uniform3f(this.loc(name), x, y, z); return this; }
  f4(name: string, x: number, y: number, z: number, w: number): this { this.gl.uniform4f(this.loc(name), x, y, z, w); return this; }
  i2(name: string, x: number, y: number): this { this.gl.uniform2i(this.loc(name), x, y); return this; }
  fv4(name: string, v: Float32Array): this { this.gl.uniform4fv(this.loc(name), v); return this; }
  iv4(name: string, v: Int32Array): this { this.gl.uniform4iv(this.loc(name), v); return this; }

  tex(name: string, unit: number, texture: WebGLTexture | null, target: number = this.gl.TEXTURE_2D): this {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target, texture);
    gl.uniform1i(this.loc(name), unit);
    return this;
  }
}

export interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
}

export function createTexture(gl: GL, format: number, w: number, h: number, filter: number, levels = 1): WebGLTexture {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, levels, format, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

export function createFramebuffer(gl: GL, ...textures: WebGLTexture[]): WebGLFramebuffer {
  const f = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  textures.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
  gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
  return f;
}

export function createTarget(gl: GL, format: number, w: number, h: number, filter: number): Target {
  const tex = createTexture(gl, format, w, h, filter);
  return { tex, fbo: createFramebuffer(gl, tex), w, h };
}

export function deleteTarget(gl: GL, t: Target | null): void {
  if (!t) return;
  gl.deleteFramebuffer(t.fbo);
  gl.deleteTexture(t.tex);
}

/** Write `count` RGBA32F texels starting at linear index `start` of a row-major texture. */
export function uploadTexels(gl: GL, tex: WebGLTexture, width: number, start: number, count: number, data: Float32Array, dataStart: number): void {
  gl.bindTexture(gl.TEXTURE_2D, tex);
  let at = start;
  let src = dataStart;
  let left = count;
  while (left > 0) {
    const x = at % width;
    const y = (at - x) / width;
    // A run is either a partial row or as many whole rows as fit.
    const rows = x === 0 ? Math.floor(left / width) : 0;
    const n = rows > 0 ? rows * width : Math.min(left, width - x);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, rows > 0 ? width : n, rows > 0 ? rows : 1, gl.RGBA, gl.FLOAT, data, src * 4);
    at += n;
    src += n;
    left -= n;
  }
}

/**
 * Asynchronous pixel readback: copies into a buffer object, then polls a fence.
 * Never stalls the pipeline.
 */
export class Readback<T> {
  /** Buffers are reused in rotation, long after their contents were consumed. */
  private readonly free: WebGLBuffer[] = [];
  private made = 0;
  private readonly pending: { buffer: WebGLBuffer; sync: WebGLSync; words: number; tag: T }[] = [];

  constructor(private readonly gl: GL, private readonly maxWords: number) {}

  /** Read RGBA32UI from the bound framebuffer. */
  request(w: number, h: number, tag: T): void {
    const { gl } = this;
    let buffer = this.made < 6 ? undefined : this.free.shift();
    if (!buffer) {
      buffer = gl.createBuffer()!;
      this.made++;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, this.maxWords * 4, gl.STREAM_READ);
    } else {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    }
    gl.readPixels(0, 0, w, h, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!;
    this.pending.push({ buffer, sync, words: w * h * 4, tag });
  }

  get inFlight(): number {
    return this.pending.length;
  }

  /** Deliver every finished readback, oldest first. */
  poll(deliver: (data: Uint32Array, tag: T) => void): void {
    const { gl } = this;
    while (this.pending.length > 0) {
      const head = this.pending[0]!;
      const st = gl.clientWaitSync(head.sync, 0, 0);
      if (st === gl.TIMEOUT_EXPIRED) return;
      this.pending.shift();
      gl.deleteSync(head.sync);
      if (st !== gl.WAIT_FAILED) {
        const out = new Uint32Array(head.words);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, head.buffer);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        deliver(out, head.tag);
      }
      this.free.push(head.buffer);
    }
  }
}
