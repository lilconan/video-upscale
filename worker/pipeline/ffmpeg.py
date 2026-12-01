"""ffprobe parsing and ffmpeg command builders. Frames stream through raw rgb24 pipes."""

from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from fractions import Fraction
from typing import List, Optional


@dataclass(frozen=True)
class MediaInfo:
    width: int
    height: int
    fps: float
    frames: int
    duration: float
    has_audio: bool


def parse_ffprobe(data: dict) -> MediaInfo:
    video = next(s for s in data["streams"] if s.get("codec_type") == "video")
    has_audio = any(s.get("codec_type") == "audio" for s in data["streams"])
    fps = float(Fraction(video.get("avg_frame_rate") or video.get("r_frame_rate") or "0/1"))
    if fps == 0:
        fps = float(Fraction(video.get("r_frame_rate", "25/1")))
    duration = float(video.get("duration") or data.get("format", {}).get("duration") or 0)
    frames = int(video.get("nb_read_frames") or video.get("nb_frames") or 0)
    if frames == 0:
        frames = max(1, round(duration * fps))
    # Phone footage is often stored landscape with a rotation flag.
    rotation = 0
    for sd in video.get("side_data_list", []):
        if "rotation" in sd:
            rotation = abs(int(sd["rotation"])) % 180
    w, h = int(video["width"]), int(video["height"])
    if rotation == 90:
        w, h = h, w
    return MediaInfo(width=w, height=h, fps=fps, frames=frames, duration=duration, has_audio=has_audio)


def probe(path: str) -> MediaInfo:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format", path],
        check=True, capture_output=True, text=True,
    ).stdout
    return parse_ffprobe(json.loads(out))


def decode_cmd(src: str) -> List[str]:
    return ["ffmpeg", "-v", "error", "-i", src, "-f", "rawvideo", "-pix_fmt", "rgb24", "-vsync", "0", "-"]


def scdet_cmd(src: str, threshold: float) -> List[str]:
    return ["ffmpeg", "-v", "info", "-i", src, "-an",
            "-vf", f"scdet=t={threshold},metadata=print", "-f", "null", "-"]


def encode_cmd(
    dst: str, width: int, height: int, fps: float, *,
    audio_src: Optional[str] = None, slow_factor: int = 1, codec: str = "libx264", crf: int = 16,
) -> List[str]:
    """Encode raw rgb24 frames from stdin, muxing audio from the source when possible.

    For slow motion the audio is stretched with chained atempo filters (each limited to >=0.5).
    """
    cmd = ["ffmpeg", "-v", "error", "-y",
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}", "-r", f"{fps:.6f}", "-i", "-"]
    if audio_src:
        cmd += ["-i", audio_src, "-map", "0:v:0", "-map", "1:a:0?"]
        if slow_factor > 1:
            cmd += ["-af", ",".join(atempo_chain(1 / slow_factor))]
        cmd += ["-c:a", "aac", "-b:a", "192k", "-shortest"]
    cmd += ["-c:v", codec, "-crf", str(crf), "-preset", "medium", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", dst]
    return cmd


def atempo_chain(tempo: float) -> List[str]:
    parts = []
    while tempo < 0.5:
        parts.append("atempo=0.5")
        tempo /= 0.5
    parts.append(f"atempo={tempo:g}")
    return parts


def gif_encode_cmd(dst: str, width: int, height: int, fps: float) -> List[str]:
    """Encode raw rgb24 frames from stdin straight to an optimized-palette GIF."""
    return ["ffmpeg", "-v", "error", "-y",
            "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}", "-r", f"{fps:.6f}", "-i", "-",
            "-vf", "split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a",
            "-loop", "0", dst]
