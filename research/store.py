"""Unpacked dataset exports under `data/exports/<name>/`, loaded once and indexed for the views."""

from __future__ import annotations

import json
import shutil
import threading
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from seedypod_training.dataset import Export, _jsonl
from seedypod_training.preprocess import Rect, box_to_rect
from seedypod_training.regions import camera_slots

from . import config, images

POD_STATE = "pod-state"


def export_names() -> list[str]:
    if not config.EXPORTS.exists():
        return []
    return sorted((p.name for p in config.EXPORTS.iterdir() if (p / "manifest.json").exists()), reverse=True)


def export_root(name: str) -> Path:
    """The folder for `name`, refusing anything that isn't one of the listed exports."""
    if name not in export_names():
        raise KeyError(name)
    return config.EXPORTS / name


def delete(name: str) -> None:
    shutil.rmtree(export_root(name))
    _cache.pop(name, None)


@dataclass
class Loaded:
    name: str
    export: Export
    tz: ZoneInfo
    captures: dict[str, dict]
    labels: dict[tuple[str, int], dict]
    # (captureId, slot) -> {"<analyzer>@<version>": {state, confidence, probabilities, revision}}, newest version per analyser
    device: dict[tuple[str, int], dict[str, dict]]
    device_analyzers: list[str]

    def capture(self, cid: str) -> dict:
        return self.captures[cid]

    def image_path(self, cid: str) -> Path | None:
        return self.export.image_path(self.captures[cid])

    def rect(self, cap: dict, slot: int, width: int, height: int) -> Rect:
        """A pod's crop, the same way training takes it: the label's own box when labelled, else the export's."""
        row = self.labels.get((cap["id"], slot))
        if row:
            return self.export.label_rect(row, width, height)
        return box_to_rect(self.export.regions[cap["camera"]][slot], width, height)

    def day(self, ts: str) -> str:
        return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(self.tz).date().isoformat()


_cache: dict[str, tuple[float, Loaded]] = {}
_lock = threading.Lock()


def load(name: str) -> Loaded:
    root = export_root(name)
    stamp = (root / "manifest.json").stat().st_mtime
    with _lock:
        hit = _cache.get(name)
        if hit and hit[0] == stamp:
            return hit[1]
        export = Export.load(root, images=config.images_dir())
        device: dict[tuple[str, int], dict[str, dict]] = defaultdict(dict)
        newest: dict[tuple[str, int, str], int] = {}
        for r in _jsonl(root / "analyses.jsonl"):
            if r.get("metric") != "pod_state" or not str(r.get("analyzer", "")).startswith(POD_STATE):
                continue
            key = (r["captureId"], r["slot"], r["analyzer"])
            if r["version"] < newest.get(key, 0):
                continue
            newest[key] = r["version"]
            d = r.get("detail") or {}
            device[(r["captureId"], r["slot"])][r["analyzer"]] = {
                "version": r["version"], "state": d.get("state"), "confidence": d.get("confidence"),
                "probabilities": d.get("probabilities"), "revision": d.get("revision")}
        tz = ZoneInfo(export.manifest.get("unit", {}).get("timezone") or "UTC")
        loaded = Loaded(name, export, tz, {c["id"]: c for c in export.captures},
                        {(r["captureId"], r["slot"]): r for r in export.labels}, dict(device),
                        sorted({a for _, _, a in newest}))
        _cache[name] = (stamp, loaded)
        return loaded


def summary(name: str) -> dict:
    """What the export list shows: cheap, from the manifest and the photo folder."""
    root = export_root(name)
    m = json.loads((root / "manifest.json").read_text())
    ids = [json.loads(line)["id"] for line in (root / "captures.jsonl").read_text().splitlines() if line.strip()]
    local = config.images_dir()
    have = sum(1 for i in ids if (root / "images" / f"{i}.jpg").exists() or (local / f"{i}.jpg").exists())
    return {"name": name, "exportedAt": m.get("exportedAt"), "window": m.get("window"), "unit": m.get("unit"),
            "core": m.get("core"), "counts": m.get("counts", {}), "captures": len(ids), "photos": have,
            "bytes": sum(p.stat().st_size for p in root.iterdir() if p.is_file())}


