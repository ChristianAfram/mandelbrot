/** Files that are written piece by piece, while their contents are being computed. */

import type { Tauri } from './native';

export interface Sink {
  /** The name of the file. It can turn out to be another one once the file is finished. */
  readonly name: string;
  write(bytes: Uint8Array): Promise<void>;
  /** The file is complete. */
  finish(): Promise<void>;
  discard(): Promise<void>;
  /** Shows the finished file in its folder, where that is possible. */
  readonly reveal: (() => void) | null;
  /** The finished file, if the page may not save it by itself. */
  readonly file?: Blob | undefined;
}

const TYPES: Record<string, string> = { mp4: 'video/mp4', png: 'image/png' };
const typeOf = (name: string): string => TYPES[name.slice(name.lastIndexOf('.') + 1)] ?? 'application/octet-stream';

/** Collected bytes are handed to the browser in portions of this size, which it can move out of memory. */
const PORTION = 16 * 2 ** 20;

/** The page may only put files on the disk if nobody has embedded it. */
const embedded = (): boolean => {
  try {
    return window.top !== window.self;
  } catch {
    return true;
  }
};

/** Collects a file in the browser and downloads it at the end. */
class Download implements Sink {
  readonly reveal = null;
  file: Blob | undefined;
  private readonly blobs: Blob[] = [];
  private parts: Uint8Array<ArrayBuffer>[] = [];
  private size = 0;

  constructor(readonly name: string) {}

  write(bytes: Uint8Array): Promise<void> {
    this.parts.push(bytes.slice());
    this.size += bytes.length;
    if (this.size >= PORTION) this.flush();
    return Promise.resolve();
  }

  private flush(): void {
    this.blobs.push(new Blob(this.parts));
    this.parts = [];
    this.size = 0;
  }

  finish(): Promise<void> {
    this.flush();
    const file = new Blob(this.blobs, { type: typeOf(this.name) });
    if (embedded()) this.file = file;
    else {
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = this.name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 600_000);
    }
    return Promise.resolve();
  }

  discard(): Promise<void> {
    this.blobs.length = 0;
    this.parts = [];
    return Promise.resolve();
  }
}

/** Not in TypeScript's library yet. */
interface Picker {
  showSaveFilePicker?(options: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }): Promise<FileSystemFileHandle & { remove?(): Promise<void> }>;
}

/** Must be called from a click. Null if the user changed their mind. */
export async function createInBrowser(name: string, kind: string): Promise<Sink | null> {
  const { showSaveFilePicker } = window as Picker;
  if (showSaveFilePicker && !embedded()) {
    try {
      const extension = name.slice(name.lastIndexOf('.'));
      const file = await showSaveFilePicker.call(window, { suggestedName: name, types: [{ description: kind, accept: { [typeOf(name)]: [extension] } }] });
      const out = await file.createWritable();
      return {
        name: file.name, reveal: null,
        write: (bytes) => out.write(bytes as Uint8Array<ArrayBuffer>),
        finish: () => out.close(),
        discard: async () => {
          await out.abort();
          await file.remove?.();
        },
      };
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return null;
      // Not allowed here: go on with an ordinary download.
    }
  }
  return new Download(name);
}

/** Whoever embeds the page may offer to save files for it, as claude.ai does. */
interface Host {
  claude?: { use(name: 'downloads'): Promise<{ save(file: { filename: string; data: Blob }): Promise<unknown> } | null> };
}

export type Saved = 'saved' | 'declined' | 'busy' | 'impossible';

/** Null if nobody offers it. Whoever is there gets asked again for each file, so call it from a click. */
export async function saverOfHost(): Promise<((name: string, file: Blob) => Promise<Saved>) | null> {
  const downloads = await (window as Host).claude?.use('downloads').catch(() => null);
  if (!downloads) return null;
  return (filename, data) => downloads.save({ filename, data }).then(
    () => 'saved' as const,
    (e: { code?: string } | null) => (e?.code === 'declined' ? 'declined' : e?.code === 'rate_limited' ? 'busy' : 'impossible'),
  );
}

/** See desktop/app/src/files.rs. */
export async function createOnDesktop({ invoke }: Tauri['core'], name: string, kind: string): Promise<Sink | null> {
  const file = await invoke<{ id: number; name: string } | null>('save_as', { name, kind });
  if (!file) return null;
  const { id } = file;
  let { name: called } = file;
  return {
    get name() { return called; },
    write: (bytes) => invoke('write', bytes, { headers: { file: String(id) } }),
    finish: async () => { called = await invoke<string>('finish', { id }); },
    discard: () => invoke('discard', { id }),
    reveal: () => void invoke('reveal', { id }).catch(() => {}),
  };
}
