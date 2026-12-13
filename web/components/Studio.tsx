"use client";

// Upload → settings dialog → progress card → result, laid out like PixelUp's Upscaler
// (image_upscale/components/Upscaler.tsx, JobCard.tsx, StartDialog.tsx).

import { useEffect, useRef, useState } from "react";

import type { Backend, Noise, Scale, Style, Upscaler as UpscalerT } from "@/lib/upscaler";
import type { VideoInfo } from "@/lib/video";

// Canvas size limits differ by browser; 8192px per side is safe everywhere.
const MAX_IMAGE_OUTPUT_SIDE = 8192;
const MAX_VIDEO_OUTPUT_SIDE = 3840;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv)$/i;
const IMAGE_EXT = /\.(jpe?g|png|webp|bmp)$/i;
// Measured on a 2018 laptop GPU (Radeon Pro, WebGPU): ~1.1s per 480×270 frame with the photo model.
const MS_PER_PIXEL: Record<Backend, number> = { webgpu: 0.0087, wasm: 0.09 };

type Kind = "image" | "video";
type Status = "ready" | "loading" | "running" | "done" | "error";

interface Media {
  file: File;
  kind: Kind;
  url: string;
  width: number;
  height: number;
  video?: VideoInfo;
}

interface Options {
  style: Style;
  noise: Noise;
  scale: Scale;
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
  const [opts, setOpts] = useState<Options>({ style: "photo", noise: 0, scale: 2 });
  const [status, setStatus] = useState<Status>("ready");
  const [detail, setDetail] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<{ url: string; name: string; width: number; height: number } | null>(null);
  const [backend, setBackend] = useState<Backend | null>(null);
  const [dialog, setDialog] = useState(false);
  const [compare, setCompare] = useState(false);
  const [dragging, setDragging] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  // Latest pick(), for the page-wide drop listener registered once below.
  const pickRef = useRef<(f: File) => Promise<void>>(async () => {});
  // Counts picks so a slow probe of an older file cannot replace a newer one.
  const pickSeq = useRef(0);

  const busy = status === "loading" || status === "running";

  useEffect(() => {
    import("@/lib/upscaler").then(({ detectGPU }) => detectGPU()).then((g) => setBackend(g.webgpu ? "webgpu" : "wasm"));
    return () => abortRef.current?.abort();
  }, []);

  // Object URLs live exactly as long as the media/result that owns them, including on unmount.
  useEffect(() => {
    if (!media) return;
    const url = media.url;
    return () => URL.revokeObjectURL(url);
  }, [media]);
  useEffect(() => {
    if (!result) return;
    const url = result.url;
    return () => URL.revokeObjectURL(url);
  }, [result]);

  // Drop anywhere on the page, like PixelUp.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      depth = 0;
      setDragging(false);
      if (e.defaultPrevented || !hasFiles(e)) return;
      e.preventDefault();
      const f = e.dataTransfer?.files[0];
      if (f) void pickRef.current(f);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  async function pick(file: File) {
    if (busy) return;
    clear();
    const seq = ++pickSeq.current;
    const url = URL.createObjectURL(file);
    try {
      let next: Media;
      if (file.type.startsWith("video/") || VIDEO_EXT.test(file.name)) {
        const { probeVideo } = await import("@/lib/video");
        const info = await probeVideo(file);
        next = { file, kind: "video", url, width: info.width, height: info.height, video: info };
      } else if (file.type.startsWith("image/") || IMAGE_EXT.test(file.name)) {
        const bmp = await createImageBitmap(file);
        next = { file, kind: "image", url, width: bmp.width, height: bmp.height };
        bmp.close();
      } else {
        throw new Error("지원하지 않는 파일 형식입니다");
      }
      if (seq !== pickSeq.current) {
        URL.revokeObjectURL(url); // a newer file was picked while this one was being read
        return;
      }
      setMedia(next);
    } catch (e) {
      URL.revokeObjectURL(url);
      if (seq === pickSeq.current) setError(e instanceof Error ? e.message : String(e));
    }
  }
  useEffect(() => {
    pickRef.current = pick;
  });

