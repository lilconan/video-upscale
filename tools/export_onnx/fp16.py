# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["onnx", "onnxconverter-common", "onnxruntime", "numpy<2"]
# ///
"""Make fp16 copies (fp32 inputs/outputs kept) of the exported models: half the download, faster on WebGPU."""

import glob
import os
import sys

import numpy as np
import onnx
import onnxruntime as ort
from onnxconverter_common import float16

out_dir = sys.argv[1]
for path in sorted(glob.glob(os.path.join(out_dir, "*.onnx"))):
    if path.endswith(".fp16.onnx"):
        continue
    dst = path[:-5] + ".fp16.onnx"
    onnx.save(float16.convert_float_to_float16(onnx.load(path), keep_io_types=True), dst)
    x = np.random.rand(1, 3, 40, 56).astype(np.float32)
    ref = ort.InferenceSession(path).run(None, {"input": x})[0]
    got = ort.InferenceSession(dst).run(None, {"input": x})[0]
    print(f"{os.path.basename(dst)}  {os.path.getsize(dst) / 1e6:.1f}MB  maxdiff={np.abs(ref - got).max():.4f}")
