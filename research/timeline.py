"""Every reader's call on every pod over time: human labels, the unit's pod-state analysers, local models, the rules.

Local models run once per (export, model, camera) over every lit still and are cached under `data/cache/preds/`; rules
v3's leaf cover (seedypod_training/cover.py) likewise under `data/cache/cover-v3/`.
"""

from __future__ import annotations

import json
import threading
from datetime import datetime

import numpy as np

from seedypod_training import cover
from seedypod_training.dataset import LABEL_CLASS
from seedypod_training.evaluate import rule_class
from seedypod_training.model import CLASSES, logits_hwc
from seedypod_training.preprocess import Rect, crop_input, crop_window
from seedypod_training.regions import camera_slots
from seedypod_training.weak_labels import DARK

from . import config, images, labels, models, store

_lock = threading.Lock()
# The unit captures about hourly; longer than this without any still (lit or dark) means it wasn't capturing.
GAP_HOURS = 3


def gaps(data: store.Loaded, camera: str) -> list[list[str]]:
    """[start, end] of every stretch the camera took no still at all: an outage, not a night."""
    ts = sorted(c["ts"] for c in data.export.captures if c["camera"] == camera)
    parse = lambda t: datetime.fromisoformat(t.replace("Z", "+00:00"))  # noqa: E731
    return [[a, b] for a, b in zip(ts, ts[1:], strict=False) if (parse(b) - parse(a)).total_seconds() > GAP_HOURS * 3600]


def lit(data: store.Loaded, camera: str) -> list[dict]:
    """The camera's stills with a photo here and the light on, oldest first."""
    out = []
    for c in sorted(data.export.captures, key=lambda c: c["ts"]):
        if c["camera"] != camera:
            continue
        path = data.export.image_path(c)
        if path is not None and images.brightness(path) >= DARK:
            out.append(c)
    return out


def model_probs(name: str, model_id: str, camera: str) -> dict[str, list[list[float]] | None]:
    """captureId -> one probability list per pod of the camera (slot order), or None when the model skips the still."""
    file = config.CACHE / "preds" / f"{name}--{model_id}--{camera}.json"
    with _lock:
        if file.exists():
            return json.loads(file.read_text())
        data = store.load(name)
        model, inp, doc = models.load(model_id)
        floor = doc.get("minBrightness")
        out: dict[str, list[list[float]] | None] = {}
        for cap in lit(data, camera):
            rgb = data.export.image(cap)
            height, width = rgb.shape[:2]
            if floor is not None and rgb.mean() / 255 < floor:
                out[cap["id"]] = None
                continue
            x = []
            for slot in camera_slots(camera):
                x0, y0, x1, y1 = crop_window(data.rect(cap, slot, width, height), width, height)
                window = rgb[y0:y1, x0:x1]
                x.append(crop_input(window, Rect(0, 0, x1 - x0, y1 - y0), inp))
            out[cap["id"]] = [[round(float(v), 4) for v in p] for p in models.softmax(logits_hwc(model, np.stack(x)))]
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(json.dumps(out, separators=(",", ":")))
        return out


# Bump when cover.cover_v3 changes, so cached readings from the old algorithm aren't mixed in.
COVER_V3 = "v3a"


def cover_v3(name: str, camera: str) -> dict[str, list[float]]:
    """captureId -> rules v3 leaf cover of each pod of the camera (slot order), unsmoothed, for every lit still with a
    photo here. Cached; stills that gained a photo since are added on the next call."""
    file = config.CACHE / "cover-v3" / f"{name}--{camera}--{COVER_V3}.json"
    with _lock:
        out: dict[str, list[float]] = json.loads(file.read_text()) if file.exists() else {}
        data = store.load(name)
        todo = [c for c in lit(data, camera) if c["id"] not in out]
        if todo:
            boxes = {s: data.export.regions[camera][s] for s in camera_slots(camera)}
            for cap in todo:
                c = cover.cover_v3(data.export.image(cap), boxes)
                out[cap["id"]] = [round(c[s], 5) for s in camera_slots(camera)]
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(json.dumps(out, separators=(",", ":")))
        return out


def rules_v3(name: str, camera: str) -> dict[str, dict[int, float | None]]:
    """captureId -> {slot: the cover rules v3 calls on}: the median of the pod's lit stills over the 24 hours to this one."""
    caps = lit(store.load(name), camera)
    raw = cover_v3(name, camera)
    out: dict[str, dict[int, float | None]] = {c["id"]: {} for c in caps}
    for i, slot in enumerate(camera_slots(camera)):
        smoothed = cover.smooth_v3([c["ts"] for c in caps], [raw[c["id"]][i] if c["id"] in raw else None for c in caps])
        for cap, v in zip(caps, smoothed, strict=True):
            out[cap["id"]][slot] = None if v is None else round(v, 5)
    return out


