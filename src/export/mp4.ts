/**
 * Writes a film as MP4 strictly from front to back, so that the bytes can go into
 * a file while the pictures are still being computed: media data in many small
 * `mdat` boxes, and the index (`moov`) once, at the end.
 */

export interface FilmTrack {
  /** Codec string of WebCodecs, e.g. avc1.640033, hvc1.1.6.L153.B0, vp09.00.51.08, av01.0.13M.08 */
  codec: string;
  w: number;
  h: number;
  /** Frames per second; all frames last equally long. */
  fps: number;
  /** avcC / hvcC / av1C payload as given by WebCodecs (decoderConfig.description); absent for VP9 and usually for AV1. */
  description?: Uint8Array;
  /** The colour space as WebCodecs reports it; browsers do not all encode canvas pictures with the same one. */
  colour?: VideoColorSpaceInit;
  title?: string;
  /** Free text stored as the comment of the film; readFilmNote finds it again. */
  note?: string;
}

type Write = (bytes: Uint8Array) => Promise<void> | void;
type Entry = 'avc1' | 'avc3' | 'hvc1' | 'hev1' | 'vp09' | 'av01';

const MDAT_BYTES = 1 << 20;
const WORD = 2 ** 32;
const OBU_SEQUENCE_HEADER = 1;
const OBU_TEMPORAL_DELIMITER = 2;

const utf8 = new TextEncoder();

function join(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** Big-endian numbers, `size` bytes each. */
function numbers(size: 1 | 2 | 4 | 8, values: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(size * values.length);
  values.forEach((value, i) => {
    let rest = value < 0 ? value + 2 ** (size * 8) : value;
    for (let k = size - 1; k >= 0; k--) {
      bytes[i * size + k] = rest % 256;
      rest = Math.floor(rest / 256);
    }
  });
  return bytes;
}
const u8 = (...v: number[]): Uint8Array => numbers(1, v);
const u16 = (...v: number[]): Uint8Array => numbers(2, v);
const u32 = (...v: number[]): Uint8Array => numbers(4, v);

/** One byte per character: box names contain the Latin-1 character ©. */
const latin = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((n, p) => n + p.length, 8);
  return join([u32(size), latin(type), ...parts]);
}
const fullBox = (type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array => box(type, u32(version * 2 ** 24 + flags), ...parts);

interface Obu {
  type: number;
  bytes: Uint8Array;
}

/** The units of an AV1 temporal unit in the "low overhead" format that WebCodecs delivers. */
function obus(data: Uint8Array): Obu[] {
  const list: Obu[] = [];
  let at = 0;
  while (at < data.length) {
    const head = data[at]!;
    let end = at + (head & 4 ? 2 : 1);
    if (head & 2) {
      let size = 0;
      let scale = 1;
      let byte: number;
      do {
        byte = data[end++]!;
        size += (byte & 127) * scale;
        scale *= 128;
      } while (byte & 128);
      end += size;
    } else end = data.length;
    list.push({ type: (head >> 3) & 15, bytes: data.subarray(at, end) });
    at = end;
  }
  return list;
}

function av1Config(codec: string, sequenceHeader: Uint8Array): Uint8Array {
  const [, profile = '0', level = '00M', depth = '08', mono = '0', chroma = '110'] = codec.split('.');
  const bits = Number(depth);
  const flags =
    (level.endsWith('H') ? 128 : 0) | (bits > 8 ? 64 : 0) | (bits === 12 ? 32 : 0) | (mono === '1' ? 16 : 0) |
    (chroma[0] === '1' ? 8 : 0) | (chroma[1] === '1' ? 4 : 0) | Number(chroma[2] ?? 0);
  return join([u8(0x81, (Number(profile) << 5) | parseInt(level, 10), flags, 0), sequenceHeader]);
}

// The code points of ITU-T H.273.
const PRIMARIES: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
const TRANSFER: Record<string, number> = { bt709: 1, smpte170m: 6, linear: 8, 'iec61966-2-1': 13, pq: 16, hlg: 18 };
const MATRIX: Record<string, number> = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };

/** Primaries, transfer and matrix, or null if one of them is not known: a guess would shift the colours. */
function colourCodes(colour: VideoColorSpaceInit): [number, number, number] | null {
  const primaries = PRIMARIES[colour.primaries ?? ''];
  const transfer = TRANSFER[colour.transfer ?? ''];
  const matrix = MATRIX[colour.matrix ?? ''];
  return primaries === undefined || transfer === undefined || matrix === undefined ? null : [primaries, transfer, matrix];
}

function vp9Config(track: FilmTrack): Uint8Array {
  const [, profile = 0, level = 10, depth = 8, chroma = 1, primaries = 1, transfer = 1, matrix = 1, full = 0] = track.codec.split('.').map((part, i) => (i ? Number(part) : 0));
  const c = track.colour;
  // 2 is "unspecified".
  const codes = c ? (colourCodes(c) ?? [2, 2, 2]) : [primaries, transfer, matrix];
  const range = c ? Number(c.fullRange ?? false) : full;
  return fullBox('vpcC', 1, 0, u8(profile, level, (depth << 4) | (chroma << 1) | range, ...codes), u16(0));
}

function entryOf(codec: string): Entry {
  const name = codec.split('.')[0];
  if (name === 'avc1' || name === 'avc3' || name === 'hvc1' || name === 'hev1' || name === 'vp09' || name === 'av01') return name;
  throw new Error(`MP4: codec ${codec} is not supported`);
}

export class Mp4Writer {
  private track: FilmTrack | null = null;
  private entry: Entry = 'avc1';
  private finished = false;
  private position: number;
  /** Writes happen one after the other even if the caller does not wait. */
  private written: Promise<void> = Promise.resolve();
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  private readonly sizes: number[] = [];
  private readonly frames: number[] = [];
  private readonly keys: number[] = [];
  private readonly chunkOffsets: number[] = [];
  private readonly chunkSamples: number[] = [];
  private sequenceHeader: Uint8Array = new Uint8Array(0);

  /** @param start position in the file at which the first byte lands; tests use it to reach 64-bit offsets */
  constructor(
    private readonly write: Write,
    start = 0,
  ) {
    this.position = start;
  }

  /** Must be called before the first add. */
  begin(track: FilmTrack): Promise<void> {
    if (this.track) throw new Error('MP4: begin was already called');
    this.entry = entryOf(track.codec);
    if (this.entry !== 'vp09' && this.entry !== 'av01' && !track.description) throw new Error(`MP4: ${track.codec} needs a description`);
    this.track = { ...track, description: track.description?.slice() };
    return this.emit(box('ftyp', latin('isom'), u32(0x200), latin(`isomiso2${this.entry}mp41`)));
  }

  /** Chunks in decoding order. `frame` is the index of the picture in presentation order, so encoders may reorder. */
  add(chunk: { data: Uint8Array; key: boolean; frame: number }): Promise<void> {
    const track = this.open();
    let data: Uint8Array;
    if (this.entry === 'av01') {
      const units = obus(chunk.data);
      if (!this.sizes.length && !track.description) {
        const header = units.find((u) => u.type === OBU_SEQUENCE_HEADER);
        if (!chunk.key || !header) throw new Error('MP4: an AV1 film must start with a key frame that has a sequence header');
        this.sequenceHeader = header.bytes.slice();
      }
      data = join(units.filter((u) => u.type !== OBU_TEMPORAL_DELIMITER).map((u) => u.bytes));
    } else data = chunk.data.slice();

    if (this.pendingBytes + data.length > WORD - 9) void this.flush();
    this.pending.push(data);
    this.pendingBytes += data.length;
    this.sizes.push(data.length);
    this.frames.push(chunk.frame);
    if (chunk.key) this.keys.push(this.sizes.length);
    return this.pendingBytes >= MDAT_BYTES || this.pending.length >= track.fps ? this.flush() : this.written;
  }

