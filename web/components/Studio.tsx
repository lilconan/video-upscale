"use client";

import { useEffect, useRef, useState } from "react";

import type { Noise, Scale, Style, Upscaler as UpscalerT } from "@/lib/upscaler";
import type { VideoInfo } from "@/lib/video";

// Canvas size limits differ by browser; 8192px per side is safe everywhere.
const MAX_IMAGE_OUTPUT_SIDE = 8192;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv)$/i;
const IMAGE_EXT = /\.(jpe?g|png|webp|bmp)$/i;

type Kind = "image" | "video";
type Status = "idle" | "loading" | "running" | "done" | "error";

interface Media {
  file: File;
  kind: Kind;
  url: string;
  width: number;
  height: number;
  video?: VideoInfo;
}

const NOISE_LABELS: [Noise, string][] = [
  [-1, "없음"],
  [0, "낮음"],
  [1, "중간"],
  [2, "높음"],
  [3, "최고"],
];

export default function Studio() {
  const [media, setMedia] = useState<Media | null>(null);
  const [style, setStyle] = useState<Style>("photo");
  const [noise, setNoise] = useState<Noise>(0);
  const [scale, setScale] = useState<Scale>(2);
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<{ url: string; name: string } | null>(null);
  const [backend, setBackend] = useState<string>("");
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const maxScale = media ? allowedMaxScale(media) : 4;
  const busy = status === "loading" || status === "running";

  async function pick(file: File) {
    if (busy) return;
    reset();
    const url = URL.createObjectURL(file);
    try {
      if (file.type.startsWith("video/") || VIDEO_EXT.test(file.name)) {
        const { probeVideo } = await import("@/lib/video");
        const info = await probeVideo(file);
        setMedia({ file, kind: "video", url, width: info.width, height: info.height, video: info });
      } else if (file.type.startsWith("image/") || IMAGE_EXT.test(file.name)) {
        const bmp = await createImageBitmap(file);
        setMedia({ file, kind: "image", url, width: bmp.width, height: bmp.height });
        bmp.close();
      } else {
        throw new Error("지원하지 않는 파일 형식입니다");
      }
    } catch (e) {
      URL.revokeObjectURL(url);
      fail(e);
    }
  }

  function reset() {
    if (result) URL.revokeObjectURL(result.url);
    setResult(null);
    setStatus("idle");
    setMessage("");
    setProgress(0);
  }

  function fail(e: unknown) {
    setStatus("error");
    setMessage(e instanceof Error ? e.message : String(e));
  }

  async function start() {
    if (!media) return;
    reset();
    const useScale = Math.min(scale, maxScale) as Scale;
    const controller = new AbortController();
    abortRef.current = controller;
    let upscaler: UpscalerT | null = null;
    try {
      setStatus("loading");
      setMessage("AI 모델을 불러오는 중입니다");
      const { Upscaler } = await import("@/lib/upscaler");
      upscaler = await Upscaler.load(style, noise);
      setBackend(upscaler.backend === "webgpu" ? "GPU 가속(WebGPU)" : "CPU(느림)");
      setStatus("running");
      const started = performance.now();

      const base = media.file.name.replace(/\.[^.]+$/, "");
      if (media.kind === "image") {
        const bmp = await createImageBitmap(media.file);
        const src = new OffscreenCanvas(bmp.width, bmp.height);
        const sctx = src.getContext("2d")!;
        sctx.drawImage(bmp, 0, 0);
        bmp.close();
        const pixels = sctx.getImageData(0, 0, media.width, media.height);
        const out = new OffscreenCanvas(media.width * useScale, media.height * useScale);
        await upscaler.run(pixels, useScale, out, (done, total) => {
          setProgress(done / total);
          setMessage(`처리 중 ${done}/${total} 구간 · ${eta(started, done / total)}`);
        });
        const blob = await out.convertToBlob({ type: "image/png" });
        setResult({ url: URL.createObjectURL(blob), name: `${base}_x${useScale}.png` });
      } else {
        const { upscaleVideo } = await import("@/lib/video");
        const blob = await upscaleVideo(
          media.file,
          upscaler,
          useScale,
          media.video!,
          ({ frame, totalFrames, fps }) => {
            const ratio = Math.min(1, frame / totalFrames);
            setProgress(ratio);
            setMessage(`${frame}/${totalFrames} 프레임 · 초당 ${fps.toFixed(1)}프레임 · ${eta(started, ratio)}`);
          },
          controller.signal,
        );
        if (controller.signal.aborted) throw new Error("취소했습니다");
        setResult({ url: URL.createObjectURL(blob), name: `${base}_x${useScale}.mp4` });
      }
      setProgress(1);
      setStatus("done");
      setMessage(`완료 · ${((performance.now() - started) / 1000).toFixed(1)}초 걸렸습니다`);
    } catch (e) {
      fail(e);
    } finally {
      await upscaler?.dispose();
      abortRef.current = null;
    }
  }

  return (
    <section className="mt-8 space-y-6">
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer.files[0];
          if (f) pick(f);
        }}
        onClick={() => inputRef.current?.click()}
        className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-neutral-300 p-10 text-center hover:border-blue-500 dark:border-neutral-700"
      >
        <p className="font-medium">파일을 끌어다 놓거나 클릭해서 선택하세요</p>
        <p className="mt-1 text-sm text-neutral-500">이미지: jpg / png / webp / bmp · 동영상: mp4 / mov / webm</p>
        <input
          ref={inputRef}
          type="file"
          accept="image/*,video/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) pick(f);
            e.target.value = "";
          }}
        />
      </div>

      {media && (
        <div className="space-y-5 rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {media.file.name} · {media.width}×{media.height}
            {media.video && ` · ${media.video.duration.toFixed(1)}초 · ${media.video.fps.toFixed(0)}fps`}
          </p>

          <Field label="파일 형식">
            <Radio checked={style === "photo"} onChange={() => setStyle("photo")} label="사진/실사 영상" />
            <Radio checked={style === "anime"} onChange={() => setStyle("anime")} label="애니메이션/일러스트" />
          </Field>

          <Field label="노이즈 제거">
            {NOISE_LABELS.map(([v, label]) => (
              <Radio
                key={v}
                checked={noise === v}
                onChange={() => setNoise(v)}
                label={label}
                disabled={style === "anime"}
              />
            ))}
            {style === "anime" && <span className="text-xs text-neutral-500">애니메이션 모델은 자동으로 노이즈를 줄입니다</span>}
          </Field>

          <Field label="확대">
            {([1, 2, 4] as Scale[]).map((s) => (
              <Radio
                key={s}
                checked={scale === s}
                onChange={() => setScale(s)}
                disabled={s > maxScale}
                label={s === 1 ? "없음" : `${s}배 (${media.width * s}×${media.height * s})`}
              />
            ))}
          </Field>

          <div className="flex items-center gap-3">
            <button
              onClick={start}
              disabled={busy || (scale === 1 && noise === -1 && style === "photo")}
              className="rounded-lg bg-blue-600 px-5 py-2.5 font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {busy ? "처리 중…" : "시작 (무료)"}
            </button>
            {busy && media.kind === "video" && (
              <button onClick={() => abortRef.current?.abort()} className="text-sm text-neutral-500 underline">
                취소
              </button>
            )}
            {backend && <span className="text-xs text-neutral-500">처리 장치: {backend}</span>}
          </div>

          {status !== "idle" && (
            <div>
              <div className="h-2 overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800">
                <div className="h-full bg-blue-600 transition-[width]" style={{ width: `${progress * 100}%` }} />
              </div>
              <p className={`mt-2 text-sm ${status === "error" ? "text-red-600" : "text-neutral-600 dark:text-neutral-400"}`}>
                {message}
              </p>
            </div>
          )}
        </div>
      )}

      {media && result && (
        <div className="space-y-3">
          {media.kind === "image" ? (
            <Compare before={media.url} after={result.url} />
          ) : (
            <video src={result.url} controls className="w-full rounded-xl" />
          )}
          <a
            href={result.url}
            download={result.name}
            className="inline-block rounded-lg bg-neutral-900 px-5 py-2.5 font-medium text-white dark:bg-white dark:text-neutral-900"
          >
            다운로드
          </a>
        </div>
      )}
    </section>
  );
}

