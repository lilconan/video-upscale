"""Frame-stream orchestration: colorize -> denoise/upscale -> interpolate.

Upscaling happens before interpolation so RIFE errors are not magnified. Frames are
processed in chunks so long videos never need to fit in memory.
"""

from __future__ import annotations

from typing import Iterable, Iterator, List, Optional, Sequence

import numpy as np

from models import Colorizer, Frame, Interpolator, SuperRes

CHUNK = 64
CHUNK_BYTES = 2 * 1024**3  # cap per-chunk RAM for large outputs (an 8K RGB frame is ~100MB)


def chunk_size(out_w: int, out_h: int) -> int:
    return max(1, min(CHUNK, CHUNK_BYTES // (out_w * out_h * 3)))


def chunked(frames: Iterable[Frame], size: int = CHUNK) -> Iterator[List[Frame]]:
    buf: List[Frame] = []
    for f in frames:
        buf.append(f)
        if len(buf) == size:
            yield buf
            buf = []
    if buf:
        yield buf


def resize_to(frame: Frame, width: int, height: int) -> Frame:
    if frame.shape[1] == width and frame.shape[0] == height:
        return frame
    import cv2  # only needed when the model's native scale differs from the request

    return cv2.resize(frame, (width, height), interpolation=cv2.INTER_AREA)


def enhance(
    frames: Iterable[Frame], *, out_w: int, out_h: int,
    colorizer: Optional[Colorizer] = None, sr: Optional[SuperRes] = None,
) -> Iterator[Frame]:
    for chunk in chunked(frames, chunk_size(out_w, out_h)):
        if colorizer is not None:
            chunk = colorizer(chunk)
        if sr is not None:
            chunk = sr(chunk)
        for f in chunk:
            yield resize_to(f, out_w, out_h)


def interpolate(
    frames: Iterable[Frame], *, inter: int, cuts: Sequence[int], model: Optional[Interpolator],
) -> Iterator[Frame]:
    """Insert (inter-1) frames between each pair; at a cut, repeat the previous frame instead.

    Output length is always (n-1)*inter + 1 so fps/audio math stays exact.
    """
    it = iter(frames)
    if inter == 1 or model is None:
        yield from it
        return
    cut_set = set(cuts)
    a = next(it, None)
    if a is None:
        return
    yield a
    for i, b in enumerate(it, start=1):
        for k in range(1, inter):
            yield a if i in cut_set else model(a, b, k / inter)
        yield b
        a = b


def process(
    frames: Iterable[Frame], *, out_w: int, out_h: int, inter: int,
    cuts: Sequence[int] = (), colorizer: Optional[Colorizer] = None,
    sr: Optional[SuperRes] = None, interpolator: Optional[Interpolator] = None,
) -> Iterator[Frame]:
    enhanced = enhance(frames, out_w=out_w, out_h=out_h, colorizer=colorizer, sr=sr)
    yield from interpolate(enhanced, inter=inter, cuts=cuts, model=interpolator)


def blend(a: Frame, b: Frame, t: float) -> Frame:
    """Linear blend; used as a fake interpolator in tests."""
    return (a.astype(np.float32) * (1 - t) + b.astype(np.float32) * t).round().astype(np.uint8)
