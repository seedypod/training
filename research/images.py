"""Photos for the views: thumbnails, pod crops and brightness, cached under `data/cache/`."""

from __future__ import annotations

import hashlib
import io
import json
import threading
from pathlib import Path

import numpy as np
from PIL import Image

from seedypod_training.preprocess import Rect, crop_window

from . import config

_bright: dict[str, float] | None = None
_bright_lock = threading.Lock()


def _key(path: Path) -> str:
    st = path.stat()
    return f"{path.name}:{st.st_size}:{int(st.st_mtime)}"


def brightness(path: Path) -> float:
    """Mean of R, G and B, 0-1, as training's dark-still check reads it; decoded at 1/8 scale, which barely moves the mean."""
    global _bright
    file = config.CACHE / "brightness.json"
    with _bright_lock:
        if _bright is None:
            _bright = json.loads(file.read_text()) if file.exists() else {}
        key = _key(path)
        if key in _bright:
            return _bright[key]
    with Image.open(path) as im:
        im.draft("RGB", (im.width // 8, im.height // 8))
        value = round(float(np.asarray(im.convert("RGB")).mean() / 255), 4)
    with _bright_lock:
        _bright[key] = value
        if len(_bright) % 50 == 0:
            flush()
    return value


def flush() -> None:
    if _bright is not None:
        config.CACHE.mkdir(parents=True, exist_ok=True)
        (config.CACHE / "brightness.json").write_text(json.dumps(_bright))


def size(path: Path) -> tuple[int, int]:
    with Image.open(path) as im:
        return im.size


def _cached(name: str, make) -> bytes:
    file = config.CACHE / "img" / name
    if file.exists():
        return file.read_bytes()
    data = make()
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_bytes(data)
    return data


def _jpeg(im: Image.Image, quality: int = 85) -> bytes:
    buf = io.BytesIO()
    im.convert("RGB").save(buf, "JPEG", quality=quality)
    return buf.getvalue()


def thumb(path: Path, width: int) -> bytes:
    """The still scaled to `width` pixels across; 0 is the original."""
    if width <= 0:
        return path.read_bytes()

    def make() -> bytes:
        with Image.open(path) as im:
            im.draft("RGB", (width, width))
            im = im.convert("RGB")
            im.thumbnail((width, width * im.height // im.width), Image.Resampling.LANCZOS)
            return _jpeg(im)

    return _cached(f"{hashlib.sha1(_key(path).encode()).hexdigest()[:16]}-w{width}.jpg", make)


def crop(path: Path, rect: Rect, side: int) -> bytes:
    """A pod's crop window (the pixels the model reads, before shrinking to 64x64), fitted inside `side` x `side`."""
    tag = f"{_key(path)}:{rect.x:.2f},{rect.y:.2f},{rect.w:.2f},{rect.h:.2f}:{side}"

    def make() -> bytes:
        with Image.open(path) as im:
            x0, y0, x1, y1 = crop_window(rect, im.width, im.height)
            c = im.convert("RGB").crop((x0, y0, x1, y1))
            scale = side / max(c.width, c.height)
            c = c.resize((max(1, round(c.width * scale)), max(1, round(c.height * scale))), Image.Resampling.LANCZOS)
            return _jpeg(c, 90)

    return _cached(f"{hashlib.sha1(tag.encode()).hexdigest()[:20]}.jpg", make)
