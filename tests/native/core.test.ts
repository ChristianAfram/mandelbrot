/**
 * The native core of the desktop application against the TypeScript the browser runs:
 * both have to agree to the last bit. Build the core first: npm run native
 */

import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { help, type ArriveArgs, type OrbitArgs, type OrbitData } from '../../src/math/assist';
import { cparse, cpoint, crescale, type CPoint } from '../../src/math/bigfixed';
import { escapeExact } from '../../src/math/escape';
import { arrive, solveNucleus } from '../../src/math/nucleus';
import { ReferenceOrbit } from '../../src/math/orbit';
import { complete, finish } from '../../src/math/task';
import { hex, readArrival, readChunk, readWhole } from '../../src/platform/wire';
import { rng } from '../support/random';
import atlas from '../../src/app/atlas/places.json';
import { restore, type StoredSpot } from '../../src/explore/places';

const PROGRAM = fileURLToPath(new URL(`../../desktop/target/release/deepcore${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url));

/** Talks to the core line by line. */
class Core {
  private readonly process: ChildProcessByStdio<Writable, Readable, null>;
  private pending = Buffer.alloc(0);
  private readonly waiting: ((parts: ArrayBuffer[]) => void)[] = [];

  constructor() {
    this.process = spawn(PROGRAM, { stdio: ['pipe', 'pipe', 'inherit'] });
    this.process.stdout.on('data', (d: Buffer) => {
      this.pending = Buffer.concat([this.pending, d]);
      this.read();
    });
  }

  private read(): void {
    for (;;) {
      if (this.pending.length < 4) return;
      const count = this.pending.readUInt32LE(0);
      const parts: ArrayBuffer[] = [];
      let at = 4;
      for (let k = 0; k < count; k++) {
        if (this.pending.length < at + 4) return;
        const size = this.pending.readUInt32LE(at);
        if (this.pending.length < at + 4 + size) return;
        parts.push(new Uint8Array(this.pending.subarray(at + 4, at + 4 + size)).buffer as ArrayBuffer);
        at += 4 + size;
      }
      this.pending = this.pending.subarray(at);
      this.waiting.shift()!(parts);
    }
  }

  ask(...words: (string | number)[]): Promise<ArrayBuffer[]> {
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      this.process.stdin.write(`${words.join(' ')}\n`);
    });
  }

  async text(...words: (string | number)[]): Promise<string> {
    return new TextDecoder().decode((await this.ask(...words))[0]);
  }

  async whole(c: CPoint, period: number, length: number): Promise<OrbitData> {
    return readWhole((await this.ask('whole', hex(c.re), hex(c.im), c.prec, period, period > 0 ? period + 1 : length))[0]!);
  }

  async arrive({ center: c, period, bits, long }: ArriveArgs) {
    const text = await this.text('arrive', hex(c.re), hex(c.im), period, c.prec, bits, Number(long));
    return text === 'gone' ? null : readArrival(text);
  }

  close(): void {
    this.process.stdin.end();
  }
}

const deep = (atlas as StoredSpot[]).map(restore).filter((s) => s.guide);
/** An ordinary point next to a nucleus: same surroundings, but its orbit does not close. */
const beside = (c: CPoint, away: number): CPoint => ({ ...c, re: c.re + (1n << BigInt(c.prec - away)), im: c.im - (3n << BigInt(c.prec - away)) });

describe.skipIf(!existsSync(PROGRAM))('native core', () => {
  let core: Core;
  beforeAll(() => { core = new Core(); });
  afterAll(() => {
    core.close();
    help.assistant = null;
  });

  it('has the same logarithm', async () => {
    const random = rng(5);
    const bits = new BigUint64Array(1);
    const value = new Float64Array(bits.buffer);
    for (let round = 0; round < 20; round++) {
      const words: string[] = [];
      const want: number[] = [];
      for (let k = 0; k < 2000; k++) {
        value[0] = k % 2 ? random() * 2 : 2 ** ((random() - 0.5) * 2000) * (1 + random());
        words.push(bits[0]!.toString(16));
        want.push(Math.log2(value[0]));
      }
      expect(new Float64Array((await core.ask('log2', ...words))[0]!)).toEqual(Float64Array.from(want));
    }
  });

  it.each([
    ['a nucleus nearby', cparse('-1.7548776662466927600495088963585286918946', '0', 160), 3, 3000],
    ['a point far outside', cparse('0.9', '1.1', 128), 0, 500],
    ['a point inside', cparse('-0.1', '0.65', 128), 0, 20000],
    ['a point that escapes late', cparse('-0.743643887037158704752191506114774', '0.131825904205311970493132056385139', 192), 0, 60000],
    ['zero', { re: 0n, im: 0n, prec: 128 }, 0, 300],
  ] as const)('computes the same orbit of %s', async (_, c, period, length) => {
    const mine = new ReferenceOrbit(c, c.prec, period);
    mine.advance(length);
    expect(same(await core.whole(c, period, length), mine)).toBe('');
  });

  it('computes the same orbits all over the atlas', async () => {
    for (const s of deep.filter((d) => d.guide!.period < 70000)) {
      const { center, period } = s.guide!;
      const mine = new ReferenceOrbit(center, center.prec, period);
      mine.advance(period + 1);
      expect(same(await core.whole(center, period, 0), mine), s.name).toBe('');
      const near = beside(center, Math.round(-s.radiusLog2) + 20);
      const other = new ReferenceOrbit(near, near.prec);
      other.advance(30000);
      expect(same(await core.whole(near, 0, 30000), other), `beside ${s.name}`).toBe('');
    }
  }, 300_000);

  it('streams the same data in pieces of any size', async () => {
    const { center, period } = deep[3]!.guide!;
    const mine = new ReferenceOrbit(center, center.prec, period);
    mine.advance(period + 1);
    for (const step of [1, 7, 64, 1000]) {
      const orbit = new Float32Array((period + 1) * 4);
      const table = new Float32Array(mine.bla.slots * 8);
      let have = 0;
      let slots = 0;
      let end = 'open';
      for (const data of await core.ask('chunks', hex(center.re), hex(center.im), center.prec, period, period + 1, step)) {
        const c = readChunk(1, data);
        expect([c.from, c.slotFrom]).toEqual([have, slots]);
        orbit.set(c.orbit, c.from * 4);
        table.set(c.bla, c.slotFrom * 8);
        c.lateSlots.forEach((s, i) => {
          expect(s).toBeLessThan(c.slotFrom);
          table.set(c.lateBla.subarray(i * 8, i * 8 + 8), s * 8);
        });
        have = c.to;
        slots = c.slotTo;
        end = c.end;
      }
      expect(end).toBe('periodic');
      expect(equal(orbit, mine.packTexels(0, mine.length))).toBe(true);
      expect(equal(table, mine.bla.table.subarray(0, mine.bla.slots * 8))).toBe(true);
    }
  });

  it('takes the same Newton steps', async () => {
    for (const s of deep.filter((d) => d.guide!.period < 7000)) {
      const { center, period } = s.guide!;
      // Inside the minibrot, where the orbit stays bounded.
      const start = beside(center, center.prec - 40);
      for (const [bits, long] of [[44, false], [60, true], [90, true], [center.prec, true]] as const) {
        const args = { center: start, period, bits, long };
        expect(await core.arrive(args), `${s.name}, ${bits} bits`).toEqual(complete(arrive(args)));
      }
    }
  }, 300_000);

  it('gives up on a point that escapes instead of doubling its digits forever', async () => {
    for (const long of [false, true]) {
      const args = { center: cpoint(0.4, 0.4, 256), period: 1_000_000, bits: 90, long };
      expect(complete(arrive(args))).toBeNull();
      expect(await core.arrive(args)).toBeNull();
    }
  });

  it('finds the same nuclei when the solver relies on it', async () => {
    const { center, period } = deep[2]!.guide!;
    const start = beside(center, 180);
    const mine = complete(solveNucleus(start, period, center.prec, -170));
    help.assistant = { arrive: (a) => core.arrive(a), orbit: ({ center: c, period: p, length }: OrbitArgs) => core.whole(c, p, length) };
    const theirs = await finish(solveNucleus(start, period, center.prec, -170));
    help.assistant = null;
    expect(mine).not.toBeNull();
    expect(theirs).toEqual(mine);
  });

  it('gives the same exact answers', async () => {
    const random = rng(9);
    for (let k = 0; k < 300; k++) {
      const s = deep[k % 8]!;
      const prec = [128, 160, 192, 256, 320][k % 5]!;
      const c = k % 3 ? beside(crescale(s.center, prec), 20 + Math.floor(random() * 60)) : cparse((random() * 3 - 2.2).toString(), (random() * 2 - 1).toString(), prec);
      const t = complete(escapeExact(c, prec, 3000));
      const [escaped, n, nu, logDE] = (await core.text('escape', hex(c.re), hex(c.im), prec, 3000)).replace('-inf', '-Infinity').split(' ');
      expect({ escaped: escaped === 'true', n: Number(n), nu: Number(nu), logDE: Number(logDE) }).toEqual(t);
    }
  });
});

function equal(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

/** What differs between two orbits, or nothing. */
function same(theirs: OrbitData, mine: ReferenceOrbit): string {
  const n = mine.length;
  if (theirs.end !== mine.end) return `end ${theirs.end}, not ${mine.end}`;
  if (theirs.x.length !== n) return `length ${theirs.x.length}, not ${n}`;
  for (const k of ['x', 'y', 'e'] as const) {
    const a = theirs[k];
    const b = mine[k];
    for (let i = 0; i < n; i++) if (!Object.is(a[i], b[i])) return `${k}[${i}] = ${a[i]}, not ${b[i]}`;
  }
  const { table, slots } = mine.bla;
  if (theirs.table.length !== slots * 8) return `${theirs.table.length / 8} slots, not ${slots}`;
  for (let i = 0; i < slots * 8; i++) if (!Object.is(theirs.table[i], table[i])) return `slot ${i >> 3}, field ${i & 7}: ${theirs.table[i]}, not ${table[i]}`;
  return '';
}
