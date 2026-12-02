"""Leaf cover per pod: core's rule-based analysers (`green-threshold` and `exg-otsu` v2), and rules v3.

The v2 half mirrors `isGreen`, `isLeafColour` and `coverByPod` in core's src/vision/greenArea.ts and `excessGreen`, `otsu` and
`plantMask` in src/vision/analyzer.ts (dev, 2026-12). Core decodes with jpeg-js and this with Pillow (libjpeg), so a
pixel's value can differ by a step or two; see docs/leaf-cover-v3.md for how much that moves the cover.

Rules v3 (`cover_v3`, `rule_class_v3`, `smooth_v3`) is a candidate for core, written in integer arithmetic so a port to
TypeScript or Rust can match it exactly: docs/leaf-cover-v3.md has the algorithm, its scores and its cost.
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta

import numpy as np

from .preprocess import Rect

# A blob of plant pixels smaller than this share of the frame is sensor noise, not a seedling.
MIN_BLOB = 1 / 40_000
OTSU_FLOOR = 128 + 10


def _channels(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    return rgb[..., 0].astype(np.int32), rgb[..., 1].astype(np.int32), rgb[..., 2].astype(np.int32)


def is_green(rgb: np.ndarray, threshold: int = 20) -> np.ndarray:
    r, g, b = _channels(rgb)
    return (2 * g - r - b > threshold) & (g > 40)


def is_leaf_colour(rgb: np.ndarray, min_max: float = 70) -> np.ndarray:
    """Green the strongest channel, bright enough (`max >= min_max`), saturated (span >= 0.35 max), hue 75-170 degrees.
    `min_max` may be an array broadcasting over the image (a per-pixel floor)."""
    r, g, b = _channels(rgb)
    mx = np.maximum(np.maximum(r, g), b)
    span = mx - np.minimum(np.minimum(r, g), b)
    ok = (g >= mx) & (mx >= min_max) & (span >= 0.35 * mx)
    h = np.divide(b - r, span, out=np.zeros(span.shape), where=span > 0)
    return ok & (h >= -0.75) & (h <= 5 / 6)


def excess_green(rgb: np.ndarray) -> np.ndarray:
    """2G - R - B per pixel, halved (rounding down) and shifted into 0-255."""
    r, g, b = _channels(rgb)
    return np.clip(((2 * g - r - b) >> 1) + 128, 0, 255).astype(np.uint8)


def otsu(values: np.ndarray) -> int:
    """Otsu's threshold over 8-bit values, floored at 138: an image with nothing green has no plant class."""
    hist = np.bincount(values.ravel(), minlength=256).tolist()
    total = values.size
    total_sum = float(sum(i * h for i, h in enumerate(hist)))
    sum_b = 0.0
    w_b = 0
    best = 0.0
    threshold = 128
    for t in range(256):
        w_b += hist[t]
        if w_b == 0:
            continue
        w_f = total - w_b
        if w_f == 0:
            break
        sum_b += t * hist[t]
        m_b = sum_b / w_b
        m_f = (total_sum - sum_b) / w_f
        between = w_b * w_f * (m_b - m_f) ** 2
        if between > best:
            best = between
            threshold = t
    return max(threshold, OTSU_FLOOR)


def green_threshold_mask(rgb: np.ndarray) -> np.ndarray:
    return is_green(rgb) & is_leaf_colour(rgb)


def exg_otsu_mask(rgb: np.ndarray) -> tuple[np.ndarray, int]:
    exg = excess_green(rgb)
    threshold = otsu(exg)
    return (exg > threshold) & is_leaf_colour(rgb), threshold


