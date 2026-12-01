"""One task end to end on local files: input path + conf -> output files.

Models come from a factory so the whole flow can run in tests with fakes (no GPU).
"""

from __future__ import annotations

import os
import subprocess
import zipfile
from typing import Callable, Iterator, List, Optional, Protocol, Sequence

import numpy as np

from models import Colorizer, Frame, Interpolator, SRChoice, SuperRes, choose_sr
from pipeline import ffmpeg
from pipeline.conf import TaskConf, output_spec
from pipeline.run import process
from pipeline.scene import DEFAULT_THRESHOLD, parse_scdet_log

STILL_EXTS = (".jpg", ".jpeg", ".png", ".bmp", ".webp")

Progress = Callable[[float], None]


class ModelFactory(Protocol):
    def sr(self, choice: Optional[SRChoice], scale: int) -> Optional[SuperRes]: ...
    def interpolator(self, out_w: int, out_h: int) -> Interpolator: ...
    def colorizer(self, cuts: Sequence[int]) -> Colorizer: ...


class GPUModels:
    """Loads each model once per container and reuses it across tasks with the same settings."""

    def __init__(self):
        self._cache: dict = {}

    def _get(self, key, build):
        if key not in self._cache:
            self._cache[key] = build()
        return self._cache[key]

    def sr(self, choice, scale):
        from models import gpu

        if choice is None:
            return None
        return self._get(("sr", choice, scale), lambda: gpu.build_sr(choice, scale))

    def interpolator(self, out_w, out_h):
        from models import gpu

        return gpu.RIFE(out_w, out_h)  # cheap wrapper; ccvfi caches weights on disk

    def colorizer(self, cuts):
        from models import gpu

        return gpu.DDColorizer(cuts)  # stateful (temporal smoothing), so one per task


class TaskError(RuntimeError):
    pass


def detect_cuts(src: str, fps: float, threshold: float = DEFAULT_THRESHOLD) -> List[int]:
    res = subprocess.run(ffmpeg.scdet_cmd(src, threshold), capture_output=True, text=True)
    return parse_scdet_log(res.stderr, fps)


def _read_frames(proc: subprocess.Popen, width: int, height: int) -> Iterator[Frame]:
    size = width * height * 3
    while True:
        buf = proc.stdout.read(size)
        if len(buf) < size:
            return
        yield np.frombuffer(buf, np.uint8).reshape(height, width, 3)


def _run_stream(src: str, dst: str, conf: TaskConf, models: ModelFactory, *, gif: bool,
                on_progress: Optional[Progress]) -> str:
    info = ffmpeg.probe(src)
    spec = output_spec(conf, info.width, info.height, info.fps, info.frames)
    cuts = detect_cuts(src, info.fps) if (conf.inter > 1 or conf.color) else []

    if gif:
        enc_cmd = ffmpeg.gif_encode_cmd(dst, spec.width, spec.height, spec.fps)
    else:
        enc_cmd = ffmpeg.encode_cmd(dst, spec.width, spec.height, spec.fps,
                                    audio_src=src if info.has_audio else None,
                                    slow_factor=conf.inter if conf.slow else 1)

    dec = subprocess.Popen(ffmpeg.decode_cmd(src), stdout=subprocess.PIPE)
    enc = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    written = 0
    try:
        frames = process(
            _read_frames(dec, info.width, info.height),
            out_w=spec.width, out_h=spec.height, inter=conf.inter, cuts=cuts,
            colorizer=models.colorizer(cuts) if conf.color else None,
            sr=models.sr(choose_sr(conf), conf.scale),
            interpolator=models.interpolator(spec.width, spec.height) if conf.inter > 1 else None,
        )
        for f in frames:
            enc.stdin.write(np.ascontiguousarray(f).tobytes())
            written += 1
            if on_progress and written % 30 == 0:
                on_progress(min(0.99, written / max(1, spec.frames)))
    finally:
        enc.stdin.close()
        dec.stdout.close()
        dec.wait()
        err = enc.stderr.read().decode(errors="replace")
        enc.wait()
    if enc.returncode != 0 or written == 0:
        raise TaskError(f"encode failed ({enc.returncode}, {written} frames): {err[-500:]}")
    return dst


def _process_still(img: Frame, conf: TaskConf, models: ModelFactory) -> Frame:
    spec = output_spec(conf, img.shape[1], img.shape[0], 1.0, 1, even=False)
    return next(process(
        [img], out_w=spec.width, out_h=spec.height, inter=1,
        colorizer=models.colorizer([]) if conf.color else None,
        sr=models.sr(choose_sr(conf), conf.scale),
    ))


def _read_image(data: bytes) -> Frame:
    import cv2

    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise TaskError("cannot decode image")
    return cv2.cvtColor(img, cv2.COLOR_BGR2RGB)


def _encode_image(img: Frame, ext: str) -> bytes:
    import cv2

    ok, buf = cv2.imencode(ext, cv2.cvtColor(img, cv2.COLOR_RGB2BGR),
                           [cv2.IMWRITE_JPEG_QUALITY, 95] if ext in (".jpg", ".jpeg") else [])
    if not ok:
        raise TaskError(f"cannot encode {ext}")
    return buf.tobytes()


def run_task(src: str, conf: TaskConf, out_dir: str, models: ModelFactory,
             on_progress: Optional[Progress] = None) -> List[str]:
    os.makedirs(out_dir, exist_ok=True)
    stem, ext = os.path.splitext(os.path.basename(src))
    ext = ext.lower()

    if conf.type == "video":
        return [_run_stream(src, os.path.join(out_dir, f"{stem}_enhanced.mp4"), conf, models,
                            gif=False, on_progress=on_progress)]

    if conf.type == "gif" and ext == ".gif":
        return [_run_stream(src, os.path.join(out_dir, f"{stem}_enhanced.gif"), conf, models,
                            gif=True, on_progress=on_progress)]

    if conf.type == "gif":  # bigmp4 sends every image upload as type "gif"
        if ext not in STILL_EXTS:
            raise TaskError(f"unsupported image type {ext}")
        with open(src, "rb") as fh:
            img = _read_image(fh.read())
        out_ext = ".png" if ext == ".bmp" else ext
        dst = os.path.join(out_dir, f"{stem}_enhanced{out_ext}")
        with open(dst, "wb") as fh:
            fh.write(_encode_image(_process_still(img, conf, models), out_ext))
        return [dst]

    # zip: like bigmp4, only top-level images are processed
    dst = os.path.join(out_dir, f"{stem}_enhanced.zip")
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w", zipfile.ZIP_STORED) as zout:
        names = [n for n in zin.namelist()
                 if "/" not in n and os.path.splitext(n)[1].lower() in STILL_EXTS]
        if not names:
            raise TaskError("zip contains no images")
        for i, name in enumerate(names):
            e = os.path.splitext(name)[1].lower()
            out_ext = ".png" if e == ".bmp" else e
            img = _process_still(_read_image(zin.read(name)), conf, models)
            zout.writestr(os.path.splitext(name)[0] + out_ext, _encode_image(img, out_ext))
            if on_progress:
                on_progress((i + 1) / len(names))
    return [dst]