def overview(name: str) -> dict:
    data = load(name)
    ex = data.export
    per_day: dict[str, Counter] = defaultdict(Counter)
    for c in ex.captures:
        per_day[data.day(c["ts"])][c["camera"]] += 1
    labels = Counter(r["label"] for r in ex.labels)
    sources = Counter(r.get("source") or "unknown" for r in ex.labels)
    return {
        **summary(name),
        "manifest": ex.manifest,
        # Every day in the span, zero where the unit took nothing, so an outage shows instead of closing up.
        "perDay": [{"day": d, **per_day[d]} for d in _days(min(per_day), max(per_day))] if per_day else [],
        "labels": dict(labels),
        "labelSources": dict(sources),
        "pods": ex.pods,
        "growCycles": ex.grow_cycles,
        "deviceAnalyzers": data.device_analyzers,
    }


def _days(first: str, last: str) -> list[str]:
    d, end, out = date.fromisoformat(first), date.fromisoformat(last), []
    while d <= end:
        out.append(d.isoformat())
        d += timedelta(days=1)
    return out


def captures(name: str) -> list[dict]:
    data = load(name)
    out = []
    for c in sorted(data.export.captures, key=lambda c: c["ts"]):
        path = data.export.image_path(c)
        out.append({"id": c["id"], "camera": c["camera"], "ts": c["ts"], "day": data.day(c["ts"]),
                    "photo": path is not None, "brightness": images.brightness(path) if path else None,
                    "labels": sum(1 for s in camera_slots(c["camera"]) if (c["id"], s) in data.labels)})
    return out


def capture_detail(name: str, cid: str) -> dict:
    data = load(name)
    cap = data.capture(cid)
    path = data.image_path(cid)
    width, height = images.size(path) if path else (1280, 960)
    pods = {p["slot"]: p for p in data.export.pods}
    slots = []
    for slot in camera_slots(cap["camera"]):
        r = data.rect(cap, slot, width, height)
        slots.append({
            "slot": slot,
            "box": {"x": r.x / width, "y": r.y / height, "w": r.w / width, "h": r.h / height},
            "label": data.labels.get((cid, slot)),
            "cover": data.export.cover.get((cid, slot), {}),
            "device": data.device.get((cid, slot), {}),
            "pod": pods.get(slot),
        })
    same = sorted((c for c in data.export.captures if c["camera"] == cap["camera"]), key=lambda c: c["ts"])
    i = next(k for k, c in enumerate(same) if c["id"] == cid)
    return {"capture": cap, "photo": path is not None, "width": width, "height": height,
            "brightness": images.brightness(path) if path else None, "slots": slots,
            "prev": same[i - 1]["id"] if i > 0 else None, "next": same[i + 1]["id"] if i + 1 < len(same) else None}


def slot_series(name: str, slot: int) -> list[dict]:
    """One pod across every still of its camera, oldest first."""
    data = load(name)
    camera = "upper" if slot <= 15 else "lower"
    out = []
    for c in sorted(data.export.captures, key=lambda c: c["ts"]):
        if c["camera"] != camera:
            continue
        path = data.export.image_path(c)
        out.append({"id": c["id"], "ts": c["ts"], "photo": path is not None,
                    "brightness": images.brightness(path) if path else None,
                    "cover": data.export.cover.get((c["id"], slot), {}),
                    "device": data.device.get((c["id"], slot), {}),
                    "label": (data.labels.get((c["id"], slot)) or {}).get("label")})
    return out


def labels(name: str) -> list[dict]:
    return load(name).export.labels


_telemetry: dict[str, tuple[float, dict]] = {}


def telemetry(name: str, points: int = 600) -> dict:
    """Each sensor's readings, averaged into at most `points` equal time buckets."""
    path = export_root(name) / "telemetry.jsonl"
    if not path.exists():
        return {}
    stamp = path.stat().st_mtime
    hit = _telemetry.get(name)
    if hit and hit[0] == stamp:
        return hit[1]
    series: dict[str, list[tuple[float, float]]] = defaultdict(list)
    for r in _jsonl(path):
        if isinstance(r.get("value"), int | float):
            series[r["sensor"]].append((datetime.fromisoformat(r["ts"].replace("Z", "+00:00")).timestamp(), float(r["value"])))
    out = {}
    for sensor, rows in series.items():
        rows.sort()
        t0, t1 = rows[0][0], rows[-1][0]
        width = max((t1 - t0) / points, 1.0)
        buckets: dict[int, list[float]] = defaultdict(list)
        for t, v in rows:
            buckets[int((t - t0) / width)].append(v)
        out[sensor] = {"n": len(rows), "points": [[round(t0 + (b + 0.5) * width), round(sum(v) / len(v), 4), min(v), max(v)]
                                                  for b, v in sorted(buckets.items())]}
    _telemetry[name] = (stamp, out)
    return out
