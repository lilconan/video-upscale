"""End-to-end job tests with real ffmpeg and fake models (no GPU)."""

import json
import os
import shutil
import subprocess
import zipfile

import numpy as np
import pytest

try:
    import static_ffmpeg

    static_ffmpeg.add_paths(weak=True)
except ImportError:
    pass

from pipeline.conf import TaskConf
from pipeline.job import run_task
from pipeline.run import blend

pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")


class FakeModels:
    """2x nearest-neighbour 'SR', blend 'RIFE', red-tint 'colorizer'; records how it was used."""

    def __init__(self):
        self.colorizer_cuts = None

    def sr(self, choice, scale):
        if choice is None:
            return None
        native = choice.native_scale
        return lambda fs: [np.repeat(np.repeat(f, native, 0), native, 1) for f in fs]

    def interpolator(self, w, h):
        return blend

    def colorizer(self, cuts):
        self.colorizer_cuts = list(cuts)

        def tint(fs):
            out = []
            for f in fs:
                g = f.copy()
                g[..., 0] = np.maximum(g[..., 0], 200)
                out.append(g)
            return out

        return tint


def conf(**kw):
    raw = {"type": "video", "style": "photo", "noise": -1, "scale": 2, "inter": 1,
           "color": 0, "slow": 0, "frame_num": 30}
    raw.update(kw)
    return TaskConf.parse(raw)


def probe(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-count_frames", "-print_format", "json",
                          "-show_streams", path], capture_output=True, text=True, check=True).stdout
    streams = json.loads(out)["streams"]
    v = next(s for s in streams if s["codec_type"] == "video")
    return v, any(s["codec_type"] == "audio" for s in streams)


@pytest.fixture(scope="module")
def clip(tmp_path_factory):
    """1s 30fps 160x90 clip with audio and a hard cut at frame 15."""
    d = tmp_path_factory.mktemp("clip")
    a, b, out = d / "a.mp4", d / "b.mp4", d / "clip.mp4"
    for src, color in ((a, "blue"), (b, "yellow")):
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"testsrc2=s=160x90:r=30:d=0.5",
                        "-f", "lavfi", "-i", "sine=f=440:d=0.5", "-vf", f"drawbox=c={color}:t=fill:w=80",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(src)],
                       check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-i", str(a), "-i", str(b), "-filter_complex",
                    "[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[v][a]", "-map", "[v]", "-map", "[a]",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(out)], check=True)
    return str(out)


def test_video_upscale_keeps_audio(clip, tmp_path):
    [out] = run_task(clip, conf(), str(tmp_path), FakeModels())
    v, has_audio = probe(out)
    assert (v["width"], v["height"]) == (320, 180)
    assert int(v["nb_read_frames"]) == 30
    assert has_audio


def test_interpolation_doubles_fps_and_detects_cut(clip, tmp_path):
    models = FakeModels()
    [out] = run_task(clip, conf(scale=1, inter=2, color=1), str(tmp_path), models)
    v, _ = probe(out)
    assert v["r_frame_rate"] == "60/1"
    assert int(v["nb_read_frames"]) == 59
    assert models.colorizer_cuts == [15]


def test_slow_motion_keeps_fps_and_stretches_audio(clip, tmp_path):
    [out] = run_task(clip, conf(scale=1, noise=0, inter=2, slow=1), str(tmp_path), FakeModels())
    v, has_audio = probe(out)
    assert v["r_frame_rate"] == "30/1"
    assert int(v["nb_read_frames"]) == 59
    assert has_audio
    fmt = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_format", "-print_format", "json", out],
                                    capture_output=True, text=True).stdout)["format"]
    assert 1.8 < float(fmt["duration"]) < 2.2


def test_gif(tmp_path):
    src = tmp_path / "in.gif"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x48:r=10:d=1", str(src)],
                   check=True)
    [out] = run_task(str(src), conf(type="gif", frame_num=10, inter=2), str(tmp_path / "o"), FakeModels())
    v, _ = probe(out)
    assert out.endswith(".gif") and (v["width"], v["height"]) == (128, 96)
    assert int(v["nb_read_frames"]) == 19


def test_still_image_and_zip(tmp_path):
    import cv2

    img = np.random.default_rng(0).integers(0, 255, (33, 47, 3), np.uint8)
    cv2.imwrite(str(tmp_path / "a.png"), img)
    [out] = run_task(str(tmp_path / "a.png"), conf(type="gif", frame_num=1), str(tmp_path / "o"), FakeModels())
    assert cv2.imread(out).shape == (66, 94, 3)

    zpath = tmp_path / "batch.zip"
    with zipfile.ZipFile(zpath, "w") as z:
        z.write(tmp_path / "a.png", "a.png")
        z.writestr("b.jpg", cv2.imencode(".jpg", img)[1].tobytes())
        z.writestr("sub/c.png", b"ignored")
        z.writestr("notes.txt", b"ignored")
    [zout] = run_task(str(zpath), conf(type="zip", frame_num=2, color=1), str(tmp_path / "z"), FakeModels())
    with zipfile.ZipFile(zout) as z:
        assert sorted(z.namelist()) == ["a.png", "b.jpg"]