  function resetRun() {
    setResult(null); // its object URL is revoked by the effect above
    setStatus("ready");
    setDetail("");
    setError("");
    setProgress(null);
  }

  function clear() {
    resetRun();
    setMedia(null);
  }

  async function start(o: Options) {
    if (!media) return;
    resetRun();
    setOpts(o);
    const scale = Math.min(o.scale, maxScaleFor(media)) as Scale;
    const controller = new AbortController();
    abortRef.current = controller;
    let upscaler: UpscalerT | null = null;
    try {
      setStatus("loading");
      setDetail("AI 모델 준비 중");
      const { Upscaler } = await import("@/lib/upscaler");
      upscaler = await Upscaler.load(o.style, o.noise);
      controller.signal.throwIfAborted(); // cancelled while the model was loading
      setBackend(upscaler.backend);
      setStatus("running");
      setProgress(0);
      const started = performance.now();
      const base = media.file.name.replace(/\.[^.]+$/, "");
      const outW = media.width * scale;
      const outH = media.height * scale;

      if (media.kind === "image") {
        const bmp = await createImageBitmap(media.file);
        const src = new OffscreenCanvas(bmp.width, bmp.height);
        const sctx = src.getContext("2d")!;
        sctx.drawImage(bmp, 0, 0);
        bmp.close();
        const out = new OffscreenCanvas(outW, outH);
        await upscaler.run(sctx.getImageData(0, 0, media.width, media.height), scale, out, (done, total) => {
          setProgress(done / total);
          setDetail(`${done}/${total} 구간 · ${eta(started, done / total)}`);
        }, controller.signal);
        const blob = await out.convertToBlob({ type: "image/png" });
        setResult({ url: URL.createObjectURL(blob), name: `${base}_x${scale}.png`, width: outW, height: outH });
      } else {
        const { upscaleVideo } = await import("@/lib/video");
        const blob = await upscaleVideo(
          media.file,
          upscaler,
          scale,
          media.video!,
          ({ frame, totalFrames, fps }) => {
            const ratio = Math.min(1, frame / totalFrames);
            setProgress(ratio);
            setDetail(`${frame}/${totalFrames} 프레임 · 초당 ${fps.toFixed(1)}프레임 · ${eta(started, ratio)}`);
          },
          controller.signal,
        );
        if (controller.signal.aborted) throw new DOMException("취소했습니다", "AbortError");
        setResult({ url: URL.createObjectURL(blob), name: `${base}_x${scale}.mp4`, width: outW - (outW % 2), height: outH - (outH % 2) });
      }
      setProgress(1);
      setStatus("done");
      setDetail(`${((performance.now() - started) / 1000).toFixed(1)}초 걸렸습니다`);
    } catch (e) {
      setStatus("error");
      setError(controller.signal.aborted ? "취소했습니다" : e instanceof Error ? e.message : String(e));
    } finally {
      await upscaler?.dispose();
      abortRef.current = null;
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {!media ? (
        <>
          <Dropzone onFile={pick} />
          <GpuNote backend={backend} />
        </>
      ) : (
        <>
          <Dropzone onFile={pick} compact disabled={busy} />
          <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-3">
            <JobCard
              media={media}
              status={status}
              progress={progress}
              detail={detail}
              error={error}
              result={result}
              opts={opts}
              onStart={() => setDialog(true)}
              onCancel={() => abortRef.current?.abort()}
              onCompare={() => setCompare(true)}
              onRemove={clear}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
            <p>처음 처리할 때는 AI 모델을 한 번 내려받습니다.</p>
            <button
              type="button"
              onClick={clear}
              disabled={busy}
              className="rounded-lg px-3 py-1.5 font-medium hover:bg-surface-muted hover:text-ink disabled:opacity-40"
            >
              모두 지우기
            </button>
          </div>
        </>
      )}
      {!media && error && <p className="text-sm text-red-600">{error}</p>}

      {dialog && media && (
        <StartDialog
          media={media}
          initial={opts}
          backend={backend ?? "webgpu"}
          onConfirm={(o) => void start(o)}
          onClose={() => setDialog(false)}
        />
      )}
      {compare && media && result && <CompareDialog media={media} result={result} onClose={() => setCompare(false)} />}

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 grid place-items-center border-4 border-dashed border-accent bg-[#f2547f]/10">
          <p className="rounded-2xl bg-surface px-6 py-4 font-semibold shadow-xl">여기에 놓으면 파일을 추가합니다</p>
        </div>
      )}
    </div>
  );
}

