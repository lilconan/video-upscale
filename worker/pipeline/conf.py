"""Task configuration, using the same field semantics as bigmp4's /api/task conf."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

Style = Literal["photo", "art"]
TaskType = Literal["video", "gif", "zip"]

NOISE_LEVELS = (-1, 0, 1, 2, 3)  # 없음 / 낮음 / 중간 / 높음 / 최고
SCALES = (1, 2, 4)
INTERS = (1, 2, 4)

# realesr-general-x4v3 denoise strength for each UI noise level.
ESRGAN_DENOISE = {-1: 0.0, 0: 0.25, 1: 0.5, 2: 0.75, 3: 1.0}


class ConfError(ValueError):
    pass


@dataclass(frozen=True)
class TaskConf:
    type: TaskType
    style: Style
    noise: int
    scale: int
    inter: int
    color: bool
    slow: bool
    frame_num: int

    @property
    def animated(self) -> bool:
        return self.type in ("video", "gif") and self.frame_num > 1

    @property
    def needs_sr(self) -> bool:
        return self.scale > 1 or self.noise != -1

    @classmethod
    def parse(cls, raw: dict) -> "TaskConf":
        try:
            conf = cls(
                type=raw["type"],
                style=raw.get("style", "photo"),
                noise=int(raw.get("noise", -1)),
                scale=int(raw.get("scale", 1)),
                inter=int(raw.get("inter", 1)),
                color=str(raw.get("color", "0")) in ("1", "true", "True"),
                slow=str(raw.get("slow", "0")) in ("1", "true", "True"),
                frame_num=int(raw.get("frame_num", 1)),
            )
        except (KeyError, TypeError, ValueError) as e:
            raise ConfError(f"bad conf: {e}") from e
        if conf.type not in ("video", "gif", "zip"):
            raise ConfError(f"bad type: {conf.type}")
        if conf.style not in ("photo", "art"):
            raise ConfError(f"bad style: {conf.style}")
        if conf.noise not in NOISE_LEVELS or conf.scale not in SCALES or conf.inter not in INTERS:
            raise ConfError("noise/scale/inter out of range")
        if conf.frame_num < 1:
            raise ConfError("frame_num must be >= 1")
        if not (conf.needs_sr or conf.color or conf.inter > 1):
            raise ConfError("nothing to do")
        # Interpolation and slow motion are meaningless for stills and zips.
        inter = conf.inter if conf.animated else 1
        slow = conf.slow and inter > 1
        return cls(**{**conf.__dict__, "inter": inter, "slow": slow})


@dataclass(frozen=True)
class OutputSpec:
    width: int
    height: int
    fps: float
    frames: int


def output_spec(conf: TaskConf, width: int, height: int, fps: float, frames: int,
                even: bool = True) -> OutputSpec:
    """Expected output geometry. Interpolation inserts (inter-1) frames between each pair."""
    out_frames = (frames - 1) * conf.inter + 1 if conf.inter > 1 else frames
    out_fps = fps if conf.slow else fps * conf.inter
    w, h = width * conf.scale, height * conf.scale
    if even:  # yuv420p video needs even dimensions; stills keep exact size
        w, h = w - w % 2, h - h % 2
    return OutputSpec(width=w, height=h, fps=out_fps, frames=out_frames)
