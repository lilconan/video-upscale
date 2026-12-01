"""GPU model implementations. Imported only inside the Modal worker (needs torch + CUDA).

- photo SR:  Real-ESRGAN realesr-general-x4v3, denoise strength via DNI with the -wdn variant
- art SR:    Real-CUGAN (ccrestoration), one checkpoint per bigmp4 noise level
- interp:    RIFE 4.26 heavy (ccvfi)
- colorize:  DDColor (modelscope weights) + temporal ab smoothing, reset at scene cuts
"""

from __future__ import annotations

import os
from typing import List, Optional, Sequence

import cv2
import numpy as np
import torch

from models import Frame, SRChoice

WEIGHTS_DIR = os.environ.get("WEIGHTS_DIR", "/weights")
DEVICE = torch.device("cuda" if torch.cuda.is_available() else "cpu")
FP16 = DEVICE.type == "cuda"

ESRGAN_URLS = {
    "x4v3": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth",
    "wdn": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-wdn-x4v3.pth",
}

# bigmp4 noise level -> Real-CUGAN checkpoint suffix.
# 4x only ships No_Denoise / Conservative / Denoise3x, so levels 1-2 at 4x chain
# Denoise{n}x_2x with No_Denoise_2x to keep the same option semantics.
CUGAN_2X = {-1: "No_Denoise", 0: "Conservative", 1: "Denoise1x", 2: "Denoise2x", 3: "Denoise3x"}
CUGAN_4X = {-1: "No_Denoise", 0: "Conservative", 3: "Denoise3x"}

TILE = (512, 512)
TILE_PAD = 16


def _to_tensor(frames: Sequence[Frame]) -> torch.Tensor:
    t = torch.from_numpy(np.stack(frames)).to(DEVICE).permute(0, 3, 1, 2).float().div_(255)
    return t.half() if FP16 else t


def _to_frames(t: torch.Tensor) -> List[Frame]:
    arr = t.float().clamp_(0, 1).mul_(255).round_().byte().permute(0, 2, 3, 1).cpu().numpy()
    return list(arr)


