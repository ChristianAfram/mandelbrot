/** What surrounds the page: a browser, or the desktop application. */

import type { NativeCore } from '../worker/client';
import { createInBrowser, createOnDesktop, type Sink } from './files';
import { DesktopCore, tauri, type Tauri } from './native';

export interface Platform {
  readonly desktop: boolean;
  /** Native code for the loops with big integers. */
  readonly core: NativeCore | null;
  readonly fullscreen: boolean;
  /** Fullscreen was entered or left, by whatever means. */
  onFullscreen: (() => void) | null;
  setFullscreen(on: boolean): Promise<void>;
  /** Ask where to save a file. Must be called from a click; null if the user changed their mind. */
  create(name: string, kind: string): Promise<Sink | null>;
  /** Pictures have been on the screen for a while. */
  alive(): void;
}

class Browser implements Platform {
  readonly desktop = false;
  readonly core = null;
  onFullscreen: (() => void) | null = null;

  constructor() {
    document.addEventListener('fullscreenchange', () => this.onFullscreen?.());
  }

  get fullscreen(): boolean {
    return document.fullscreenElement !== null;
  }

  async setFullscreen(on: boolean): Promise<void> {
    if (on === this.fullscreen) return;
    if (!on) await document.exitFullscreen();
    else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
    else throw new Error('not supported');
  }

  create(name: string, kind: string): Promise<Sink | null> {
    return createInBrowser(name, kind);
  }

  alive(): void {}
}

class Desktop implements Platform {
  readonly desktop = true;
  readonly core: NativeCore;
  fullscreen = false;
  onFullscreen: (() => void) | null = null;
  private readonly window: ReturnType<Tauri['window']['getCurrentWindow']>;

  constructor(private readonly api: Tauri) {
    this.core = new DesktopCore(api.core);
    this.window = api.window.getCurrentWindow();
    // The window manager has ways of its own to enter and leave fullscreen.
    const look = (): void => void this.window.isFullscreen().then((on) => {
      if (on === this.fullscreen) return;
      this.fullscreen = on;
      this.onFullscreen?.();
    }, () => {});
    window.addEventListener('resize', look);
    look();
  }

  async setFullscreen(on: boolean): Promise<void> {
    await this.window.setFullscreen(on);
    this.fullscreen = on;
  }

  create(name: string, kind: string): Promise<Sink | null> {
    return createOnDesktop(this.api.core, name, kind);
  }

  alive(): void {
    this.api.core.invoke('alive').catch(() => {});
  }
}

const shell = tauri();
export const platform: Platform = shell ? new Desktop(shell) : new Browser();
