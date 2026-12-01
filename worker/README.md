# worker

GPU processing worker (Modal). Takes the same task options as bigmp4 (`type/style/noise/scale/inter/color/slow`) and processes them.

| Option | Model |
|---|---|
| Photo/video + upscale/noise | Real-ESRGAN `realesr-general-x4v3` (noise strength set by mixing in the wdn weights) |
| Animation/comics + upscale/noise | Real-CUGAN (`ccrestoration`); 4x with noise "medium"/"high" chains 2x denoise → 2x |
| Frame interpolation | RIFE 4.26 heavy (`ccvfi`) + ffmpeg `scdet` scene-cut detection (no interpolation at cuts) |
| Colorization | DDColor (`piddnad/ddcolor_modelscope`) + temporal smoothing of the ab channels |

Processing order: colorization → noise reduction/upscale → interpolation → ffmpeg encode (keeps original audio, stretches audio for slow motion).

## Local tests (no GPU)

```bash
uv run pytest -q
```

The `static-ffmpeg` dev dependency installs ffmpeg into the venv, so the full video, GIF, image, and ZIP flow is checked with fake models.

## Deploy to Modal

```bash
uv run modal setup
```

```bash
uv run modal run app.py --path sample.mp4 --scale 2 --inter 2
```

```bash
uv run modal secret create video-upscale R2_ENDPOINT=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_BUCKET=... WEBHOOK_URL=... WEBHOOK_SECRET=... API_TOKEN=...
```

```bash
uv run modal deploy app.py
```

- `smoke` (`modal run`) uploads a local file directly and downloads the result, so you can check model quality and speed without R2 or a webhook. Model weights are cached in the `video-upscale-weights` Volume on first run.
- After deploying, the web app calls `POST {api}/submit` (`Authorization: Bearer API_TOKEN`, body `{tid, conf, input_key, priority}`). Progress and results come back to `WEBHOOK_URL` as an HMAC-SHA256 signature (`X-Timestamp`, `X-Signature`) over `"{ts}." + body`.
- Free tasks run on `FreeWorker` (up to 2 containers) and paid tasks on `PaidWorker` (up to 10), so paid users never wait behind free ones.
