/** Films: one complete picture after another, encoded while the next ones are being computed. */

import type { Engine } from '../engine';
import type { Sink } from '../platform/files';
import type { Course } from './course';
import { Mp4Writer } from './mp4';
import { breath, LEAD, pause, Stage, viewOf } from './stage';

/** Samples per pixel along each axis: between half of this and all of it. */
const DENSITY = 2.4;
/** Seconds between pictures that a player can jump to. */
const KEY = 2;
/** Pictures that may wait for the encoder. */
const QUEUE = 3;
/** An encoder that gives no sign of life for so long is broken, ms. */
const DEAD = 30_000;

export interface Shoot {
  course: Course;
  config: VideoEncoderConfig;
  fps: number;
  /** Octaves per second. */
  speed: number;
  title: string;
  note: string;
}

export interface Watch {
  /** What to do instead of going on. */
  order(): 'go' | 'keep' | 'drop';
  done(count: number): void;
  closing(): void;
}

const bytesOf = (b: AllowSharedBufferSource): Uint8Array =>
  (ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b));

/** Resolves to false if there is no film worth keeping. The sink is left open. */
export async function shoot(engine: Engine, { course, config, fps, speed, title, note }: Shoot, sink: Sink, watch: Watch): Promise<boolean> {
  const { canvas } = engine;
  const { width: w, height: h } = config;
  const mp4 = new Mp4Writer((bytes) => sink.write(bytes));
  let failure: unknown = null;
  let written: Promise<void> = Promise.resolve();
  let begun = false;
  let alive = performance.now();

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      alive = performance.now();
      try {
        if (!begun) {
          const from = meta?.decoderConfig;
          void mp4.begin({
            codec: from?.codec ?? config.codec, w, h, fps, title, note,
            ...(from?.description && { description: bytesOf(from.description) }),
            ...(from?.colorSpace && { colour: from.colorSpace }),
          });
          begun = true;
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        written = mp4.add({ data, key: chunk.type === 'key', frame: Math.round((chunk.timestamp * fps) / 1e6) });
        written.catch((e: unknown) => { failure ??= e; });
      } catch (e) {
        failure ??= e;
      }
    },
    error: (e) => { failure ??= e; },
  });

  const stage = new Stage(engine);
  try {
    encoder.configure(config);
    // The first picture sets the exposure.
    engine.exposure.reset();
    stage.set(w, h, DENSITY, true);
    canvas.width = w;
    canvas.height = h;
    const total = Math.ceil(course.duration * fps);
    const stopped = (): boolean => watch.order() !== 'go' || failure !== null;
    let frame = 0;
    for (; frame < total; frame++) {
      const time = frame / fps;
      const view = viewOf(course.at(time), w, h);
      const ahead = viewOf(course.at(time + LEAD / speed), w, h);
      if (!(await stage.complete(view, ahead, stopped))) break;
      stage.expose(view, 1 / fps);
      stage.draw(view, { fbo: null, w, h });
      const picture = new VideoFrame(canvas, { timestamp: Math.round((frame * 1e6) / fps), duration: Math.round(1e6 / fps) });
      encoder.encode(picture, { keyFrame: frame % (KEY * fps) === 0 });
      picture.close();
      watch.done(frame + 1);
      await breath();
      alive = performance.now();
      while (encoder.encodeQueueSize > QUEUE && failure === null) {
        if (performance.now() - alive > DEAD) throw new Error('The video encoder does not respond.');
        await pause();
      }
      await written;
    }
    if (failure !== null) throw failure;
    if (watch.order() === 'drop' || frame === 0) return false;
    watch.closing();
    await encoder.flush();
    if (failure !== null) throw failure;
    stage.check();
    await mp4.finish();
    return true;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
    stage.release();
  }
}