def device_revisions(data: store.Loaded) -> dict[str, list[str]]:
    """Each unit pod-state analyser's model revisions in the export: a local model with one of these is the unit's own."""
    out: dict[str, set[str]] = {}
    for readings in data.device.values():
        for a, d in readings.items():
            if d.get("revision"):
                out.setdefault(a, set()).add(d["revision"])
    return {a: sorted(v) for a, v in out.items()}


def _cell(state: str | None, conf: float | None = None, plant: float | None = None) -> list | None:
    """[class index, confidence, chance of a plant (1 - P(empty))]; None when the reader said nothing."""
    if state is None:
        return None
    idx = CLASSES.index(LABEL_CLASS.get(state, state)) if LABEL_CLASS.get(state, state) in CLASSES else None
    if idx is None:
        return None
    return [idx, None if conf is None else round(conf, 3), None if plant is None else round(plant, 3)]


def timeline(name: str, model_ids: list[str], slots: list[int] | None = None) -> dict:
    data = store.load(name)
    meta = {m["id"]: m for m in models.list_models()}
    readers = [{"key": "label", "label": "Human label"}]
    kept = {(r["captureId"], r["slot"]): r["label"] for r in labels.verified()}
    if kept:
        readers.append({"key": "verified", "label": "Verified here"})
    revisions = device_revisions(data)
    readers += [{"key": f"device:{a}", "label": f"Unit {a}", "revisions": revisions.get(a, [])} for a in data.device_analyzers]
    readers += [{"key": f"model:{m}", "label": f"{meta[m]['revision']} v{meta[m]['version']}"} for m in model_ids]
    readers.append({"key": "rules", "label": "Leaf cover rules"})
    readers.append({"key": "rules-v3", "label": "Leaf cover rules v3"})
    cameras, out_slots = {}, {}
    # Still indices a human called `seeded`: the cells read empty (as training does); this keeps the ring for display.
    seeded: dict[str, dict[str, list[int]]] = {}
    wanted = slots or list(range(1, 31))
    for camera in ("upper", "lower"):
        mine = [s for s in wanted if s in camera_slots(camera)]
        if not mine:
            continue
        caps = lit(data, camera)
        cameras[camera] = {"ids": [c["id"] for c in caps], "ts": [c["ts"] for c in caps], "gaps": gaps(data, camera)}
        probs = {m: model_probs(name, m, camera) for m in model_ids}
        v3 = rules_v3(name, camera)
        order = camera_slots(camera)
        for slot in mine:
            rows: dict[str, list] = {r["key"]: [] for r in readers}
            rings: dict[str, list[int]] = {}
            for i, cap in enumerate(caps):
                key = (cap["id"], slot)
                label = data.labels.get(key)
                rows["label"].append(_cell(label["label"]) if label else None)
                if label and label["label"] == "seeded":
                    rings.setdefault("label", []).append(i)
                if kept:
                    rows["verified"].append(_cell(kept.get(key)))
                    if kept.get(key) == "seeded":
                        rings.setdefault("verified", []).append(i)
                for a in data.device_analyzers:
                    d = data.device.get(key, {}).get(a)
                    p = (d or {}).get("probabilities") or {}
                    rows[f"device:{a}"].append(_cell(d["state"], d.get("confidence"), 1 - p["empty"] if "empty" in p else None) if d else None)
                for m in model_ids:
                    ps = probs[m].get(cap["id"])
                    if ps is None:
                        rows[f"model:{m}"].append(None)
                        continue
                    p = ps[order.index(slot)]
                    i = int(np.argmax(p))
                    rows[f"model:{m}"].append([i, p[i], round(1 - p[0], 3)])
                unit_cover = data.export.cover.get(key)
                rows["rules"].append(_cell(rule_class(max(unit_cover.values()))) if unit_cover else None)
                rows["rules-v3"].append(_cell(cover.rule_class_v3(v3[cap["id"]][slot])))
            out_slots[str(slot)] = rows
            if rings:
                seeded[str(slot)] = rings
    return {"classes": list(CLASSES), "readers": readers, "cameras": cameras, "slots": out_slots, "seeded": seeded}