function maxScaleFor(m: Media): Scale {
  const side = Math.max(m.width, m.height);
  const limit = m.kind === "video" ? MAX_VIDEO_OUTPUT_SIDE : MAX_IMAGE_OUTPUT_SIDE;
  return side * 4 <= limit ? 4 : side * 2 <= limit ? 2 : 1;
}

function eta(started: number, ratio: number): string {
  if (ratio <= 0) return "남은 시간 계산 중";
  return `약 ${formatSeconds(((performance.now() - started) / 1000) * (1 / ratio - 1))} 남음`;
}

function formatSeconds(s: number): string {
  return s < 60 ? `${Math.max(1, Math.ceil(s))}초` : s < 3600 ? `${Math.ceil(s / 60)}분` : `${(s / 3600).toFixed(1)}시간`;
}

function estimate(media: Media, o: Options, backend: Backend): string {
  const frames = media.video?.frames ?? 1;
  const modelCost = o.style === "anime" ? 0.5 : 1; // the anime model has half the layers
  return formatSeconds((media.width * media.height * frames * MS_PER_PIXEL[backend] * modelCost) / 1000);
}

function Dropzone({ onFile, compact = false, disabled = false }: { onFile: (f: File) => void; compact?: boolean; disabled?: boolean }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const pickFile = () => !disabled && inputRef.current?.click();

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="파일 선택"
      aria-disabled={disabled}
      onClick={pickFile}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        pickFile();
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        // Marks the drop as handled so the page-wide listener does not add the file again.
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files[0];
        if (f && !disabled) onFile(f);
      }}
      className={`flex rounded-2xl border-2 border-dashed bg-surface transition-colors ${
        disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"
      } ${over ? "border-accent bg-[#fff1f4]" : "border-line hover:border-[#c9c9cf]"} ${
        compact ? "items-center justify-between gap-3 px-4 py-3 sm:px-5" : "flex-col items-center justify-center gap-3 px-6 py-12 text-center"
      }`}
    >
      {compact && (
        <div className="min-w-0">
          <p className="text-sm font-semibold">다른 파일 넣기</p>
          <p className="text-xs text-muted">아무 곳에나 끌어다 놓기 · 지금 파일은 바뀝니다</p>
        </div>
      )}
      <span
        className={`shrink-0 whitespace-nowrap rounded-xl bg-gradient font-semibold text-white ${compact ? "px-3.5 py-2 text-sm" : "px-6 py-3 text-base"}`}
      >
        ＋ 파일 선택
      </span>
      {!compact && (
        <>
          <p className="text-sm text-muted">또는 이 페이지 아무 곳에나 끌어다 놓으세요</p>
          <p className="text-xs text-muted">동영상 MP4 · MOV · WebM / 이미지 JPG · PNG · WebP · BMP</p>
        </>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/*,video/*"
        hidden
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = "";
        }}
      />
    </div>
  );
}

function GpuNote({ backend }: { backend: Backend | null }) {
  if (backend === "wasm") {
    return (
      <p className="rounded-xl bg-[#fff7ed] px-4 py-3 text-sm text-[#9a3412]">
        이 브라우저는 GPU 가속(WebGPU)을 지원하지 않아 CPU로 처리합니다. 많이 느리니 짧은 영상이나 작은 이미지로 써 보세요.
      </p>
    );
  }
  return (
    <p className="flex items-center gap-1.5 self-end text-xs font-medium text-muted">
      <span className="size-1.5 rounded-full bg-emerald-500" />이 컴퓨터의 GPU로 처리합니다 · 파일은 서버로 전송되지 않습니다
    </p>
  );
}

const BADGES: Record<Status, { label: string; className: string }> = {
  ready: { label: "대기", className: "text-muted" },
  loading: { label: "준비 중", className: "text-[#c2185b]" },
  running: { label: "처리 중", className: "text-[#c2185b]" },
  done: { label: "완료", className: "text-emerald-600" },
  error: { label: "실패", className: "text-red-600" },
};

function describe(o: Options, scale: Scale): string {
  const style = o.style === "anime" ? "애니" : "사진";
  const noise = o.style === "anime" ? "" : ` · 노이즈 ${NOISE_LABELS.find(([v]) => v === o.noise)?.[1]}`;
  return `${style} · ${scale === 1 ? "원본 크기" : `${scale}배`}${noise}`;
}

function JobCard(props: {
  media: Media;
  status: Status;
  progress: number | null;
  detail: string;
  error: string;
  result: { url: string; name: string; width: number; height: number } | null;
  opts: Options;
  onStart: () => void;
  onCancel: () => void;
  onCompare: () => void;
  onRemove: () => void;
}) {
  const { media, status, progress, result } = props;
  const busy = status === "loading" || status === "running";
  const pct = progress != null && busy ? `${Math.round(progress * 100)}%` : null;
  const badge = BADGES[status];
  const btn = "rounded-lg px-3 py-2 text-sm font-semibold";
  const scale = Math.min(props.opts.scale, maxScaleFor(media)) as Scale;

  return (
    <div className={`relative flex flex-col overflow-hidden rounded-2xl border bg-surface ${status === "error" ? "border-red-200" : "border-line"}`}>
      <div className="relative aspect-[4/3] w-full shrink-0 bg-surface-muted">
        {media.kind === "image" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={result?.url ?? media.url}
            alt=""
            className={`absolute inset-0 size-full object-contain ${busy ? "opacity-50" : ""}`}
          />
        ) : (
          <video
            src={`${result?.url ?? media.url}#t=0.001`}
            muted
            playsInline
            preload="metadata"
            className={`absolute inset-0 size-full object-contain ${busy ? "opacity-50" : ""}`}
          />
        )}
        {status === "done" && (
          <button type="button" onClick={props.onCompare} aria-label="원본과 비교" className="absolute inset-0 size-full" />
        )}
        {media.kind === "video" && (
          <span className="absolute left-2 top-2 rounded-full bg-ink/60 px-2 py-0.5 text-[11px] font-semibold text-white">
            동영상 {media.video ? `${media.video.duration.toFixed(1)}초` : ""}
          </span>
        )}
        <span className={`absolute right-2 top-2 rounded-full bg-surface/95 px-2 py-0.5 text-[11px] font-bold shadow-sm ${badge.className}`}>
          {badge.label}
        </span>
        {pct && <span className="absolute inset-0 grid place-items-center text-xl font-bold text-[#c2185b]">{pct}</span>}
        {!busy && (
          <button
            type="button"
            onClick={props.onRemove}
            aria-label="지우기"
            className="absolute bottom-2 right-2 grid size-7 place-items-center rounded-lg bg-ink/55 text-xs text-white hover:bg-ink/75"
          >
            ✕
          </button>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-2 p-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="truncate text-sm font-semibold" title={media.file.name}>
            {media.file.name}
          </p>
          <p className="truncate text-xs text-muted">
            {status === "done" && result ? (
              <>
                {media.width}×{media.height} → <span className="font-semibold text-[#c2185b]">{result.width}×{result.height}px</span>
              </>
            ) : status === "ready" ? (
              <>
                {media.width}×{media.height}px
                {media.video && ` · ${media.video.fps.toFixed(0)}fps`}
              </>
            ) : (
              <>
                {media.width}×{media.height}px · <span className="font-semibold text-[#c2185b]">{describe(props.opts, scale)}</span>
              </>
            )}
          </p>
          {busy && (
            <>
              <p className="truncate text-xs tabular-nums text-muted">{props.detail}</p>
              <div className="h-1.5 overflow-hidden rounded-full bg-surface-muted">
                <div
                  className={`h-full rounded-full bg-gradient transition-[width] duration-300 ${progress == null ? "w-1/3 animate-pulse" : ""}`}
                  style={progress == null ? undefined : { width: `${Math.max(2, progress * 100)}%` }}
                />
              </div>
            </>
          )}
          {status === "done" && <p className="truncate text-xs text-muted">{props.detail}</p>}
          {status === "error" && <p className="text-xs text-red-600">{props.error}</p>}
        </div>

        {status === "ready" && (
          <button type="button" onClick={props.onStart} className={`${btn} w-full bg-gradient text-white hover:opacity-90`}>
            시작
          </button>
        )}
        {busy && (
          <button
            type="button"
            onClick={props.onCancel}
            className={`${btn} w-full border border-line font-medium hover:bg-surface-muted disabled:opacity-40`}
          >
            취소
          </button>
        )}
        {status === "done" && result && (
          <div className="flex flex-col gap-2 sm:flex-row">
            <a href={result.url} download={result.name} className={`${btn} flex-1 bg-gradient text-center text-white hover:opacity-90`}>
              다운로드
            </a>
            <button type="button" onClick={props.onCompare} className={`${btn} flex-1 border border-line font-medium hover:bg-surface-muted`}>
              비교
            </button>
          </div>
        )}
        {status === "error" && (
          <button type="button" onClick={props.onStart} className={`${btn} w-full border border-line font-medium hover:bg-surface-muted`}>
            다시 시도
          </button>
        )}
      </div>
    </div>
  );
}

interface Choice<T> {
  value: T;
  label: string;
  disabled?: boolean;
}

function Segmented<T extends string | number>({
  label,
  value,
  choices,
  onChange,
  note,
}: {
  label: string;
  value: T;
  choices: Choice<T>[];
  onChange: (v: T) => void;
  note?: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium text-muted">{label}</span>
      <div className="inline-flex w-fit rounded-lg bg-surface-muted p-1">
        {choices.map((c) => (
          <button
            key={String(c.value)}
            type="button"
            disabled={c.disabled}
            aria-pressed={value === c.value}
            onClick={() => onChange(c.value)}
            className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              value === c.value ? "bg-surface shadow-sm" : "text-muted enabled:hover:text-ink"
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
      {note && <span className="max-w-64 text-xs text-muted">{note}</span>}
    </div>
  );
}

function StartDialog({
  media,
  initial,
  backend,
  onConfirm,
  onClose,
}: {
  media: Media;
  initial: Options;
  backend: Backend;
  onConfirm: (o: Options) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const maxScale = maxScaleFor(media);
  const [value, setValue] = useState<Options>(() => ({ ...initial, scale: Math.min(initial.scale, maxScale) as Scale }));

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const outW = media.width * value.scale;
  const outH = media.height * value.scale;
  const nothingToDo = value.style === "photo" && value.noise === -1 && value.scale === 1;
  const lockedScales = ([2, 4] as Scale[]).filter((s) => s > maxScale);
  const limit = media.kind === "video" ? MAX_VIDEO_OUTPUT_SIDE : MAX_IMAGE_OUTPUT_SIDE;

  return (
    <dialog
      ref={ref}
      aria-labelledby="start-dialog-title"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current?.close()}
      className="m-auto w-[min(520px,calc(100vw-32px))] overflow-hidden rounded-2xl bg-surface p-0 text-ink shadow-2xl backdrop:bg-ink/45"
    >
      <div className="max-h-[calc(100dvh-32px)] overflow-auto">
        <div className="flex items-start justify-between gap-3 px-5 pb-3 pt-5 sm:px-6">
          <div>
            <h2 id="start-dialog-title" className="text-lg font-bold">
              {media.kind === "video" ? "동영상 확대 설정" : "이미지 확대 설정"}
            </h2>
            <p className="text-sm text-muted">이 파일에만 적용됩니다.</p>
          </div>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="닫기"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-lg text-muted hover:bg-surface-muted"
          >
            ✕
          </button>
        </div>

        <div className="mx-5 mb-4 flex items-center gap-3 rounded-xl bg-bg p-2.5 sm:mx-6">
          {media.kind === "image" ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={media.url} alt="" className="h-10 w-12 shrink-0 rounded-md bg-surface-muted object-cover" />
          ) : (
            <video src={`${media.url}#t=0.1`} muted preload="metadata" className="h-10 w-12 shrink-0 rounded-md bg-surface-muted object-cover" />
          )}
          <div className="min-w-0 text-sm">
            <p className="truncate font-medium">{media.file.name}</p>
            <p className="text-muted">
              {media.width}×{media.height}px
              {media.video && ` · ${media.video.duration.toFixed(1)}초 · ${media.video.fps.toFixed(0)}fps`}
            </p>
          </div>
        </div>

        <div className="border-t border-line px-5 py-4 sm:px-6">
          <div className="flex flex-wrap items-start gap-x-5 gap-y-4">
            <Segmented
              label={media.kind === "video" ? "영상 종류" : "이미지 종류"}
              value={value.style}
              choices={[
                { value: "photo", label: "실사" },
                { value: "anime", label: "애니·일러스트" },
              ]}
              onChange={(style) => setValue({ ...value, style })}
            />
            <Segmented
              label="확대 배율"
              value={value.scale}
              choices={([1, 2, 4] as Scale[]).map((s) => ({ value: s, label: s === 1 ? "원본" : `${s}배`, disabled: s > maxScale }))}
              onChange={(scale) => setValue({ ...value, scale })}
              note={
                lockedScales.length
                  ? `${lockedScales.map((s) => `${s}배`).join("·")}는 결과의 긴 변이 ${limit}px를 넘어서 쓸 수 없습니다.`
                  : undefined
              }
            />
            <Segmented
              label="노이즈 감소"
              value={value.style === "anime" ? -1 : value.noise}
              choices={NOISE_LABELS.map(([v, label]) => ({ value: v, label, disabled: value.style === "anime" }))}
              onChange={(noise) => setValue({ ...value, noise })}
              note={value.style === "anime" ? "애니 모델은 노이즈를 자동으로 정리합니다." : undefined}
            />
          </div>
          <p className="mt-4 text-sm text-muted">
            결과 크기: {outW}×{outH}px · 예상 약 {estimate(media, value, backend)}
            {media.kind === "video" && " (기기 성능에 따라 달라집니다)"}
          </p>
          {nothingToDo && <p className="mt-1 text-sm text-[#b45309]">확대나 노이즈 감소 중 하나는 골라 주세요.</p>}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 pb-5 pt-4 sm:px-6">
          <button type="button" onClick={() => ref.current?.close()} className="rounded-lg px-4 py-2 text-sm font-medium text-muted hover:bg-surface-muted">
            취소
          </button>
          <button
            type="button"
            autoFocus
            disabled={nothingToDo}
            onClick={() => {
              onConfirm(value);
              ref.current?.close();
            }}
            className="rounded-lg bg-gradient px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            확대 시작
          </button>
        </div>
      </div>
    </dialog>
  );
}

function CompareDialog({
  media,
  result,
  onClose,
}: {
  media: Media;
  result: { url: string; name: string; width: number; height: number };
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current?.close()}
      className="m-auto w-[min(960px,calc(100vw-32px))] overflow-hidden rounded-2xl bg-surface p-0 text-ink shadow-2xl backdrop:bg-ink/60"
    >
      <div className="max-h-[calc(100dvh-32px)] overflow-auto">
        <div className="flex items-center justify-between gap-3 px-5 py-3">
          <p className="min-w-0 truncate text-sm font-semibold">
            {media.file.name} · {media.width}×{media.height} → {result.width}×{result.height}px
          </p>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="닫기"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-lg text-muted hover:bg-surface-muted"
          >
            ✕
          </button>
        </div>
        <div className="px-5 pb-5">
          {media.kind === "image" ? (
            <CompareSlider before={media.url} after={result.url} />
          ) : (
            <VideoCompare before={media.url} after={result.url} />
          )}
        </div>
      </div>
    </dialog>
  );
}

/** Result video with the original laid over it and clipped by the slider; both play in sync. */
function VideoCompare({ before, after }: { before: string; after: string }) {
  const [pos, setPos] = useState(50);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const beforeRef = useRef<HTMLVideoElement>(null);
  const afterRef = useRef<HTMLVideoElement>(null);

  const sync = () => {
    const a = beforeRef.current;
    const b = afterRef.current;
    if (a && b && Math.abs(a.currentTime - b.currentTime) > 0.05) a.currentTime = b.currentTime;
  };
  const toggle = () => {
    const b = afterRef.current;
    if (!b) return;
    if (b.paused) void b.play();
    else b.pause();
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="relative w-full select-none overflow-hidden rounded-xl bg-surface-muted">
        <video
          ref={afterRef}
          src={`${after}#t=0.001`}
          playsInline
          preload="auto"
          loop
          className="block h-auto w-full"
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
          onPlay={() => {
            setPlaying(true);
            sync();
            void beforeRef.current?.play();
          }}
          onPause={() => {
            setPlaying(false);
            beforeRef.current?.pause();
            sync();
          }}
          onSeeked={sync}
          onTimeUpdate={(e) => {
            setTime(e.currentTarget.currentTime);
            sync();
          }}
        />
        <video
          ref={beforeRef}
          src={`${before}#t=0.001`}
          muted
          playsInline
          preload="auto"
          loop
          className="absolute inset-0 h-full w-full object-fill"
          style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }}
        />
        <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-surface shadow" style={{ left: `${pos}%` }} />
        <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/60 px-2 py-0.5 text-xs text-white">원본</span>
        <span className="pointer-events-none absolute right-2 top-2 rounded bg-black/60 px-2 py-0.5 text-xs text-white">결과</span>
        <input
          type="range"
          min={0}
          max={100}
          value={pos}
          onChange={(e) => setPos(Number(e.target.value))}
          aria-label="비교 위치"
          className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
        />
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={toggle}
          aria-label={playing ? "일시정지" : "재생"}
          className="grid size-9 shrink-0 place-items-center rounded-lg bg-gradient text-white hover:opacity-90"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
            {playing ? <path d="M3 2h3v10H3zM8 2h3v10H8z" fill="currentColor" /> : <path d="M3.5 1.5v11l9-5.5z" fill="currentColor" />}
          </svg>
        </button>
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.01}
          value={time}
          onChange={(e) => {
            const b = afterRef.current;
            if (b) b.currentTime = Number(e.target.value);
          }}
          aria-label="재생 위치"
          className="h-1.5 min-w-0 flex-1 accent-[#f2547f]"
        />
        <span className="w-20 shrink-0 text-right text-xs tabular-nums text-muted">
          {time.toFixed(1)} / {duration.toFixed(1)}초
        </span>
      </div>
    </div>
  );
}

function CompareSlider({ before, after }: { before: string; after: string }) {
  const [pos, setPos] = useState(50);
  return (
    <div className="relative w-full select-none overflow-hidden rounded-xl bg-surface-muted">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={after} alt="결과" className="block h-auto w-full" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={before}
        alt="원본"
        className="absolute inset-0 h-full w-full object-cover"
        style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }}
      />
      <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-surface shadow" style={{ left: `${pos}%` }} />
      <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/60 px-2 py-0.5 text-xs text-white">원본</span>
      <span className="pointer-events-none absolute right-2 top-2 rounded bg-black/60 px-2 py-0.5 text-xs text-white">결과</span>
      <input
        type="range"
        min={0}
        max={100}
        value={pos}
        onChange={(e) => setPos(Number(e.target.value))}
        aria-label="비교 위치"
        className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
      />
    </div>
  );
}