  /** Writes the index. The film is complete and playable even if it ends earlier than planned. */
  finish(): Promise<void> {
    const track = this.open();
    void this.flush();
    this.finished = true;
    return this.emit(this.moov(track));
  }

  private open(): FilmTrack {
    if (!this.track) throw new Error('MP4: begin must come first');
    if (this.finished) throw new Error('MP4: the film is already finished');
    return this.track;
  }

  private emit(bytes: Uint8Array): Promise<void> {
    this.position += bytes.length;
    this.written = this.written.then(() => this.write(bytes));
    // A failure reaches the caller through this or any later call.
    this.written.catch(() => {});
    return this.written;
  }

  private flush(): Promise<void> {
    if (!this.pending.length) return this.written;
    this.chunkOffsets.push(this.position + 8);
    this.chunkSamples.push(this.pending.length);
    const mdat = join([u32(this.pendingBytes + 8), latin('mdat'), ...this.pending]);
    this.pending = [];
    this.pendingBytes = 0;
    return this.emit(mdat);
  }

  private moov(track: FilmTrack): Uint8Array {
    const count = this.sizes.length;
    // 90000 divides evenly by 24, 25, 30, 50 and 60.
    const exact = Number.isInteger(90000 / track.fps);
    const scale = exact ? 90000 : Math.round(track.fps * 1000);
    const step = exact ? 90000 / track.fps : 1000;
    const duration = count * step;
    const version = duration >= WORD ? 1 : 0;
    const time = (value: number): Uint8Array => numbers(version ? 8 : 4, [value]);
    const created = join([time(0), time(0)]);
    const identity = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

    // Rank rather than index: a film that was cut off may lack some of the pictures in between.
    const order = this.frames.map((_, i) => i).sort((a, b) => this.frames[a]! - this.frames[b]!);
    const rank = new Array<number>(count);
    order.forEach((sample, shown) => (rank[sample] = shown));
    const delay = rank.reduce((most, shown, decoded) => Math.max(most, decoded - shown), 0);
    const reordered = rank.some((shown, decoded) => shown !== decoded);

    const runs = (values: readonly number[]): [first: number, length: number, value: number][] => {
      const list: [number, number, number][] = [];
      values.forEach((value, i) => {
        const last = list[list.length - 1];
        if (last && last[2] === value) last[1]++;
        else list.push([i, 1, value]);
      });
      return list;
    };

    const tables: Uint8Array[] = [fullBox('stsd', 0, 0, u32(1), this.sampleEntry(track)), fullBox('stts', 0, 0, count ? u32(1, count, step) : u32(0))];
    if (reordered) {
      const offsets = runs(rank.map((shown, decoded) => (shown - decoded + delay) * step));
      tables.push(fullBox('ctts', 0, 0, u32(offsets.length), u32(...offsets.flatMap(([, length, value]) => [length, value]))));
    }
    if (this.keys.length < count) tables.push(fullBox('stss', 0, 0, u32(this.keys.length), join(this.keys.map((k) => u32(k)))));
    const perChunk = runs(this.chunkSamples);
    const wide = (this.chunkOffsets[this.chunkOffsets.length - 1] ?? 0) >= WORD;
    tables.push(
      fullBox('stsc', 0, 0, u32(perChunk.length), join(perChunk.map(([first, , samples]) => u32(first + 1, samples, 1)))),
      fullBox('stsz', 0, 0, u32(0, count), join(this.sizes.map((s) => u32(s)))),
      fullBox(wide ? 'co64' : 'stco', 0, 0, u32(this.chunkOffsets.length), join(this.chunkOffsets.map((o) => numbers(wide ? 8 : 4, [o])))),
    );

    const media = box(
      'mdia',
      fullBox('mdhd', version, 0, created, u32(scale), time(duration), u16(0x55c4, 0)),
      fullBox('hdlr', 0, 0, u32(0), latin('vide'), u32(0, 0, 0), latin('VideoHandler\0')),
      box('minf', fullBox('vmhd', 0, 1, u16(0, 0, 0, 0)), box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1))), box('stbl', ...tables)),
    );
    const header = fullBox('tkhd', version, 3, created, u32(1, 0), time(duration), u32(0, 0), u16(0, 0, 0, 0), identity, u32(track.w * 0x10000, track.h * 0x10000));
    // The edit list skips the delay that reordering needs, so that the first picture appears at time 0.
    const edits = delay ? [box('edts', fullBox('elst', version, 0, u32(1), time(duration), time(delay * step), u16(1, 0)))] : [];

    const parts = [
      fullBox('mvhd', version, 0, created, u32(scale), time(duration), u32(0x10000), u16(0x100, 0), u32(0, 0), identity, u32(0, 0, 0, 0, 0, 0), u32(2)),
      box('trak', header, ...edits, media),
    ];
    const tags: Uint8Array[] = [];
    for (const [name, value] of [['©nam', track.title], ['©cmt', track.note]] as const) {
      if (value !== undefined) tags.push(box(name, box('data', u32(1, 0), utf8.encode(value))));
    }
    if (tags.length) parts.push(box('udta', fullBox('meta', 0, 0, fullBox('hdlr', 0, 0, u32(0), latin('mdirappl'), u32(0, 0), u8(0)), box('ilst', ...tags))));
    return box('moov', ...parts);
  }

  private sampleEntry(track: FilmTrack): Uint8Array {
    const { description, colour } = track;
    let config: Uint8Array;
    if (this.entry === 'vp09') config = vp9Config(track);
    else if (this.entry === 'av01') config = box('av1C', description ?? av1Config(track.codec, this.sequenceHeader));
    else config = box(this.entry.startsWith('avc') ? 'avcC' : 'hvcC', description!);
    const extra = [config, box('pasp', u32(1, 1))];
    const codes = colour && colourCodes(colour);
    if (codes) extra.push(box('colr', latin('nclx'), u16(...codes), u8(colour.fullRange ? 128 : 0)));
    return box(
      this.entry,
      u16(0, 0, 0, 1),
      u32(0, 0, 0, 0),
      u16(track.w, track.h),
      u32(0x480000, 0x480000, 0),
      u16(1),
      new Uint8Array(32),
      u16(24, 0xffff),
      ...extra,
    );
  }
}

