/** Finding a video format that this system can encode, and that others can play. */

/** Smallest level whose limits hold, or the last one. */
const level = <T extends readonly [string, number, number]>(table: readonly T[], size: number, rate: number): string =>
  (table.find(([, s, r]) => size <= s && rate <= r) ?? table[table.length - 1]!)[0];

// Name, largest picture, and most per second; in macroblocks for H.264, in pixels for the others.
const AVC = [['1f', 3600, 108000], ['28', 8192, 245760], ['2a', 8704, 522240], ['32', 22080, 589824], ['33', 36864, 983040], ['34', 36864, 2073600], ['3c', 139264, 4177920], ['3e', 139264, 16711680]] as const;
const VP9 = [['31', 983040, 36864000], ['40', 2228224, 83558400], ['41', 2228224, 160432128], ['50', 8912896, 311951360], ['51', 8912896, 588251136], ['52', 8912896, 1176502272]] as const;
const AV1 = [['05', 1065024, 39938400], ['08', 2359296, 70778880], ['09', 2359296, 141557760], ['12', 8912896, 267386880], ['13', 8912896, 534773760], ['14', 8912896, 1069547520]] as const;

/**
 * Bits per second. Filaments are all edges, which takes far more than ordinary film,
 * and the faster the fall, the less of a picture can be derived from the one before.
 */
export function bitrateFor(w: number, h: number, fps: number, speed: number): number {
  const pixels = w * h;
  const perPixel = (fps > 40 ? 0.24 : 0.3) * (pixels / (1920 * 1080)) ** -0.15;
  return Math.round(pixels * fps * perPixel * Math.min(1.6, Math.max(0.8, Math.sqrt(speed))));
}

/** Every format in the order of preference: what most players understand comes first. */
export function candidates(w: number, h: number, fps: number, speed = 1): VideoEncoderConfig[] {
  const blocks = Math.ceil(w / 16) * Math.ceil(h / 16);
  const pixels = w * h;
  const bitrate = bitrateFor(w, h, fps, speed);
  const common = { width: w, height: h, framerate: fps, bitrateMode: 'variable', latencyMode: 'quality' } as const;
  return [
    { ...common, codec: `avc1.6400${level(AVC, blocks, blocks * fps)}`, bitrate, avc: { format: 'avc' } },
    { ...common, codec: `vp09.00.${level(VP9, pixels, pixels * fps)}.08`, bitrate: Math.round(bitrate * 0.75) },
    { ...common, codec: `av01.0.${level(AV1, pixels, pixels * fps)}M.08`, bitrate: Math.round(bitrate * 0.65) },
  ];
}

/** The first format that this system can encode, or null. */
export async function chooseCodec(w: number, h: number, fps: number, speed = 1): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const config of candidates(w, h, fps, speed)) {
    try {
      if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
    } catch {
      // A malformed or unknown codec string counts as not supported.
    }
  }
  return null;
}
