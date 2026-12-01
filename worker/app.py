"""Modal deployment.

    modal secret create video-upscale R2_ENDPOINT=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... \
        R2_BUCKET=... WEBHOOK_URL=https://<web>/api/webhook/modal WEBHOOK_SECRET=... API_TOKEN=...
    modal deploy app.py

The web app POSTs {tid, conf, input_key, priority} to the `submit` endpoint with
`Authorization: Bearer $API_TOKEN`; results come back through the signed webhook.
Free and paid tasks run on separate functions so paid users never queue behind free ones.
"""

from __future__ import annotations

import os
import shutil
import tempfile
import time
import traceback

import modal

DDCOLOR_SHA = "2adb63f2656ac41cbdf7b894cddd94121a3faf13"

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "git", "libgl1", "libglib2.0-0")
    .pip_install(
        "torch==2.5.1", "torchvision==0.20.1",
        "numpy<2", "opencv-python-headless", "scikit-image", "scipy", "timm", "einops", "tqdm", "pyyaml",
        "huggingface_hub", "boto3", "fastapi[standard]",
        "ccrestoration==0.2.2", "ccvfi==0.0.3",
    )
    .run_commands(
        f"git clone https://github.com/piddnad/DDColor /opt/DDColor && cd /opt/DDColor && git checkout {DDCOLOR_SHA}",
    )
    .env({"PYTHONPATH": "/opt/DDColor", "WEIGHTS_DIR": "/weights", "HF_HOME": "/weights/hf"})
    .add_local_python_source("pipeline", "models", "service")
)

app = modal.App("video-upscale", image=image)
weights = modal.Volume.from_name("video-upscale-weights", create_if_missing=True)
secret = modal.Secret.from_name("video-upscale")

GPU_KW = dict(gpu="L4", volumes={"/weights": weights}, secrets=[secret], timeout=6 * 3600)


def _run_task(models, tid: str, raw_conf: dict, input_key: str):
    from pipeline.conf import TaskConf
    from pipeline.job import run_task
    import service

    work = tempfile.mkdtemp()
    try:
        conf = TaskConf.parse(raw_conf)
        src = os.path.join(work, "in", os.path.basename(input_key))
        os.makedirs(os.path.dirname(src))
        service.download(input_key, src)
        service.post_webhook(tid, "process", progress=0.01)
        last = [0.0]

        def on_progress(p: float):
            if time.time() - last[0] >= 10:  # at most one progress ping per 10s
                last[0] = time.time()
                service.post_webhook(tid, "process", progress=p)

        outputs = run_task(src, conf, os.path.join(work, "out"), models, on_progress=on_progress)
        urls = service.upload_outputs(tid, outputs)
        weights.commit()  # persist any weights downloaded on first use
        service.post_webhook(tid, "success", progress=1.0, outputs=urls)
    except Exception as e:
        traceback.print_exc()
        service.post_webhook(tid, "error", error=f"{type(e).__name__}: {e}"[:500])
    finally:
        shutil.rmtree(work, ignore_errors=True)


@app.cls(**GPU_KW, max_containers=2, scaledown_window=60)
class FreeWorker:
    @modal.enter()
    def load(self):
        from pipeline.job import GPUModels

        self.models = GPUModels()

    @modal.method()
    def run(self, tid: str, conf: dict, input_key: str):
        _run_task(self.models, tid, conf, input_key)


@app.cls(**GPU_KW, max_containers=10, scaledown_window=300)
class PaidWorker:
    @modal.enter()
    def load(self):
        from pipeline.job import GPUModels

        self.models = GPUModels()

    @modal.method()
    def run(self, tid: str, conf: dict, input_key: str):
        _run_task(self.models, tid, conf, input_key)


@app.function(secrets=[secret], image=image)
@modal.asgi_app()
def api():
    import hmac as _hmac

    from fastapi import FastAPI, Header, HTTPException

    from pipeline.conf import ConfError, TaskConf

    web = FastAPI()

    @web.post("/submit")
    def submit(body: dict, authorization: str = Header(default="")):
        if not _hmac.compare_digest(authorization, f"Bearer {os.environ['API_TOKEN']}"):
            raise HTTPException(401)
        try:
            TaskConf.parse(body["conf"])
        except (ConfError, KeyError) as e:
            raise HTTPException(400, f"conf_param_error: {e}")
        worker = PaidWorker() if body.get("priority") == "paid" else FreeWorker()
        call = worker.run.spawn(body["tid"], body["conf"], body["input_key"])
        return {"status": "ok", "call_id": call.object_id}

    @web.post("/cancel/{call_id}")
    def cancel(call_id: str, authorization: str = Header(default="")):
        if not _hmac.compare_digest(authorization, f"Bearer {os.environ['API_TOKEN']}"):
            raise HTTPException(401)
        modal.FunctionCall.from_id(call_id).cancel()
        return {"status": "ok"}

    return web


@app.local_entrypoint()
def smoke(path: str, scale: int = 2, noise: int = 0, inter: int = 1, color: bool = False, style: str = "photo"):
    """Run one file through the GPU pipeline without R2/webhooks:

        modal run app.py --path sample.mp4 --scale 2 --inter 2
    """
    import pathlib

    data = pathlib.Path(path).read_bytes()
    name = pathlib.Path(path).name
    ext = pathlib.Path(path).suffix.lower()
    kind = "video" if ext in (".mp4", ".mov", ".mkv", ".m4v", ".avi", ".mpg", ".mpeg") else \
        "zip" if ext == ".zip" else "gif"
    conf = {"type": kind, "style": style, "noise": noise, "scale": scale, "inter": inter,
            "color": int(color), "slow": 0, "frame_num": 2}
    outputs = smoke_remote.remote(name, data, conf)
    for out_name, out_data in outputs:
        pathlib.Path(out_name).write_bytes(out_data)
        print("wrote", out_name, len(out_data), "bytes")


@app.function(**{**GPU_KW, "secrets": []})
def smoke_remote(name: str, data: bytes, raw_conf: dict):
    from pipeline.conf import TaskConf
    from pipeline.job import GPUModels, run_task

    work = tempfile.mkdtemp()
    src = os.path.join(work, name)
    with open(src, "wb") as fh:
        fh.write(data)
    t0 = time.time()
    outs = run_task(src, TaskConf.parse(raw_conf), os.path.join(work, "out"), GPUModels(),
                    on_progress=lambda p: print(f"progress {p:.0%}"))
    print(f"done in {time.time() - t0:.1f}s")
    weights.commit()
    return [(os.path.basename(p), open(p, "rb").read()) for p in outs]
