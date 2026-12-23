import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Mp4Writer, readFilmNote, type FilmTrack } from '../../src/export/mp4';

/** A box reader just large enough for the files at hand. */
interface Box {
  type: string;
  at: number;
  body: Buffer;
  children: Box[];
}

const CONTAINERS: Record<string, number> = {
  moov: 0, trak: 0, mdia: 0, minf: 0, stbl: 0, dinf: 0, edts: 0, udta: 0, meta: 4, ilst: 0, '©nam': 0, '©cmt': 0,
  stsd: 8, avc1: 78, hvc1: 78, vp09: 78, av01: 78,
};

function parse(data: Buffer, base = 0): Box[] {
  const list: Box[] = [];
  for (let at = 0; at < data.length; ) {
    const size = data.readUInt32BE(at);
    const type = data.toString('latin1', at + 4, at + 8);
    expect(size, `size of ${type}`).toBeGreaterThanOrEqual(8);
    expect(at + size, `end of ${type}`).toBeLessThanOrEqual(data.length);
    const body = data.subarray(at + 8, at + size);
    const skip = CONTAINERS[type];
    list.push({ type, at: base + at, body, children: skip === undefined ? [] : parse(body.subarray(skip), base + at + 8 + skip) });
    at += size;
  }
  return list;
}

const all = (boxes: Box[], type: string): Box[] => boxes.flatMap((b) => [...(b.type === type ? [b] : []), ...all(b.children, type)]);
const find = (boxes: Box[], type: string): Box | undefined => all(boxes, type)[0];
const u32s = (body: Buffer, from: number): number[] => Array.from({ length: (body.length - from) / 4 }, (_, i) => body.readUInt32BE(from + i * 4));

interface Sample {
  data: Buffer;
  key: boolean;
  /** Presentation time in frames. */
  frame: number;
}

/** Reads the samples back through the tables, as a player would. `start` is what was added to every offset. */
function samples(file: Buffer, start = 0): Sample[] {
  const boxes = parse(file);
  const sizes = u32s(find(boxes, 'stsz')!.body, 12);
  if (!sizes.length) return [];
  const wide = find(boxes, 'co64');
  const offsets = wide
    ? u32s(wide.body, 8).reduce<number[]>((list, v, i, v32) => (i % 2 ? [...list, v32[i - 1]! * 2 ** 32 + v] : list), [])
    : u32s(find(boxes, 'stco')!.body, 8);
  const stsc = u32s(find(boxes, 'stsc')!.body, 8);
  const step = find(boxes, 'stts')!.body.readUInt32BE(12);
  const ctts = find(boxes, 'ctts');
  const delays: number[] = [];
  if (ctts) {
    const runs = u32s(ctts.body, 8);
    for (let i = 0; i < runs.length; i += 2) delays.push(...Array<number>(runs[i]!).fill(runs[i + 1]!));
  }
  const elst = find(boxes, 'elst');
  const skip = elst ? elst.body.readInt32BE(12) : 0;
  const stss = find(boxes, 'stss');
  const keys = stss && new Set(u32s(stss.body, 8));
  const list: Sample[] = [];
  offsets.forEach((offset, chunk) => {
    let per = 0;
    for (let i = 0; i < stsc.length; i += 3) if (stsc[i]! <= chunk + 1) per = stsc[i + 1]!;
    let at = offset - start;
    for (let k = 0; k < per; k++) {
      const n = list.length;
      list.push({ data: file.subarray(at, at + sizes[n]!), key: keys ? keys.has(n + 1) : true, frame: (n * step + (delays[n] ?? 0) - skip) / step });
      at += sizes[n]!;
    }
  });
  expect(list.length).toBe(sizes.length);
  return list;
}

async function mux(track: FilmTrack, chunks: Sample[], start = 0): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  const writer = new Mp4Writer((bytes) => void parts.push(bytes), start);
  await writer.begin(track);
  for (const c of chunks) await writer.add(c);
  await writer.finish();
  return Buffer.concat(parts);
}

const plain: FilmTrack = { codec: 'vp09.00.51.08', w: 64, h: 48, fps: 30 };
const noise = (length: number, seed: number): Buffer => Buffer.from(Uint8Array.from({ length }, (_, i) => (i * 31 + seed * 7) & 255));
const made = (count: number, length = 100): Sample[] => Array.from({ length: count }, (_, i) => ({ data: noise(length, i), key: i % 10 === 0, frame: i }));

/** Films of twelve frames made by ffmpeg: x264 with B-frames, libvpx and libaom. */
const fixture = (name: string): Buffer => readFileSync(new URL(`../fixtures/film-${name}.mp4`, import.meta.url));

