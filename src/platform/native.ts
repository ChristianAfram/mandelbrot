/**
 * The desktop application around this page: the native core, files, and the window.
 * Its other end is in desktop/app/src.
 */

import type { ArriveArgs, Arrival, OrbitArgs, OrbitData } from '../math/assist';
import { crescale, type CPoint } from '../math/bigfixed';
import type { NativeCore } from '../worker/client';
import type { OrbitChunk, OrbitRequest, VerifyArgs, VerifyResult } from '../worker/protocol';
import { hex, readArrival, readChunk, readWhole } from './wire';

/** The part of Tauri's interface used here, see `withGlobalTauri` in tauri.conf.json. */
export interface Tauri {
  core: {
    invoke<T>(command: string, args?: Record<string, unknown> | Uint8Array, options?: { headers: Record<string, string> }): Promise<T>;
    Channel: new <T>() => { onmessage: (message: T) => void };
  };
  window: {
    getCurrentWindow(): { setFullscreen(on: boolean): Promise<void>; isFullscreen(): Promise<boolean> };
  };
}

/** Null in a browser. */
export const tauri = (): Tauri | null => (globalThis as { __TAURI__?: Tauri }).__TAURI__ ?? null;

/** Exact results as they arrive; there is no infinity in JSON. */
type Exact = Omit<VerifyResult, 'logDE'> & { logDe: number | null };

export class DesktopCore implements NativeCore {
  constructor(private readonly api: Tauri['core']) {}

  private static coordinates(c: CPoint): { re: string; im: string; prec: number } {
    return { re: hex(c.re), im: hex(c.im), prec: c.prec };
  }

  stream({ id, center, prec, period, target }: OrbitRequest, onChunk: (chunk: OrbitChunk) => void): void {
    const chunks = new this.api.Channel<ArrayBuffer>();
    chunks.onmessage = (data) => onChunk(readChunk(id, data));
    this.run('orbit', { id, ...DesktopCore.coordinates(crescale(center, prec)), period, target, chunks });
  }

  extend(id: number, target: number): void {
    this.run('extend', { id, target });
  }

  cancel(id: number): void {
    this.run('cancel', { id });
  }

  private run(command: string, args: Record<string, unknown>): void {
    this.api.invoke(command, args).catch((e: unknown) => console.error(`${command}: ${String(e)}`));
  }

  async arrive({ center, period, bits, long }: ArriveArgs): Promise<Arrival | null> {
    const text = await this.api.invoke<string | null>('arrive', { ...DesktopCore.coordinates(center), period, bits, long });
    return text === null ? null : readArrival(text);
  }

  async orbit({ center, period, length }: OrbitArgs): Promise<OrbitData> {
    return readWhole(await this.api.invoke<ArrayBuffer>('whole', { ...DesktopCore.coordinates(center), period, length }));
  }

  async verify({ points, prec, maxIter, budgetMs }: VerifyArgs): Promise<VerifyResult[]> {
    const list = await this.api.invoke<Exact[]>('verify', { points: points.map((p) => [hex(p.re), hex(p.im)]), prec, maxIter, budgetMs: Math.ceil(budgetMs) });
    return list.map(({ escaped, n, nu, logDe }) => ({ escaped, n, nu, logDE: logDe ?? -Infinity }));
  }
}
