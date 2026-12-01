"""Storage (Cloudflare R2, S3 API) and signed webhook callbacks. No GPU dependencies."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import time
import urllib.request
from typing import List, Optional

OUTPUT_URL_TTL = 7 * 24 * 3600  # matches bigmp4's one-week retention (and R2's presign max)


def sign(body: bytes, secret: str, ts: int) -> str:
    return hmac.new(secret.encode(), f"{ts}.".encode() + body, hashlib.sha256).hexdigest()


def verify(body: bytes, secret: str, ts: int, signature: str, max_age: int = 300) -> bool:
    if abs(time.time() - ts) > max_age:
        return False
    return hmac.compare_digest(sign(body, secret, ts), signature)


def post_webhook(tid: str, status: str, *, progress: float = 0.0, outputs: Optional[List[str]] = None,
                 error: Optional[str] = None) -> None:
    url, secret = os.environ["WEBHOOK_URL"], os.environ["WEBHOOK_SECRET"]
    body = json.dumps({"tid": tid, "status": status, "progress": round(progress, 3),
                       "outputs": outputs or [], "error": error}).encode()
    ts = int(time.time())
    req = urllib.request.Request(url, data=body, method="POST", headers={
        "Content-Type": "application/json",
        "X-Timestamp": str(ts),
        "X-Signature": sign(body, secret, ts),
    })
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=15):
                return
        except Exception:
            if attempt == 2 and status in ("success", "error"):
                raise  # final states must reach the web app; progress pings may drop
            time.sleep(2 ** attempt)


def _s3():
    import boto3

    return boto3.client(
        "s3",
        endpoint_url=os.environ["R2_ENDPOINT"],
        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
        region_name="auto",
    )


def download(key: str, dst: str) -> None:
    _s3().download_file(os.environ["R2_BUCKET"], key, dst)


def upload_outputs(tid: str, paths: List[str]) -> List[str]:
    s3, bucket = _s3(), os.environ["R2_BUCKET"]
    urls = []
    for p in paths:
        key = f"outputs/{tid}/{os.path.basename(p)}"
        s3.upload_file(p, bucket, key)
        urls.append(s3.generate_presigned_url(
            "get_object", Params={"Bucket": bucket, "Key": key}, ExpiresIn=OUTPUT_URL_TTL))
    return urls