function allowedMaxScale(m: Media): Scale {
  const side = Math.max(m.width, m.height);
  const limit = m.kind === "video" ? 3840 : MAX_IMAGE_OUTPUT_SIDE;
  return side * 4 <= limit ? 4 : side * 2 <= limit ? 2 : 1;
}

function eta(started: number, ratio: number): string {
  if (ratio <= 0) return "남은 시간 계산 중";
  const left = ((performance.now() - started) / 1000) * (1 / ratio - 1);
  return left < 60 ? `약 ${Math.ceil(left)}초 남음` : `약 ${Math.ceil(left / 60)}분 남음`;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <span className="w-24 shrink-0 text-sm font-semibold">{label}</span>
      {children}
    </div>
  );
}

function Radio(props: { checked: boolean; onChange: () => void; label: string; disabled?: boolean }) {
  return (
    <label className={`flex items-center gap-1.5 text-sm ${props.disabled ? "opacity-40" : "cursor-pointer"}`}>
      <input type="radio" checked={props.checked} onChange={props.onChange} disabled={props.disabled} />
      {props.label}
    </label>
  );
}

function Compare({ before, after }: { before: string; after: string }) {
  const [pos, setPos] = useState(50);
  return (
    <div className="relative overflow-hidden rounded-xl select-none">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={after} alt="처리 후" className="block w-full" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={before}
        alt="처리 전"
        className="absolute inset-0 h-full w-full object-cover [image-rendering:pixelated]"
        style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }}
      />
      <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white" style={{ left: `${pos}%` }} />
      <span className="absolute top-2 left-2 rounded bg-black/60 px-2 py-0.5 text-xs text-white">처리 전</span>
      <span className="absolute top-2 right-2 rounded bg-black/60 px-2 py-0.5 text-xs text-white">처리 후</span>
      <input
        type="range"
        min={0}
        max={100}
        value={pos}
        onChange={(e) => setPos(Number(e.target.value))}
        className="absolute inset-x-0 bottom-3 mx-auto w-2/3"
        aria-label="비교 위치"
      />
    </div>
  );
}
