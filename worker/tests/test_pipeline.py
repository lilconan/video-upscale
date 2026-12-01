import numpy as np
import pytest

from models import choose_sr
from pipeline.conf import ConfError, TaskConf, output_spec
from pipeline.ffmpeg import atempo_chain, encode_cmd, parse_ffprobe
from pipeline.run import blend, process
from pipeline.scene import cuts_from_scores, parse_scdet_log


def conf(**kw):
    raw = {"type": "video", "style": "photo", "noise": "-1", "scale": "2", "inter": "1",
           "color": "0", "slow": "0", "frame_num": "10"}
    raw.update(kw)
    return TaskConf.parse(raw)


def test_parse_bigmp4_style_conf():
    c = conf(inter="4", slow="1", color="1")
    assert (c.scale, c.inter, c.slow, c.color) == (2, 4, True, True)


def test_stills_drop_interpolation():
    c = conf(type="gif", frame_num="1", inter="4", slow="1")
    assert (c.inter, c.slow) == (1, False)
    assert conf(type="zip", inter="2").inter == 1


@pytest.mark.parametrize("bad", [{"noise": "5"}, {"scale": "3"}, {"style": "x"}, {"type": "pdf"}])
def test_rejects_bad_conf(bad):
    with pytest.raises(ConfError):
        conf(**bad)


def test_rejects_noop():
    with pytest.raises(ConfError):
        conf(scale="1")


def test_output_spec():
    s = output_spec(conf(inter="2"), 640, 360, 30.0, 10)
    assert (s.width, s.height, s.fps, s.frames) == (1280, 720, 60.0, 19)
    slow = output_spec(conf(inter="4", slow="1", scale="1", noise="0"), 641, 361, 24.0, 10)
    assert (slow.width, slow.height, slow.fps, slow.frames) == (640, 360, 24.0, 37)


def test_choose_sr():
    assert choose_sr(conf(scale="1", noise="-1", color="1")) is None
    photo = choose_sr(conf(noise="1"))
    assert (photo.model, photo.denoise) == ("realesr-general-x4v3", 0.5)
    art = choose_sr(conf(style="art", scale="4", noise="3"))
    assert (art.model, art.native_scale, art.denoise) == ("realcugan", 4, 3)


def frames(n, h=4, w=6):
    return [np.full((h, w, 3), (i * 10) % 256, np.uint8) for i in range(n)]


def test_process_interpolates_and_respects_cuts():
    out = list(process(frames(4), out_w=6, out_h=4, inter=2, cuts=[2], interpolator=blend))
    values = [int(f[0, 0, 0]) for f in out]
    # 0 ->5-> 10 ->(cut: dup 10)-> 20 ->25-> 30
    assert values == [0, 5, 10, 10, 20, 25, 30]
    assert len(out) == (4 - 1) * 2 + 1


def test_process_applies_models_in_chunks():
    calls = []

    def sr(chunk):
        calls.append(len(chunk))
        return [np.repeat(np.repeat(f, 2, 0), 2, 1) for f in chunk]

    out = list(process(frames(70), out_w=12, out_h=8, inter=1, sr=sr))
    assert len(out) == 70 and out[0].shape == (8, 12, 3)
    assert calls == [64, 6]


def test_parse_ffprobe_rotation_and_fps():
    info = parse_ffprobe({
        "streams": [
            {"codec_type": "video", "width": 1920, "height": 1080, "avg_frame_rate": "30000/1001",
             "nb_frames": "145", "duration": "4.83", "side_data_list": [{"rotation": -90}]},
            {"codec_type": "audio"},
        ],
        "format": {"duration": "4.83"},
    })
    assert (info.width, info.height, info.frames, info.has_audio) == (1080, 1920, 145, True)
    assert abs(info.fps - 29.97) < 0.01


def test_scene_cuts():
    log = ("[Parsed_metadata_1] lavfi.scd.mafd=30.1\n[Parsed_metadata_1] lavfi.scd.score=42.0\n"
           "[Parsed_metadata_1] lavfi.scd.time=2.000\n")
    assert parse_scdet_log(log, 25.0) == [50]
    assert cuts_from_scores([1, 2, 50, 3]) == [3]


def test_slow_motion_audio():
    assert atempo_chain(1 / 4) == ["atempo=0.5", "atempo=0.5"]
    cmd = encode_cmd("o.mp4", 640, 360, 24, audio_src="in.mp4", slow_factor=2)
    assert "atempo=0.5" in cmd


def test_webhook_signature():
    import time

    from service import sign, verify

    ts = int(time.time())
    sig = sign(b'{"tid":"1"}', "s3cret", ts)
    assert verify(b'{"tid":"1"}', "s3cret", ts, sig)
    assert not verify(b'{"tid":"2"}', "s3cret", ts, sig)
    assert not verify(b'{"tid":"1"}', "s3cret", ts - 3600, sign(b'{"tid":"1"}', "s3cret", ts - 3600))
