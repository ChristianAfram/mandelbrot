/**
 * Writes a PNG row by row, for pictures too large for a canvas. Rows are
 * filtered here and compressed by the platform while they arrive, so only a few
 * megabytes are held at any time.
 */

type Write = (bytes: Uint8Array) => Promise<void> | void;

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
/** Filtered bytes handed to the compressor at once. */
const BLOCK = 1 << 18;
const IDAT = 1 << 18;
/** Longest stretch of work before the thread gets a turn, ms. Short, because in Node the compressor only moves on then. */
const SLICE = 1;

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(bytes: Uint8Array, from: number, to: number): number {
  let c = -1;
  for (let i = from; i < to; i++) c = CRC[(c ^ bytes[i]!) & 255]! ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(data.length + 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) bytes[4 + i] = type.charCodeAt(i);
  bytes.set(data, 8);
  view.setUint32(data.length + 8, crc32(bytes, 4, data.length + 8));
  return bytes;
}

const isLatin1 = (text: string): boolean => /^[\x01-\xff]*$/.test(text);
const latin = (text: string): number[] => Array.from(text, (c) => c.charCodeAt(0));

function textChunk(key: string, value: string): Uint8Array {
  if (!key || key.length > 79 || !isLatin1(key)) throw new Error(`PNG: "${key}" cannot be a keyword`);
  if (isLatin1(value) || !value) return chunk('tEXt', Uint8Array.from([...latin(key), 0, ...latin(value)]));
  // No compression, no language, no translated keyword.
  const head = [...latin(key), 0, 0, 0, 0, 0];
  const body = new TextEncoder().encode(value);
  const data = new Uint8Array(head.length + body.length);
  data.set(head);
  data.set(body, head.length);
  return chunk('iTXt', data);
}

/**
 * A turn for everything else that waits on this thread; timers would be
 * throttled. The channel lives for one call, because an open one keeps Node
 * running. Node handles a run of messages without looking at anything else,
 * the compressor included, so there `setImmediate` takes the turn.
 */
function breather(): { breathe: () => Promise<void>; close: () => void } {
  if (typeof setImmediate === 'function') return { breathe: () => new Promise((resolve) => void setImmediate(resolve)), close: () => {} };
  const channel = new MessageChannel();
  let wake = (): void => {};
  channel.port1.onmessage = () => wake();
  return {
    breathe: () =>
      new Promise((resolve) => {
        wake = resolve;
        channel.port2.postMessage(null);
      }),
    close: () => channel.port1.close(),
  };
}

/** How far a byte, read as signed, is from zero; indexed by a difference modulo 1024. */
const COST = new Uint8Array(1024).map((_, i) => ((i & 255) < 128 ? i & 255 : 256 - (i & 255)));

/**
 * The Paeth predictor relative to the upper left byte, looked up by
 * (above - corner, left - corner): branches on picture data are mostly guessed wrong.
 */
const PAETH = new Int16Array(512 * 512);
for (let p = -255; p <= 255; p++) {
  for (let q = -255; q <= 255; q++) {
    const left = Math.abs(p);
    const up = Math.abs(q);
    const corner = Math.abs(p + q);
    PAETH[((p + 255) << 9) | (q + 255)] = left <= up && left <= corner ? q : up <= corner ? p : 0;
  }
}

/**
 * Filters one row into `out`, with whichever of the five filters leaves the
 * smallest sum of absolute differences. `row` and `above` hold RGB after three
 * zero bytes, which stand for the pixel left of the picture.
 */
function filterRow(row: Uint8Array, above: Uint8Array, out: Uint8Array, at: number): void {
  const end = row.length;
  let none = 0;
  let sub = 0;
  let up = 0;
  let average = 0;
  let paeth = 0;
  for (let i = 3; i < end; i++) {
    const x = row[i]!;
    const a = row[i - 3]!;
    const b = above[i]!;
    const c = above[i - 3]!;
    none += COST[x]!;
    sub += COST[(x - a) & 1023]!;
    up += COST[(x - b) & 1023]!;
    average += COST[(x - ((a + b) >> 1)) & 1023]!;
    paeth += COST[(x - c - PAETH[((b - c + 255) << 9) | (a - c + 255)]!) & 1023]!;
  }
  let type = 0;
  let least = none;
  if (sub < least) (type = 1), (least = sub);
  if (up < least) (type = 2), (least = up);
  if (average < least) (type = 3), (least = average);
  if (paeth < least) type = 4;

  out[at] = type;
  // A byte array keeps the low eight bits of what is stored in it.
  const shift = at - 2;
  if (type === 0) out.set(row.subarray(3), at + 1);
  else if (type === 1) for (let i = 3; i < end; i++) out[shift + i] = row[i]! - row[i - 3]!;
  else if (type === 2) for (let i = 3; i < end; i++) out[shift + i] = row[i]! - above[i]!;
  else if (type === 3) for (let i = 3; i < end; i++) out[shift + i] = row[i]! - ((row[i - 3]! + above[i]!) >> 1);
  else {
    for (let i = 3; i < end; i++) {
      const c = above[i - 3]!;
      out[shift + i] = row[i]! - c - PAETH[((above[i]! - c + 255) << 9) | (row[i - 3]! - c + 255)]!;
    }
  }
}

export class PngWriter {
  private readonly head: Uint8Array[];
  private row: Uint8Array;
  private above: Uint8Array;
  private block: Uint8Array<ArrayBuffer> | null = null;
  private used = 0;
  private done = 0;
  private closed = false;
  private turn = -Infinity;
  private input: WritableStreamDefaultWriter<BufferSource> | null = null;
  private sent: Promise<void> = Promise.resolve();
  private output: Promise<void> = Promise.resolve();
  private failure: Promise<never> | null = null;

