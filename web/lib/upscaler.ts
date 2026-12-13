// In-browser super-resolution with onnxruntime-web (WebGPU, falling back to WASM).
// Everything runs on the visitor's own device; our server only serves the model file.

import type * as Ort from "onnxruntime-web";

export type Style = "photo" | "anime";
export type Noise = -1 | 0 | 1 | 2 | 3;
export type Scale = 1 | 2 | 4;
export type Backend = "webgpu" | "wasm";

const MODEL_SCALE = 4;
// Tiles are as large as the frame allows (up to MAX_TILE) and keep one fixed shape per run,
// so WebGPU compiles its shaders once and little work is wasted on padding.
const MAX_TILE = 512;
const PAD = 12;

// The runtime is served from public/ort/<version>/ (scripts/copy-ort.mjs), not bundled.
const ORT_DIR = `/ort/${process.env.NEXT_PUBLIC_ORT_VERSION}/`;
let ortPromise: Promise<typeof Ort> | null = null;

function loadOrt(): Promise<typeof Ort> {
  ortPromise ??= (import(/* webpackIgnore: true */ /* turbopackIgnore: true */ `${ORT_DIR}ort.webgpu.min.mjs`) as Promise<typeof Ort>)
    .then((ort) => {
      ort.env.wasm.wasmPaths = ORT_DIR;
      ort.env.wasm.numThreads = 1; // threads need cross-origin isolation; WebGPU does the heavy lifting anyway
      return ort;
    })
    .catch((e) => {
      ortPromise = null; // let the next attempt retry a failed download
      throw e;
    });
  return ortPromise;
}

export function modelUrl(style: Style, noise: Noise, fp16: boolean): string {
  // The anime model has no noise variants; it already denoises strongly.
  const name = style === "anime" ? "anime" : `photo_n${noise}`;
  return `/models/${name}${fp16 ? ".fp16" : ""}.onnx`;
}

type GPUInfo = { webgpu: boolean; fp16: boolean };

export async function detectGPU(): Promise<GPUInfo> {
  type Adapter = { features: { has(f: string): boolean } };
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<Adapter | null> } }).gpu;
  try {
    const adapter = gpu ? await gpu.requestAdapter() : null;
    return { webgpu: adapter !== null, fp16: !!adapter?.features.has("shader-f16") };
  } catch {
    return { webgpu: false, fp16: false };
  }
}

export class Upscaler {
  private constructor(
    private ort: typeof Ort,
    private session: Ort.InferenceSession,
    readonly backend: Backend,
  ) {}

  static async load(style: Style, noise: Noise): Promise<Upscaler> {
    const [ort, gpu] = await Promise.all([loadOrt(), detectGPU()]);
    // Fastest first: fp16 halves the download and speeds up WebGPU where shader-f16 exists. Some devices
    // report an adapter but cannot build the session (driver or kernel gaps), so fall back to fp32 and
    // then to the CPU instead of failing.
    const attempts: [Backend, boolean][] = gpu.webgpu
      ? gpu.fp16
        ? [["webgpu", true], ["webgpu", false], ["wasm", false]]
        : [["webgpu", false], ["wasm", false]]
      : [["wasm", false]];
    let lastError: unknown;
    for (const [backend, fp16] of attempts) {
      try {
        const session = await ort.InferenceSession.create(modelUrl(style, noise, fp16), {
          executionProviders: [backend],
          graphOptimizationLevel: "all",
        });
        return new Upscaler(ort, session, backend);
      } catch (e) {
        lastError = e;
      }
    }
    throw lastError;
  }

  async dispose() {
    await this.session.release();
  }

  /**
   * Upscale `src` (RGBA pixels) by `scale` and draw the result into `dst` (sized w*scale x h*scale).
   * The model always runs at 4x; 1x/2x are downsampled per tile with high-quality smoothing.
   */
  async run(
    src: ImageData,
    scale: Scale,
    dst: OffscreenCanvas | HTMLCanvasElement,
    onTile?: (done: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const { width: w, height: h, data } = src;
    const ctx = dst.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const TW = Math.min(w, MAX_TILE);
    const TH = Math.min(h, MAX_TILE);
    const INW = TW + 2 * PAD;
    const INH = TH + 2 * PAD;
    const tileOut = new OffscreenCanvas(TW * MODEL_SCALE, TH * MODEL_SCALE);
    const tileCtx = tileOut.getContext("2d")!;
    const input = new Float32Array(3 * INW * INH);
    const plane = INW * INH;

    const cols = Math.ceil(w / TW);
    const rows = Math.ceil(h / TH);
    let done = 0;

    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        signal?.throwIfAborted(); // cancellation is checked between tiles
        const x0 = tx * TW;
        const y0 = ty * TH;
        const tw = Math.min(TW, w - x0);
        const th = Math.min(TH, h - y0);

        // Fill the fixed-size padded tile, clamping coordinates at the image border (edge replicate).
        for (let iy = 0; iy < INH; iy++) {
          const sy = Math.min(h - 1, Math.max(0, y0 - PAD + iy));
          for (let ix = 0; ix < INW; ix++) {
            const sx = Math.min(w - 1, Math.max(0, x0 - PAD + ix));
            const si = (sy * w + sx) * 4;
            const di = iy * INW + ix;
            input[di] = data[si] / 255;
            input[plane + di] = data[si + 1] / 255;
            input[2 * plane + di] = data[si + 2] / 255;
          }
        }

        const feeds = { input: new this.ort.Tensor("float32", input, [1, 3, INH, INW]) };
        const result = await this.session.run(feeds);
        const out = result.output.data as Float32Array;
        result.output.dispose();

        // Crop the padding away and write the valid region into an RGBA tile.
        const OW = INW * MODEL_SCALE;
        const oplane = OW * INH * MODEL_SCALE;
        const vw = tw * MODEL_SCALE;
        const vh = th * MODEL_SCALE;
        const img = new ImageData(vw, vh);
        const off = PAD * MODEL_SCALE;
        for (let y = 0; y < vh; y++) {
          for (let x = 0; x < vw; x++) {
            const oi = (y + off) * OW + (x + off);
            const di = (y * vw + x) * 4;
            img.data[di] = clamp255(out[oi]);
            img.data[di + 1] = clamp255(out[oplane + oi]);
            img.data[di + 2] = clamp255(out[2 * oplane + oi]);
            img.data[di + 3] = 255;
          }
        }

        if (scale === MODEL_SCALE) {
          ctx.putImageData(img, x0 * scale, y0 * scale);
        } else {
          tileCtx.putImageData(img, 0, 0);
          ctx.drawImage(tileOut, 0, 0, vw, vh, x0 * scale, y0 * scale, tw * scale, th * scale);
        }
        onTile?.(++done, rows * cols);
      }
    }
  }
}

function clamp255(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
}
