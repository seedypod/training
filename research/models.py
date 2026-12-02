"""Weights files Research can run: every training run's `pod-state.json`, plus files imported into `data/models/`.

A model's id is the first 12 hex digits of its SHA-256, as on the unit (`GET /api/models`), so the same file
has the same id in both places.
"""

from __future__ import annotations

import hashlib
import json
import threading
import urllib.request
from pathlib import Path

import numpy as np

from seedypod_training.model import from_file, logits_hwc
from seedypod_training.preprocess import ModelInput, crop_input
from seedypod_training.regions import camera_slots

from . import config, store

SHIPPED_URL = "https://raw.githubusercontent.com/seedypod/core/dev/models/pod-state.json"
MAX_BYTES = 2_000_000  # core refuses larger uploads

_lock = threading.Lock()
_meta: dict[Path, tuple[float, dict]] = {}
_loaded: dict[str, tuple[object, ModelInput, dict]] = {}


def _files() -> list[tuple[Path, str, str | None]]:
    """(path, source, job id) for every weights file on disk."""
    out: list[tuple[Path, str, str | None]] = []
    if config.JOBS.exists():
        out += [(p, "run", p.parent.name) for p in sorted(config.JOBS.glob("*/pod-state.json"))]
    if config.MODELS.exists():
        out += [(p, "imported", None) for p in sorted(config.MODELS.glob("*.json"))]
    return out


def _describe(path: Path, source: str, job: str | None) -> dict | None:
    stamp = path.stat().st_mtime
    hit = _meta.get(path)
    if hit and hit[0] == stamp:
        return hit[1]
    raw = path.read_bytes()
    try:
        doc = json.loads(raw)
    except ValueError:
        return None
    sha = hashlib.sha256(raw).hexdigest()
    # Where an import came from: core's shipped model (saved as `core-…`, or the same bytes as a sibling core
    # checkout's) or any other file.
    origin = "run" if source == "run" else "core" if path.name.startswith("core-") or sha == _shipped_sha() else "file"
    meta = {"id": sha[:12], "sha256": sha, "source": source, "origin": origin, "job": job, "file": path.name, "bytes": len(raw),
            "analyzer": doc.get("analyzer"), "version": doc.get("version"), "revision": doc.get("revision"),
            "classes": doc.get("classes"), "trainedAt": doc.get("trainedAt"), "notes": doc.get("notes"),
            "minBrightness": doc.get("minBrightness"), "training": doc.get("training"),
            "layers": [layer.get("out") for layer in doc.get("layers", []) if layer.get("type") == "conv3x3"]}
    _meta[path] = (stamp, meta)
    return meta


def list_models() -> list[dict]:
    with _lock:
        seen, out = set(), []
        for path, source, job in _files():
            m = _describe(path, source, job)
            if m and m["id"] not in seen:
                seen.add(m["id"])
                out.append(m)
    return sorted(out, key=lambda m: m.get("trainedAt") or "", reverse=True)


def path_of(model_id: str) -> Path:
    for path, source, job in _files():
        m = _describe(path, source, job)
        if m and m["id"] == model_id:
            return path
    raise KeyError(model_id)


def load(model_id: str):
    with _lock:
        if model_id not in _loaded:
            doc = json.loads(path_of(model_id).read_text())
            model, inp = from_file(doc)
            model.eval()
            _loaded[model_id] = (model, inp, doc)
        return _loaded[model_id]


def _shipped_sha() -> str | None:
    local = config.ROOT.parent / "core" / "models" / "pod-state.json"
    return hashlib.sha256(local.read_bytes()).hexdigest() if local.is_file() else None


def save_import(raw: bytes, prefix: str = "") -> dict:
    """Keep a weights file under `data/models/` after checking it loads."""
    if len(raw) > MAX_BYTES:
        raise ValueError(f"{len(raw)} bytes; core takes 2 MB at most")
    doc = json.loads(raw)
    from_file(doc)
    sha = hashlib.sha256(raw).hexdigest()
    config.MODELS.mkdir(parents=True, exist_ok=True)
    safe = "".join(ch if ch.isalnum() or ch in "-_." else "-" for ch in str(doc.get("revision") or "model"))
    (config.MODELS / f"{prefix}{safe}-{sha[:12]}.json").write_bytes(raw)
    return next(m for m in list_models() if m["id"] == sha[:12])


def import_shipped() -> dict:
    """Core's shipped model: from a sibling core checkout when there is one, else from GitHub."""
    local = config.ROOT.parent / "core" / "models" / "pod-state.json"
    if local.exists():
        return save_import(local.read_bytes(), "core-")
    with urllib.request.urlopen(SHIPPED_URL, timeout=60) as r:  # noqa: S310
        return save_import(r.read(), "core-")


def delete_import(model_id: str) -> None:
    path = path_of(model_id)
    if path.parent != config.MODELS:
        raise PermissionError("a training run's model goes with its run")
    path.unlink()
    with _lock:
        _loaded.pop(model_id, None)


def softmax(logits: np.ndarray) -> np.ndarray:
    e = np.exp(logits - logits.max(axis=-1, keepdims=True))
    return e / e.sum(axis=-1, keepdims=True)


def predict_capture(export_name: str, cid: str, model_ids: list[str]) -> dict:
    """Each model's reading of every pod in one still, as core would run it (dark stills skipped)."""
    data = store.load(export_name)
    cap = data.capture(cid)
    rgb = data.export.image(cap)
    if rgb is None:
        raise FileNotFoundError(cid)
    height, width = rgb.shape[:2]
    bright = float(rgb.mean() / 255)
    slots = camera_slots(cap["camera"])
    out = {}
    for mid in model_ids:
        model, inp, doc = load(mid)
        if doc.get("minBrightness") is not None and bright < doc["minBrightness"]:
            out[mid] = {"dark": True}
            continue
        x = np.stack([crop_input(rgb, data.rect(cap, s, width, height), inp) for s in slots])
        probs = softmax(logits_hwc(model, x))
        classes = doc["classes"]
        out[mid] = {"slots": {s: {"state": classes[int(p.argmax())], "confidence": round(float(p.max()), 4),
                                  "probabilities": {c: round(float(v), 4) for c, v in zip(classes, p, strict=True)}}
                              for s, p in zip(slots, probs, strict=True)}}
    return out
