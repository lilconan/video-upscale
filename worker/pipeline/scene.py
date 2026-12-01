"""Scene-cut handling for frame interpolation.

bigmp4's FAQ admits to "jelly" artifacts when interpolating across cuts. We detect cuts
(ffmpeg `scdet` scores, or any per-pair difference score) and, at a cut, duplicate the
previous frame instead of asking RIFE to blend two unrelated shots.
"""

from __future__ import annotations

import re
from typing import List, Sequence, Set

DEFAULT_THRESHOLD = 10.0  # scdet score, 0-100

_SCDET_RE = re.compile(r"lavfi\.scd\.score=([\d.]+).*?lavfi\.scd\.time=([\d.]+)|"
                       r"lavfi\.scd\.time=([\d.]+).*?lavfi\.scd\.score=([\d.]+)")


def parse_scdet_log(log: str, fps: float) -> List[int]:
    """Parse `ffmpeg -vf scdet=t=..,metadata=print` output into cut frame indices.

    A returned index i means frame i starts a new shot (cut between i-1 and i).
    """
    cuts: Set[int] = set()
    for m in _SCDET_RE.finditer(log.replace("\n", " ")):
        t = float(m.group(2) or m.group(3))
        idx = round(t * fps)
        if idx > 0:
            cuts.add(idx)
    return sorted(cuts)


def cuts_from_scores(scores: Sequence[float], threshold: float = DEFAULT_THRESHOLD) -> List[int]:
    """scores[i] is the difference between frame i and i+1; returns cut start indices."""
    return [i + 1 for i, s in enumerate(scores) if s >= threshold]