  constructor(
    private readonly w: number,
    private readonly h: number,
    text: Record<string, string>,
    private readonly write: Write,
  ) {
    if (!(Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0)) throw new Error(`PNG: ${w} × ${h} is not a size`);
    const header = new Uint8Array(13);
    const view = new DataView(header.buffer);
    view.setUint32(0, w);
    view.setUint32(4, h);
    header.set([8, 2, 0, 0, 0], 8);
    this.head = [
      Uint8Array.from(SIGNATURE),
      chunk('IHDR', header),
      chunk('sRGB', new Uint8Array(1)),
      ...Object.entries(text).map(([key, value]) => textChunk(key, value)),
    ];
    this.row = new Uint8Array(3 + w * 3);
    this.above = new Uint8Array(3 + w * 3);
  }

  /**
   * The next rows from top to bottom, tightly packed RGBA; alpha is dropped. Any
   * number of rows per call. Wait for each call before making the next.
   */
  async rows(rgba: Uint8Array): Promise<void> {
    const stride = this.w * 4;
    const count = rgba.length / stride;
    if (this.closed || !Number.isInteger(count) || this.done + count > this.h) throw new Error('PNG: these rows do not fit the picture');
    await this.start();
    const length = 1 + this.w * 3;
    const pause = breather();
    try {
      for (let y = 0; y < count; y++) {
        const row = this.row;
        for (let from = y * stride, to = 3; to < row.length; from += 4, to += 3) {
          row[to] = rgba[from]!;
          row[to + 1] = rgba[from + 1]!;
          row[to + 2] = rgba[from + 2]!;
        }
        this.block ??= new Uint8Array(Math.max(1, Math.floor(BLOCK / length)) * length);
        filterRow(row, this.above, this.block, this.used);
        this.used += length;
        this.row = this.above;
        this.above = row;
        this.done++;
        if (this.used === this.block.length) await this.compress();
        if (performance.now() - this.turn > SLICE) {
          await pause.breathe();
          this.turn = performance.now();
        }
      }
    } finally {
      pause.close();
    }
  }

  async finish(): Promise<void> {
    if (this.closed) throw new Error('PNG: the picture is already finished');
    if (this.done !== this.h) throw new Error(`PNG: ${this.h - this.done} rows are missing`);
    this.closed = true;
    await this.compress();
    await this.guard(this.sent);
    await this.guard(this.input!.close());
    await this.guard(this.output);
    await this.write(chunk('IEND', new Uint8Array(0)));
  }

  private async start(): Promise<void> {
    if (this.input) return;
    const stream = new CompressionStream('deflate');
    this.input = stream.writable.getWriter();
    for (const bytes of this.head) await this.write(bytes);
    const reader = stream.readable.getReader();
    this.output = this.drain(reader);
    this.failure = new Promise<never>((_, reject) => {
      this.output.catch((error: unknown) => {
        reject(error);
        // Lets the compressor, and whoever waits for it, stop.
        reader.cancel(error).catch(() => {});
      });
    });
    this.failure.catch(() => {});
  }

  /** Without this, a failed `write` would leave the compressor full and the caller waiting for ever. */
  private guard(step: Promise<void>): Promise<void> {
    step.catch(() => {});
    return Promise.race([this.failure!, step]);
  }

  /** Hands the block over and returns once the one before it is taken, so filtering and compressing overlap. */
  private async compress(): Promise<void> {
    if (!this.block || !this.used) return;
    await this.guard(this.sent);
    this.sent = this.input!.write(this.block.subarray(0, this.used));
    this.sent.catch(() => {});
    this.block = null;
    this.used = 0;
  }

  private async drain(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    let parts: Uint8Array[] = [];
    let bytes = 0;
    const flush = async (): Promise<void> => {
      if (!bytes) return;
      const data = new Uint8Array(bytes);
      let at = 0;
      for (const p of parts) {
        data.set(p, at);
        at += p.length;
      }
      parts = [];
      bytes = 0;
      await this.write(chunk('IDAT', data));
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      parts.push(value);
      bytes += value.length;
      if (bytes >= IDAT) await flush();
    }
    await flush();
  }
}

export async function readPngText(file: Blob): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  const start = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (start.length < 8 || SIGNATURE.some((byte, i) => start[i] !== byte)) return found;
  const latin1 = (bytes: Uint8Array): string => Array.from(bytes, (b) => String.fromCharCode(b)).join('');
  for (let at = 8; at + 12 <= file.size; ) {
    const head = new DataView(await file.slice(at, at + 8).arrayBuffer());
    const size = head.getUint32(0);
    const type = String.fromCharCode(head.getUint8(4), head.getUint8(5), head.getUint8(6), head.getUint8(7));
    if (type === 'IEND') break;
    if ((type === 'tEXt' || type === 'iTXt') && at + 12 + size <= file.size) {
      const data = new Uint8Array(await file.slice(at + 8, at + 8 + size).arrayBuffer());
      let end = data.indexOf(0);
      if (end > 0) {
        const key = latin1(data.subarray(0, end));
        if (type === 'tEXt') found[key] = latin1(data.subarray(end + 1));
        else if (data[end + 1] === 0) {
          // Skip the language and the translated keyword.
          end = data.indexOf(0, data.indexOf(0, end + 3) + 1);
          found[key] = new TextDecoder().decode(data.subarray(end + 1));
        }
      }
    }
    at += size + 12;
  }
  return found;
}