describe('Mp4Writer', () => {
  for (const [name, codec, config] of [['h264', 'avc1.64000a', 'avcC'], ['vp9', 'vp09.00.10.08', 'vpcC'], ['av1', 'av01.0.00M.08', 'av1C']] as const) {
    it(`carries a real ${name} stream unchanged`, async () => {
      const source = fixture(name);
      const theirs = find(parse(source), config)!.body;
      const chunks = samples(source);
      expect(chunks).toHaveLength(12);
      // An av1C record is left out, so that it has to be built from the stream.
      const description = name === 'h264' ? theirs : undefined;
      const film = await mux({ codec: name === 'vp9' ? `${codec}.01.02.02.02.00` : codec, w: 64, h: 48, fps: 30, description }, chunks);
      expect(samples(film)).toEqual(chunks);
      const boxes = parse(film);
      expect(boxes.map((b) => b.type)).toEqual(['ftyp', 'mdat', 'moov']);
      expect(find(boxes, config)!.body).toEqual(theirs);
      expect(find(boxes, 'mdhd')!.body.readUInt32BE(12)).toBe(90000);
      expect(find(boxes, 'mdhd')!.body.readUInt32BE(16)).toBe(12 * 3000);
      expect(find(boxes, 'ctts') !== undefined).toBe(name === 'h264');
      expect(find(boxes, 'elst') !== undefined).toBe(name === 'h264');
    });
  }

  it('drops the temporal delimiters of AV1', async () => {
    const chunks = samples(fixture('av1'));
    const delimited = chunks.map((c) => ({ ...c, data: Buffer.concat([Buffer.from([0x12, 0]), c.data]) }));
    const film = await mux({ ...plain, codec: 'av01.0.00M.08' }, delimited);
    expect(samples(film)).toEqual(chunks);
  });

  it('shows the pictures of a reordered film that was cut off from time 0 without gaps', async () => {
    const order = [0, 3, 1, 2, 6];
    const film = await mux(plain, order.map((frame, i) => ({ data: noise(10, i), key: i === 0, frame })));
    expect(samples(film).map((s) => s.frame)).toEqual([0, 3, 1, 2, 4]);
  });

  it('starts a new mdat after a second or a megabyte', async () => {
    const short = await mux(plain, made(75));
    expect(all(parse(short), 'mdat')).toHaveLength(3);
    expect(samples(short).map((s) => s.data)).toEqual(made(75).map((s) => s.data));
    const large = await mux(plain, made(7, 400_000));
    expect(all(parse(large), 'mdat')).toHaveLength(3);
    expect(samples(large).map((s) => s.data)).toEqual(made(7, 400_000).map((s) => s.data));
  });

  it('uses 64-bit offsets beyond 4 GB', async () => {
    const start = 2 ** 32 - 1000;
    const film = await mux(plain, made(75), start);
    expect(find(parse(film), 'co64')).toBeDefined();
    expect(find(parse(film), 'stco')).toBeUndefined();
    expect(samples(film, start).map((s) => s.data)).toEqual(made(75).map((s) => s.data));
    expect(find(parse(await mux(plain, made(75))), 'co64')).toBeUndefined();
  });

  it('is complete however early it ends', async () => {
    for (const count of [0, 1, 31]) expect(samples(await mux(plain, made(count)))).toHaveLength(count);
  });

  it('copes with hours of reordered pictures', async () => {
    // Decoded in the order 0 2 1 4 3 and so on, so that no two neighbours share an offset.
    const count = 200_000;
    const parts: Uint8Array[] = [];
    const writer = new Mp4Writer((bytes) => void parts.push(bytes));
    await writer.begin(plain);
    for (let i = 0; i < count; i++) void writer.add({ data: noise(1, i), key: i === 0, frame: i === 0 ? 0 : i % 2 ? i + 1 : i - 1 });
    await writer.finish();
    expect(find(parse(Buffer.concat(parts)), 'ctts')!.body.readUInt32BE(4)).toBe(count);
  });

  it('copies what it is given and writes in order without being waited for', async () => {
    const parts: Uint8Array[] = [];
    const writer = new Mp4Writer(async (bytes) => {
      await new Promise((resolve) => setTimeout(resolve, parts.length ? 0 : 5));
      parts.push(bytes);
    });
    const data = new Uint8Array(10);
    void writer.begin(plain);
    for (let i = 0; i < 70; i++) {
      data.fill(i);
      void writer.add({ data, key: true, frame: i });
    }
    await writer.finish();
    const film = Buffer.concat(parts);
    expect(parse(film)[0]!.type).toBe('ftyp');
    expect(samples(film).map((s) => s.data[9])).toEqual(Array.from({ length: 70 }, (_, i) => i));
  });

  it('passes on a failed write', async () => {
    const writer = new Mp4Writer(() => Promise.reject(new Error('disk full')));
    await expect(writer.begin(plain)).rejects.toThrow('disk full');
    await expect(writer.finish()).rejects.toThrow('disk full');
  });

  it('tags the colours as they were encoded, or not at all', async () => {
    const colr = async (colour: VideoColorSpaceInit): Promise<[Buffer | undefined, number[]]> => {
      const boxes = parse(await mux({ ...plain, colour }, made(1)));
      return [find(boxes, 'colr')?.body, [...find(boxes, 'vpcC')!.body.subarray(6, 10)]];
    };
    const [tag, vp9] = await colr({ primaries: 'smpte170m', transfer: 'iec61966-2-1', matrix: 'smpte170m', fullRange: true });
    expect(tag).toEqual(Buffer.from([...Buffer.from('nclx'), 0, 6, 0, 13, 0, 6, 128]));
    expect(vp9).toEqual([(8 << 4) | (1 << 1) | 1, 6, 13, 6]);
    const [none, unspecified] = await colr({ primaries: 'bt709', transfer: null, matrix: 'bt709' });
    expect(none).toBeUndefined();
    expect(unspecified.slice(1)).toEqual([2, 2, 2]);
  });

  it('reads title and note back', async () => {
    for (const note of ['Seahorse valley, 10^1007 — 深度 🌀', 'x'.repeat(3000), '']) {
      const film = await mux({ ...plain, title: 'Zoom ∞', note }, made(40));
      expect(await readFilmNote(new Blob([new Uint8Array(film)]))).toBe(note);
      expect(find(parse(film), '©nam')!.children[0]!.body.toString('utf8', 8)).toBe('Zoom ∞');
    }
  });

  it('finds no note where there is none', async () => {
    const film = await mux(plain, made(3));
    const noted = await mux({ ...plain, note: 'n' }, made(3));
    for (const bytes of [film, noted.subarray(0, noted.length - 1), Buffer.from('not a film at all'), Buffer.alloc(0)]) {
      expect(await readFilmNote(new Blob([new Uint8Array(bytes)]))).toBeNull();
    }
  });
});
