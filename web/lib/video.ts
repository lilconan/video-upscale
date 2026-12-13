// In-browser video upscaling: WebCodecs decode -> Upscaler per frame -> WebCodecs encode.
// Audio is passed through untouched by mediabunny's Conversion.

import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  type VideoSample,
} from "mediabunny";

import type { Scale, Upscaler } from "./upscaler";

// H.264 in browsers tops out around 4K; keep outputs within that.
export const MAX_OUTPUT_SIDE = 3840;

export interface VideoInfo {
  width: number;
  height: number;
  duration: number;
  fps: number;
  frames: number;
}

export async function probeVideo(file: File): Promise<VideoInfo> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("영상 트랙을 찾을 수 없습니다");
    const duration = await input.computeDuration();
    const stats = await track.computePacketStats(120);
    const fps = stats.averagePacketRate || 30;
    return {
      width: track.displayWidth,
      height: track.displayHeight,
      duration,
      fps,
      frames: Math.round(duration * fps),
    };
  } finally {
    input.dispose();
  }
}

export function maxScaleFor(info: { width: number; height: number }): Scale {
  const side = Math.max(info.width, info.height);
  return side * 4 <= MAX_OUTPUT_SIDE ? 4 : side * 2 <= MAX_OUTPUT_SIDE ? 2 : 1;
}

export interface VideoProgress {
  frame: number;
  totalFrames: number;
  fps: number; // processing speed, frames per second
}

export async function upscaleVideo(
  file: File,
  upscaler: Upscaler,
  scale: Scale,
  info: VideoInfo,
  onProgress: (p: VideoProgress) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const outW = evenDown(info.width * scale);
  const outH = evenDown(info.height * scale);
  signal?.throwIfAborted();

  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });

  const frameCanvas = new OffscreenCanvas(info.width, info.height);
  const frameCtx = frameCanvas.getContext("2d", { willReadFrequently: true })!;
  const outCanvas = new OffscreenCanvas(outW, outH);

  let frame = 0;
  const started = performance.now();

  const conversion = await Conversion.init({
    input,
    output,
    tracks: "primary",
    video: {
      codec: "avc",
      bitrate: QUALITY_HIGH,
      forceTranscode: true,
      processedWidth: outW,
      processedHeight: outH,
      process: async (sample: VideoSample) => {
        sample.draw(frameCtx, 0, 0, info.width, info.height);
        const pixels = frameCtx.getImageData(0, 0, info.width, info.height);
        await upscaler.run(pixels, scale, outCanvas, undefined, signal);
        frame++;
        const secs = (performance.now() - started) / 1000;
        onProgress({ frame, totalFrames: info.frames, fps: frame / secs });
        return outCanvas;
      },
    },
  });
  if (!conversion.isValid) {
    input.dispose();
    throw new Error("이 브라우저에서는 이 영상 형식을 변환할 수 없습니다");
  }

  const abort = () => void conversion.cancel();
  signal?.addEventListener("abort", abort);
  try {
    // A signal that fired before the listener was attached (e.g. during Conversion.init) never
    // dispatches "abort" again, so check it here instead of converting the whole video.
    signal?.throwIfAborted();
    await conversion.execute();
  } finally {
    signal?.removeEventListener("abort", abort);
    input.dispose();
  }
  return new Blob([output.target.buffer!], { type: "video/mp4" });
}

function evenDown(n: number): number {
  return n - (n % 2);
}
