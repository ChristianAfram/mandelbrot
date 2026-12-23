import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PngWriter, readPngText } from '../../src/export/png';
import { rng } from '../support/random';

interface Chunk {
  type: string;
  data: Buffer;
}

/** Bit by bit, so that it shares nothing with the table in the writer. */
function crc(bytes: Buffer): number {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return ~c >>> 0;
}

function chunks(file: Buffer): Chunk[] {
  expect([...file.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const list: Chunk[] = [];
  for (let at = 8; at < file.length; ) {
    const size = file.readUInt32BE(at);
    const type = file.toString('latin1', at + 4, at + 8);
    expect(file.readUInt32BE(at + 8 + size), `CRC of ${type}`).toBe(crc(file.subarray(at + 4, at + 8 + size)));
    list.push({ type, data: file.subarray(at + 8, at + 8 + size) });
    at += size + 12;
  }
  return list;
}

/** RGB pixels and the filter of every row. */
function decode(file: Buffer): { pixels: Buffer; filters: number[] } {
  const list = chunks(file);
  const header = list[0]!.data;
  const w = header.readUInt32BE(0);
  const h = header.readUInt32BE(4);
  const raw = inflateSync(Buffer.concat(list.filter((c) => c.type === 'IDAT').map((c) => c.data)));
  const stride = w * 3;
  expect(raw.length).toBe(h * (stride + 1));
  const pixels = Buffer.alloc(h * stride);
  const filters: number[] = [];
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)]!;
    filters.push(filter);
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const a = x >= 3 ? pixels[at - 3]! : 0;
      const b = y ? pixels[at - stride]! : 0;
      const c = x >= 3 && y ? pixels[at - stride - 3]! : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      pixels[at] = raw[y * (stride + 1) + 1 + x]! + [0, a, b, (a + b) >> 1, paeth][filter]!;
    }
  }
  return { pixels, filters };
}

const rgb = (rgba: Uint8Array): Buffer => Buffer.from(rgba.filter((_, i) => i % 4 !== 3));

/** Bands of different character, so that every filter has rows it is best at. */
function picture(w: number, h: number): Uint8Array {
  const random = rng(7);
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const band = Math.floor(y / 8) % 6;
      for (let k = 0; k < 4; k++) {
        data[(y * w + x) * 4 + k] = [
          random() * 256,
          x * 3 + k * 40 + (y % 8) * 91,
          (x * 97 + k * 13) ^ (x >> 2),
          (x + y) * 2 + k,
          x * x * 0.01 + y * y * 0.3 + x * y * 0.05,
          k * 80,
        ][band]!;
      }
    }
  }
  return data;
}

async function encode(w: number, h: number, rgba: Uint8Array, text: Record<string, string> = {}, step = h): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  const writer = new PngWriter(w, h, text, (bytes) => void parts.push(bytes));
  const buffer = new Uint8Array(step * w * 4);
  for (let y = 0; y < h; y += step) {
    const rows = rgba.subarray(y * w * 4, Math.min(h, y + step) * w * 4);
    buffer.set(rows);
    await writer.rows(buffer.subarray(0, rows.length));
    // The caller may reuse its buffer at once.
    buffer.fill(1);
  }
  await writer.finish();
  return Buffer.concat(parts);
}

describe('PngWriter', () => {
  it('keeps every pixel, however the rows are handed over', async () => {
    const [w, h] = [211, 96];
    const image = picture(w, h);
    for (const step of [1, 7, h]) {
      const file = await encode(w, h, image, {}, step);
      expect(chunks(file).map((c) => c.type)).toEqual(['IHDR', 'sRGB', 'IDAT', 'IEND']);
      const { pixels, filters } = decode(file);
      expect(pixels.equals(rgb(image))).toBe(true);
      expect(new Set(filters)).toEqual(new Set([0, 1, 2, 3, 4]));
    }
  });

  it('describes itself as 8-bit sRGB', async () => {
    const [header, srgb] = chunks(await encode(1, 1, new Uint8Array([1, 2, 3, 4])));
    expect([...header!.data]).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
    expect([...srgb!.data]).toEqual([0]);
  });

  it('splits a large picture into many IDAT chunks', async () => {
    const [w, h] = [700, 600];
    const random = rng(1);
    const image = Uint8Array.from({ length: w * h * 4 }, () => random() * 256);
    const file = await encode(w, h, image, {}, 100);
    expect(chunks(file).filter((c) => c.type === 'IDAT').length).toBeGreaterThan(3);
    expect(decode(file).pixels.equals(rgb(image))).toBe(true);
  });

  it('writes Latin-1 as tEXt and everything else as iTXt, and reads both back', async () => {
    const text = { Software: 'Mandelbrot', Author: 'Zoë', Comment: 'Depth 10^1007 — 深度 🌀', Note: 'é'.repeat(3000), Long: '∞'.repeat(3000), Empty: '' };
    const file = await encode(2, 2, new Uint8Array(16), text);
    expect(chunks(file).filter((c) => c.type.endsWith('Xt')).map((c) => c.type)).toEqual(['tEXt', 'tEXt', 'iTXt', 'tEXt', 'iTXt', 'tEXt']);
    expect(await readPngText(new Blob([new Uint8Array(file)]))).toEqual(text);
    expect(await readPngText(new Blob(['not a picture']))).toEqual({});
  });

  it('waits for write and passes on its failure', async () => {
    let busy = false;
    let overlapped = false;
    const slow = new PngWriter(512, 512, {}, async () => {
      overlapped ||= busy;
      busy = true;
      await new Promise((resolve) => setTimeout(resolve, 2));
      busy = false;
    });
    await slow.rows(picture(512, 512));
    await slow.finish();
    expect(overlapped).toBe(false);

    const random = rng(3);
    const image = Uint8Array.from({ length: 1000 * 1000 * 4 }, () => random() * 256);
    let calls = 0;
    const broken = new PngWriter(1000, 1000, {}, () => (++calls > 3 ? Promise.reject(new Error('disk full')) : Promise.resolve()));
    await expect(broken.rows(image).then(() => broken.finish())).rejects.toThrow('disk full');
  });

  it('refuses rows that do not fit', async () => {
    const writer = new PngWriter(4, 2, {}, () => {});
    await expect(writer.rows(new Uint8Array(15))).rejects.toThrow();
    await expect(writer.rows(new Uint8Array(48))).rejects.toThrow();
    await writer.rows(new Uint8Array(16));
    await expect(writer.finish()).rejects.toThrow('missing');
  });
});