def _download(url: str) -> str:
    path = os.path.join(WEIGHTS_DIR, "esrgan", os.path.basename(url))
    if not os.path.exists(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        torch.hub.download_url_to_file(url, path + ".part", progress=False)
        os.replace(path + ".part", path)
    return path


def _load_params(path: str) -> dict:
    ckpt = torch.load(path, map_location="cpu", weights_only=True)
    return ckpt.get("params_ema") or ckpt.get("params") or ckpt


class ESRGANGeneral:
    """realesr-general-x4v3 with deep network interpolation for denoise strength (0 keeps noise)."""

    scale = 4

    def __init__(self, denoise: float):
        from ccrestoration.arch.srvgg_arch import SRVGGNetCompact

        net = SRVGGNetCompact(num_in_ch=3, num_out_ch=3, num_feat=64, num_conv=32, upscale=4, act_type="prelu")
        strong = _load_params(_download(ESRGAN_URLS["x4v3"]))
        weak = _load_params(_download(ESRGAN_URLS["wdn"]))
        net.load_state_dict({k: denoise * strong[k] + (1 - denoise) * weak[k] for k in strong})
        self.net = net.eval().to(DEVICE)
        if FP16:
            self.net.half()

    @torch.inference_mode()
    def __call__(self, frames: Sequence[Frame]) -> List[Frame]:
        from ccrestoration.model.tile import tile_sr

        out = []
        for f in frames:
            x = _to_tensor([f])
            big = x.shape[-1] * x.shape[-2] > 2560 * 1440
            y = tile_sr(self.net, self.scale, x, TILE, TILE_PAD) if big else self.net(x)
            out.extend(_to_frames(y))
        return out


class RealCUGAN:
    def __init__(self, scale: int, noise: int):
        from ccrestoration import AutoModel

        if scale == 4 and noise in CUGAN_4X:
            names = [f"RealCUGAN_{CUGAN_4X[noise]}_4x"]
        elif scale == 4:
            names = [f"RealCUGAN_{CUGAN_2X[noise]}_2x", "RealCUGAN_No_Denoise_2x"]
        else:
            names = [f"RealCUGAN_{CUGAN_2X[noise]}_2x"]
        self.models = [
            AutoModel.from_pretrained(n, device=DEVICE, fp16=FP16, tile=TILE, tile_pad=TILE_PAD,
                                      model_dir=os.path.join(WEIGHTS_DIR, "ccrestoration"))
            for n in names
        ]

    @torch.inference_mode()
    def __call__(self, frames: Sequence[Frame]) -> List[Frame]:
        out = []
        for f in frames:
            x = _to_tensor([f])
            for m in self.models:
                x = m.inference(x)
            out.extend(_to_frames(x))
        return out


class RIFE:
    def __init__(self, out_w: int, out_h: int):
        from ccvfi import AutoModel

        self.model = AutoModel.from_pretrained("RIFE_IFNet_v426_heavy", device=DEVICE, fp16=FP16,
                                               model_dir=os.path.join(WEIGHTS_DIR, "ccvfi"))
        # Lower flow resolution for large frames: cheaper and more stable on big motions.
        pixels = out_w * out_h
        self.flow_scale = 1.0 if pixels <= 1920 * 1088 else 0.5 if pixels <= 3840 * 2176 else 0.25
        self._cache: Optional[tuple] = None

    @torch.inference_mode()
    def __call__(self, a: Frame, b: Frame, t: float) -> Frame:
        # The same (a, b) pair is reused for every timestep at 4x; keep it on the GPU.
        if self._cache is None or self._cache[0] is not a or self._cache[1] is not b:
            self._cache = (a, b, torch.stack([_to_tensor([a])[0], _to_tensor([b])[0]]).unsqueeze(0))
        y = self.model.inference(self._cache[2], timestep=t, scale=self.flow_scale)
        return _to_frames(y)[0]


class DDColorizer:
    """Per-frame DDColor, then the ab channels are smoothed over time to reduce flicker.

    Luminance always comes from the source frame, so detail never drifts.
    """

    REPO = "piddnad/ddcolor_modelscope"

    def __init__(self, cuts: Sequence[int] = (), alpha: float = 0.6, input_size: int = 512):
        from ddcolor import ColorizationPipeline, DDColor
        from huggingface_hub import PyTorchModelHubMixin

        class DDColorHF(DDColor, PyTorchModelHubMixin):
            def __init__(self, config=None, **kwargs):
                if isinstance(config, dict):
                    kwargs = {**config, **kwargs}
                super().__init__(**kwargs)

        model = DDColorHF.from_pretrained(self.REPO, cache_dir=os.path.join(WEIGHTS_DIR, "hf")).to(DEVICE).eval()
        self.pipe = ColorizationPipeline(model, input_size=input_size, device=DEVICE)
        self.cuts = set(cuts)
        self.alpha = alpha
        self.index = 0
        self._ab: Optional[np.ndarray] = None

    def __call__(self, frames: Sequence[Frame]) -> List[Frame]:
        out = []
        for f in frames:
            colored = cv2.cvtColor(self.pipe.process(cv2.cvtColor(f, cv2.COLOR_RGB2BGR)), cv2.COLOR_BGR2RGB)
            lab_src = cv2.cvtColor(f, cv2.COLOR_RGB2LAB)
            ab = cv2.cvtColor(colored, cv2.COLOR_RGB2LAB)[..., 1:].astype(np.float32)
            if self._ab is not None and self.index not in self.cuts:
                ab = self.alpha * ab + (1 - self.alpha) * self._ab
            self._ab = ab
            lab_src[..., 1:] = ab.round().clip(0, 255).astype(np.uint8)
            out.append(cv2.cvtColor(lab_src, cv2.COLOR_LAB2RGB))
            self.index += 1
        return out


def build_sr(choice: Optional[SRChoice], scale: int):
    if choice is None:
        return None
    if choice.model == "realcugan":
        # 1x denoise-only still runs the 2x checkpoint; the pipeline resizes back down.
        return RealCUGAN(max(scale, 2), int(choice.denoise))
    return ESRGANGeneral(float(choice.denoise))
