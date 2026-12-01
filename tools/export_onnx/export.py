# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["torch==2.2.2", "numpy<2", "onnx", "onnxruntime"]
# ///
"""Export Real-ESRGAN compact models to ONNX for in-browser (WebGPU) inference.

    uv run export.py --out ../../web/public/models

One photo model per bigmp4 noise level (DNI between general-x4v3 and its -wdn variant),
plus realesr-animevideov3 for the anime style.
"""

import argparse
import os

import numpy as np
import torch
import torch.nn.functional as F
from torch import nn

HERE = os.path.dirname(os.path.abspath(__file__))
NOISE_STRENGTH = {-1: 0.0, 0: 0.25, 1: 0.5, 2: 0.75, 3: 1.0}  # same as worker ESRGAN_DENOISE


class SRVGGNetCompact(nn.Module):
    """Real-ESRGAN's compact network (BSD-3), re-declared to avoid the basicsr dependency."""

    def __init__(self, num_feat=64, num_conv=16, upscale=4):
        super().__init__()
        self.upscale = upscale
        body = [nn.Conv2d(3, num_feat, 3, 1, 1), nn.PReLU(num_parameters=num_feat)]
        for _ in range(num_conv):
            body += [nn.Conv2d(num_feat, num_feat, 3, 1, 1), nn.PReLU(num_parameters=num_feat)]
        body.append(nn.Conv2d(num_feat, 3 * upscale * upscale, 3, 1, 1))
        self.body = nn.ModuleList(body)
        self.upsampler = nn.PixelShuffle(upscale)

    def forward(self, x):
        out = x
        for layer in self.body:
            out = layer(out)
        out = self.upsampler(out)
        return out + F.interpolate(x, scale_factor=self.upscale, mode="nearest")


def load(name):
    ckpt = torch.load(os.path.join(HERE, "weights", name), map_location="cpu", weights_only=True)
    return ckpt.get("params_ema") or ckpt.get("params") or ckpt


def export(net, path):
    net.eval()
    x = torch.rand(1, 3, 64, 48)
    torch.onnx.export(net, x, path, input_names=["input"], output_names=["output"], opset_version=17,
                      dynamic_axes={"input": {2: "h", 3: "w"}, "output": {2: "h4", 3: "w4"}})
    import onnxruntime as ort

    ref = net(x).detach().numpy()
    got = ort.InferenceSession(path).run(None, {"input": x.numpy()})[0]
    err = float(np.abs(ref - got).max())
    assert err < 1e-3, f"{path}: max diff {err}"
    print(f"{os.path.basename(path)}  {os.path.getsize(path) / 1e6:.1f}MB  maxdiff={err:.2e}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    strong, weak = load("realesr-general-x4v3.pth"), load("realesr-general-wdn-x4v3.pth")
    for level, dn in NOISE_STRENGTH.items():
        net = SRVGGNetCompact(num_conv=32)
        net.load_state_dict({k: dn * strong[k] + (1 - dn) * weak[k] for k in strong})
        export(net, os.path.join(args.out, f"photo_n{level}.onnx"))

    net = SRVGGNetCompact(num_conv=16)
    net.load_state_dict(load("realesr-animevideov3.pth"))
    export(net, os.path.join(args.out, "anime.onnx"))


if __name__ == "__main__":
    main()
