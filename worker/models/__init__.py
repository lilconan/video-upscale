"""Model interfaces and conf -> model selection.

Real implementations (Real-ESRGAN, Real-CUGAN, Practical-RIFE, DDColor) load on the GPU
worker; the pipeline only depends on these protocols so it can be tested with fakes.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol, Sequence

import numpy as np

from pipeline.conf import ESRGAN_DENOISE, TaskConf

Frame = np.ndarray  # HxWx3 uint8 RGB


class SuperRes(Protocol):
    def __call__(self, frames: Sequence[Frame]) -> list[Frame]: ...


class Interpolator(Protocol):
    def __call__(self, a: Frame, b: Frame, t: float) -> Frame: ...


class Colorizer(Protocol):
    def __call__(self, frames: Sequence[Frame]) -> list[Frame]: ...


@dataclass(frozen=True)
class SRChoice:
    model: str
    native_scale: int
    denoise: float | int  # ESRGAN strength 0-1, or Real-CUGAN level -1..3


def choose_sr(conf: TaskConf) -> SRChoice | None:
    if not conf.needs_sr:
        return None
    if conf.style == "art":
        # Real-CUGAN ships 2x/4x weights per denoise level; 1x runs 2x then downsamples.
        return SRChoice("realcugan", 4 if conf.scale == 4 else 2, conf.noise)
    return SRChoice("realesr-general-x4v3", 4, ESRGAN_DENOISE[conf.noise])