def label_blobs(mask: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """4-connected blobs of a boolean mask: (label image, 0 for background, 1.. per blob; size, sum of x, sum of y per
    label, index 0 unused). Run-length union-find, so it costs per run of plant pixels, not per pixel."""
    height, width = mask.shape
    padded = np.zeros((height, width + 2), dtype=np.int8)
    padded[:, 1:-1] = mask
    d = np.diff(padded, axis=1)
    sy, sx = np.nonzero(d == 1)
    ey, ex = np.nonzero(d == -1)
    # Runs in row-major order: row, start column, end column (exclusive).
    n = len(sy)
    parent = list(range(n))

    def find(a: int) -> int:
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    if n:
        row_first = np.searchsorted(sy, np.arange(height + 1))
        for y in range(1, height):
            a0, a1 = row_first[y - 1], row_first[y]
            b0, b1 = row_first[y], row_first[y + 1]
            if a0 == a1 or b0 == b1:
                continue
            i, j = a0, b0
            while i < a1 and j < b1:
                # Runs [sx, ex) overlap when each starts before the other ends.
                if sx[i] < ex[j] and sx[j] < ex[i]:
                    ra, rb = find(i), find(j)
                    if ra != rb:
                        parent[max(ra, rb)] = min(ra, rb)
                if ex[i] < ex[j]:
                    i += 1
                else:
                    j += 1
    roots = np.array([find(i) for i in range(n)], dtype=np.int64)
    # Number blobs in the order core's scan meets them: by their first pixel, row-major. A root is its blob's first run.
    uniq, run_label = np.unique(roots, return_inverse=True)
    labels = np.zeros((height, width), dtype=np.int32)
    count = len(uniq)
    size = np.zeros(count + 1, dtype=np.int64)
    sum_x = np.zeros(count + 1, dtype=np.float64)
    sum_y = np.zeros(count + 1, dtype=np.float64)
    lengths = (ex - sx).astype(np.int64)
    ids = run_label + 1
    np.add.at(size, ids, lengths)
    # Sum of x over a run [s, e): (s + e - 1) * len / 2.
    np.add.at(sum_x, ids, (sx + ex - 1) * lengths / 2)
    np.add.at(sum_y, ids, sy * lengths)
    if n:
        starts = sy.astype(np.int64) * width + sx
        offsets = np.cumsum(lengths) - lengths
        flat = np.repeat(starts - offsets, lengths) + np.arange(int(lengths.sum()))
        labels.ravel()[flat] = np.repeat(ids, lengths)
    return labels, size, sum_x, sum_y


def bounds(rect: Rect, width: int, height: int) -> tuple[int, int, int, int]:
    return (max(0, math.floor(rect.x)), max(0, math.floor(rect.y)),
            min(width, math.ceil(rect.x + rect.w)), min(height, math.ceil(rect.y + rect.h)))


def owners(size: np.ndarray, sum_x: np.ndarray, sum_y: np.ndarray, pods: dict[int, Rect], which: np.ndarray) -> np.ndarray:
    """Each blob's pod (for the blobs `which` marks): the first whose region holds its centre, else the one whose
    region centre is nearest."""
    slots = list(pods.items())
    out = np.zeros(len(size), dtype=np.int32)
    for i in np.flatnonzero(which):
        cx, cy = sum_x[i] / size[i], sum_y[i] / size[i]
        inside = next((s for s, r in slots if r.x <= cx < r.x + r.w and r.y <= cy < r.y + r.h), None)
        if inside is None:
            inside = min(slots, key=lambda sr: (sr[1].x + sr[1].w / 2 - cx) ** 2 + (sr[1].y + sr[1].h / 2 - cy) ** 2)[0]
        out[i] = inside
    return out


def cover_by_pod(mask: np.ndarray, pods: dict[int, Rect], min_blob: float = MIN_BLOB) -> dict[int, float]:
    """Share of each pod's region covered by plant blobs that grow from it: the blob's centre is in the region (or
    nearest it), or the blob reaches the region's middle third. Blobs under `min_blob` of the frame count for no one."""
    height, width = mask.shape
    labels, size, sum_x, sum_y = label_blobs(mask)
    big = size >= max(2, _js_round(width * height * min_blob))
    big[0] = False
    owner = owners(size, sum_x, sum_y, pods, big)
    out = {}
    for slot, rect in pods.items():
        cx0, cy0, cx1, cy1 = bounds(Rect(rect.x + rect.w / 3, rect.y + rect.h / 3, rect.w / 3, rect.h / 3), width, height)
        rooted = np.zeros(len(size), dtype=bool)
        rooted[np.unique(labels[cy0:cy1, cx0:cx1])] = True
        x0, y0, x1, y1 = bounds(rect, width, height)
        ids = labels[y0:y1, x0:x1]
        counts = big & ((owner == slot) | rooted)
        total = ids.size
        out[slot] = 0.0 if total == 0 else float(counts[ids].sum()) / total
    return out


def _js_round(n: float) -> int:
    return math.floor(n + 0.5)


def round3(n: float) -> float:
    """Core's Math.round(n * 1000) / 1000."""
    return _js_round(n * 1000) / 1000


def pixel_pods(boxes: dict[int, dict], width: int, height: int) -> dict[int, Rect]:
    """Boxes in fractions of the frame to pixels, as core's toPixels does."""
    return {slot: Rect(b["x"] * width, b["y"] * height, b["w"] * width, b["h"] * height) for slot, b in sorted(boxes.items())}


def analyse(rgb: np.ndarray, boxes: dict[int, dict]) -> dict[str, dict]:
    """Both v2 analysers on one still: {"green-threshold": {slot: cover}, "exg-otsu": {slot: cover}, "threshold": t}."""
    height, width = rgb.shape[:2]
    pods = pixel_pods(boxes, width, height)
    leaf = is_leaf_colour(rgb)
    exg = excess_green(rgb)
    t = otsu(exg)
    gt = {s: round3(v) for s, v in cover_by_pod(is_green(rgb) & leaf, pods).items()}
    eo = {s: round3(v) for s, v in cover_by_pod((exg > t) & leaf, pods).items()}
    return {"green-threshold": gt, "exg-otsu": eo, "threshold": t}


# Rules v3: white-balance each still on the white tower, then a looser, relative leaf gate.
WHITE_LEVEL = 200
# Gains in 1/256ths, kept between 0.5x and 4x; fewer sampled tower pixels than this leaves the still as it is.
GAIN_MIN, GAIN_MAX = 128, 1024
WHITE_MIN_PIXELS = 64
WHITE_STRIDE = 4
V3_MIN_MAX = 40
V3_EMPTY_COVER = 0.0075
V3_SPROUTED_COVER = 0.06
V3_READY_COVER = 0.35
# Calls read the median of a pod's lit stills over this window, ending at the still.
V3_WINDOW = timedelta(hours=24)


def white_gains(rgb: np.ndarray) -> tuple[int, int, int]:
    """Per-channel gains (x256) that bring the tower's white to WHITE_LEVEL: the mean of every 4th pixel of every 4th row
    that is bright (150 <= max < 250) and near grey (4 * (max - min) < max)."""
    x = rgb[::WHITE_STRIDE, ::WHITE_STRIDE].reshape(-1, 3).astype(np.int32)
    mx = x.max(1)
    sel = (mx >= 150) & (mx < 250) & (4 * (mx - x.min(1)) < mx)
    n = int(sel.sum())
    if n < WHITE_MIN_PIXELS:
        return 256, 256, 256
    sums = x[sel].sum(0)
    # gain = round(WHITE_LEVEL * 256 / mean) in integers: (2 * L * 256 * n + sum) // (2 * sum).
    return tuple(min(GAIN_MAX, max(GAIN_MIN, (2 * WHITE_LEVEL * 256 * n + int(c)) // (2 * int(c)))) for c in sums)


def balance(rgb: np.ndarray, gains: tuple[int, int, int]) -> np.ndarray:
    """min(255, (channel * gain) >> 8) per channel, as int32."""
    return np.minimum(255, (rgb.astype(np.int32) * np.array(gains, dtype=np.int32)) >> 8)


def is_leaf_colour_v3(x: np.ndarray) -> np.ndarray:
    """On white-balanced pixels: green the strongest channel, max >= 40 (a fifth of the tower's white), span >= max / 5,
    hue 75-170 degrees ((b - r) / span in [-3/4, 5/6]), all in integers."""
    r, g, b = x[..., 0], x[..., 1], x[..., 2]
    mx = np.maximum(np.maximum(r, g), b)
    span = mx - np.minimum(np.minimum(r, g), b)
    d = b - r
    return (g >= mx) & (mx >= V3_MIN_MAX) & (5 * span >= mx) & (4 * d >= -3 * span) & (6 * d <= 5 * span)


def v3_mask(rgb: np.ndarray) -> np.ndarray:
    return is_leaf_colour_v3(balance(rgb, white_gains(rgb)))


def cover_v3(rgb: np.ndarray, boxes: dict[int, dict]) -> dict[int, float]:
    """Rules v3 leaf cover of one still: v3's mask, then v2's blobs and attribution (`cover_by_pod`), unrounded."""
    height, width = rgb.shape[:2]
    return cover_by_pod(v3_mask(rgb), pixel_pods(boxes, width, height))


def rule_class_v3(cover: float | None) -> str | None:
    if cover is None:
        return None
    if cover <= V3_EMPTY_COVER:
        return "empty"
    if cover < V3_SPROUTED_COVER:
        return "sprouted"
    return "ready" if cover >= V3_READY_COVER else "growing"


def _ts(t: str) -> datetime:
    return datetime.fromisoformat(t.replace("Z", "+00:00"))


def smooth_v3(ts: list[str], covers: list[float | None]) -> list[float | None]:
    """Each still's cover as the median of the pod's lit-still covers in the V3_WINDOW ending at it (oldest first in, None
    where the still has no reading). An even count takes the mean of the middle two."""
    times = [_ts(t) for t in ts]
    out: list[float | None] = []
    start = 0
    for i, c in enumerate(covers):
        while times[i] - times[start] >= V3_WINDOW:
            start += 1
        window = [v for v in covers[start:i + 1] if v is not None]
        out.append(None if c is None or not window else float(np.median(window)))
    return out