/** The payload of the first box of the given name among those that fill `data`. */
function child(data: Uint8Array, type: string): Uint8Array | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let at = 0; at + 8 <= data.length; ) {
    const size = view.getUint32(at);
    if (size < 8 || at + size > data.length) break;
    if (String.fromCharCode(...data.subarray(at + 4, at + 8)) === type) return data.subarray(at + 8, at + size);
    at += size;
  }
  return null;
}

export async function readFilmNote(file: Blob): Promise<string | null> {
  for (let at = 0; at + 8 <= file.size; ) {
    const head = new DataView(await file.slice(at, at + 16).arrayBuffer());
    let size = head.getUint32(0);
    let skip = 8;
    if (size === 1 && head.byteLength === 16) {
      size = head.getUint32(8) * WORD + head.getUint32(12);
      skip = 16;
    } else if (size === 0) size = file.size - at;
    if (size < skip) break;
    if (head.getUint32(4) === 0x6d6f6f76 /* moov */) {
      let data: Uint8Array | null = new Uint8Array(await file.slice(at + skip, at + size).arrayBuffer());
      for (const type of ['udta', 'meta', 'ilst', '©cmt', 'data']) {
        data = data && child(data, type);
        // `meta` starts with its version and flags before the boxes inside.
        if (type === 'meta') data = data && data.subarray(4);
      }
      return data ? new TextDecoder().decode(data.subarray(8)) : null;
    }
    at += size;
  }
  return null;
}
