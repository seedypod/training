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
from seedypod_training.evaluate import rule_class
from seedypod_training.preprocess import Rect, box_to_rect
from seedypod_training.regions import camera_slots
from seedypod_training.weak_labels import DARK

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
        # Each pod with its leaf cover in the newest lit still of its camera (additive: the export's fields stay).
        "pods": _pod_status(data),
        "growCycles": ex.grow_cycles,
        "deviceAnalyzers": data.device_analyzers,
        "gaps": stills_gaps(data),
        "hours": still_hours(data),
        "lightsOff": lights_off(data),
        "attention": attention(data),
    }


# Overview: what each pod looks like now, and the few things worth a look first. Cheap: brightness is cached.

COVER = "exg-otsu"
PLANT_STATES = ("sprouted", "growing", "ready", "unhealthy")


def _ts(t: str) -> datetime:
    return datetime.fromisoformat(t.replace("Z", "+00:00"))


def _lit(data: Loaded, cap: dict) -> bool | None:
    """None when there's no photo here to tell."""
    path = data.export.image_path(cap)
    return None if path is None else images.brightness(path) >= DARK


def stills_gaps(data: Loaded) -> list[list[str]]:
    """[start, end] of every stretch with no still from either camera: the unit wasn't capturing."""
    from .timeline import GAP_HOURS

    ts = sorted(c["ts"] for c in data.export.captures)
    return [[a, b] for a, b in zip(ts, ts[1:], strict=False) if (_ts(b) - _ts(a)).total_seconds() > GAP_HOURS * 3600]


CAMERAS = ("upper", "lower")


def still_hours(data: Loaded) -> list[dict]:
    """Every local day of the export, per camera, as 24 hourly slots of [lit, dark, no photo here] still counts. A slot
    is None outside the export: before its first still, or not over when it was exported."""
    caps = data.export.captures
    if not caps:
        return []
    first = min(_ts(c["ts"]) for c in caps).astimezone(data.tz).replace(minute=0, second=0, microsecond=0)
    window = data.export.manifest.get("window") or {}
    end = _ts(window["to"]) if window.get("to") else max(_ts(c["ts"]) for c in caps)
    counts: dict[tuple[str, str, int], list[int]] = defaultdict(lambda: [0, 0, 0])
    for c in caps:
        t = _ts(c["ts"]).astimezone(data.tz)
        lit = _lit(data, c)
        counts[(t.date().isoformat(), c["camera"], t.hour)][0 if lit else 2 if lit is None else 1] += 1
    out = []
    for d in _days(first.date().isoformat(), max(end.astimezone(data.tz).date().isoformat(), *(k[0] for k in counts))):
        day = date.fromisoformat(d)
        row: dict = {"day": d}
        for camera in CAMERAS:
            slots = []
            for h in range(24):
                start = datetime(day.year, day.month, day.day, h, tzinfo=data.tz)
                hit = counts.get((d, camera, h))
                slots.append(hit if hit else [0, 0, 0] if first <= start and start + timedelta(hours=1) <= end else None)
            row[camera] = slots
        out.append(row)
    return out


def lights_off(data: Loaded) -> list[list[str]]:
    """[start, end] of every stretch the lights were off, read from the stills: a capture round (stills within 10
    minutes) where every photo is dark. Each edge falls halfway to the next lit round, or half an hour out when that
    round is unread or past a gap."""
    from .timeline import GAP_HOURS

    rounds: list[tuple[datetime, list[bool | None]]] = []
    for c in sorted(data.export.captures, key=lambda c: c["ts"]):
        t = _ts(c["ts"])
        if rounds and (t - rounds[-1][0]).total_seconds() <= 600:
            rounds[-1][1].append(_lit(data, c))
        else:
            rounds.append((t, [_lit(data, c)]))
    # True when the lights were off, False when on, None when no photo here says.
    state = [None if all(v is None for v in lit) else not any(lit) for _, lit in rounds]
    half = timedelta(minutes=30)

    def edge(i: int, j: int) -> datetime:
        """Where dark round i meets its neighbour j (i ± 1)."""
        t = rounds[i][0]
        if 0 <= j < len(rounds) and state[j] is False and abs((rounds[j][0] - t).total_seconds()) <= GAP_HOURS * 3600:
            return t + (rounds[j][0] - t) / 2
        return t + (half if j > i else -half)

    iso = lambda t: t.astimezone(ZoneInfo("UTC")).isoformat().replace("+00:00", "Z")  # noqa: E731
    out, i = [], 0
    while i < len(rounds):
        if state[i] is not True:
            i += 1
            continue
        j = i
        while j + 1 < len(rounds) and state[j + 1] is True and (rounds[j + 1][0] - rounds[j][0]).total_seconds() <= GAP_HOURS * 3600:
            j += 1
        out.append([iso(edge(i, i - 1)), iso(edge(j, j + 1))])
        i = j + 1
    return out


def _pod_status(data: Loaded) -> list[dict]:
    newest: dict[str, dict] = {}
    for camera in ("upper", "lower"):
        for c in sorted((c for c in data.export.captures if c["camera"] == camera), key=lambda c: c["ts"], reverse=True):
            if _lit(data, c):
                newest[camera] = c
                break
    pods = {p["slot"]: p for p in data.export.pods}
    out = []
    for slot in range(1, 31):
        cap = newest.get("upper" if slot <= 15 else "lower")
        cover = data.export.cover.get((cap["id"], slot), {}).get(COVER) if cap else None
        out.append({**pods.get(slot, {"slot": slot, "plant": None, "plantedAt": None, "status": None}),
                    "cover": cover, "coverState": rule_class(cover), "coverAt": cap["ts"] if cap else None,
                    "coverStill": cap["id"] if cap else None})
    return out


def sowing_conflict(row: dict) -> str | None:
    """Why a human label can't be right given when the pod was sown, or None. Loose on purpose: seeds sprout late."""
    label, days = row.get("label"), row.get("daysSinceSowing")
    if label in PLANT_STATES and not row.get("plantedAt"):
        return f"{label} on a pod with no sowing record"
    if label in PLANT_STATES and days is not None and days < 0:
        return f"{label} before it was sown"
    if label in ("growing", "ready") and days is not None and days <= 3:
        return f"{label} {days} days after sowing"
    if label == "seeded" and days is not None and days > 21:
        return f"still seeded {days} days after sowing"
    return None


def attention(data: Loaded) -> list[dict]:
    """Findings for the Overview strip, most serious first. Each names the page to open."""
    out: list[dict] = []
    unit = POD_STATE if POD_STATE in data.device_analyzers else (data.device_analyzers or [None])[0]
    if unit:
        grown = [k for k, r in data.labels.items() if r["label"] in PLANT_STATES and unit in data.device.get(k, {})]
        missed = [k for k in grown if data.device[k][unit]["state"] == "empty"]
        if len(missed) >= 3 and len(missed) >= 0.3 * len(grown):
            out.append({"kind": "unit-misses-growth", "tone": "bad", "page": "evaluate",
                        "title": f"The unit misses growth: {unit} called {len(missed)} of {len(grown)} labelled plants empty",
                        "detail": "Pods you labelled sprouted or growing that the unit's pod-state read as empty."})
    conflicts = [r for r in data.export.labels if sowing_conflict(r)]
    if conflicts:
        top = Counter(r["label"] for r in conflicts).most_common(1)[0][0]
        out.append({"kind": "labels-contradict-sowing", "tone": "warn", "page": "labels", "params": {"conflict": 1},
                    "title": f"{len(conflicts)} {'label contradicts' if len(conflicts) == 1 else 'labels contradict'} sowing",
                    "detail": f"Mostly {sowing_conflict(next(r for r in conflicts if r['label'] == top))}."})
    # A camera whose recent stills are mostly dark while the other's are lit: covered, unplugged or misaimed.
    recent = {}
    for cam in ("upper", "lower"):
        last = sorted((c for c in data.export.captures if c["camera"] == cam), key=lambda c: c["ts"])[-24:]
        recent[cam] = [b for b in (_lit(data, c) for c in last) if b is not None]
    share = {cam: sum(v) / len(v) for cam, v in recent.items() if len(v) >= 6}
    for cam, other in (("upper", "lower"), ("lower", "upper")):
        if cam in share and other in share and share[cam] < 0.25 and share[other] >= 0.5:
            out.append({"kind": "camera-dark", "tone": "warn", "page": "captures", "params": {"camera": cam},
                        "title": f"{cam.capitalize()} camera dark",
                        "detail": f"{sum(recent[cam])} of its last {len(recent[cam])} stills are lit, "
                                  f"against {sum(recent[other])} of {len(recent[other])} on the {other} camera."})
    gaps = stills_gaps(data)
    if gaps:
        a, b = max(gaps, key=lambda g: _ts(g[1]) - _ts(g[0]))
        hours = round((_ts(b) - _ts(a)).total_seconds() / 3600)
        start, end = _ts(a).astimezone(data.tz), _ts(b).astimezone(data.tz)
        if hours >= 6:
            more = f" ({len(gaps) - 1} shorter {'gap' if len(gaps) == 2 else 'gaps'} too)" if len(gaps) > 1 else ""
            out.append({"kind": "no-stills", "tone": "warn", "page": "telemetry", "params": {"range": "30d"},
                        "title": f"No stills for {hours} h from {start:%b} {start.day}",
                        "detail": f"No photos from {start:%b} {start.day} {start:%H:%M} to {end:%b} {end.day} {end:%H:%M}{more}."})
    return out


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
            # What leaf cover alone says (the timeline's rules lane), so the viewer can colour cover by it.
            "rules": rule_class(max(cover.values())) if (cover := data.export.cover.get((cid, slot))) else None,
            "device": data.device.get((cid, slot), {}),
            "pod": pods.get(slot),
        })
    same = sorted((c for c in data.export.captures if c["camera"] == cap["camera"]), key=lambda c: c["ts"])
    i = next(k for k, c in enumerate(same) if c["id"] == cid)
    return {"capture": cap, "photo": path is not None, "file": path.name if path else None, "width": width, "height": height,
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
    # `sowingConflict` is added for the Labels page; the export's own fields are unchanged.
    return [{**r, "sowingConflict": sowing_conflict(r)} for r in load(name).export.labels]


_telemetry: dict[tuple[str, str | None], tuple[float, dict]] = {}
# The pump draws about 0.9 A running and reads 0 A off (a stray 0.2-0.6 A while it spins up), so anything above this is on.
PUMP_ON_A = 0.1


def telemetry(name: str, points: int = 260, since: str | None = None) -> dict:
    """Each sensor's readings from `since` (ISO time; every reading when None), in at most `points` equal time buckets
    of [t, mean, min, max, readings]. `pump_on` is derived: 1 for each `pump_a` reading above PUMP_ON_A, else 0, so a
    bucket's mean is the pump's duty cycle."""
    path = export_root(name) / "telemetry.jsonl"
    if not path.exists():
        return {}
    start = _ts(since).timestamp() if since else None
    stamp = path.stat().st_mtime
    hit = _telemetry.get((name, since))
    if hit and hit[0] == stamp:
        return hit[1]
    series: dict[str, list[tuple[float, float]]] = defaultdict(list)
    for r in _jsonl(path):
        if isinstance(r.get("value"), int | float):
            t = _ts(r["ts"]).timestamp()
            if start is None or t >= start:
                series[r["sensor"]].append((t, float(r["value"])))
                if r["sensor"] == "pump_a":
                    series["pump_on"].append((t, float(r["value"] > PUMP_ON_A)))
    out = {}
    for sensor, rows in series.items():
        rows.sort()
        t0, t1 = rows[0][0], rows[-1][0]
        width = max((t1 - t0) / points, 1.0)
        buckets: dict[int, list[float]] = defaultdict(list)
        for t, v in rows:
            buckets[min(int((t - t0) / width), points - 1)].append(v)  # the newest reading joins the last bucket
        out[sensor] = {"n": len(rows), "bucket": round(width),
                       "points": [[round(t0 + (b + 0.5) * width), round(sum(v) / len(v), 4), min(v), max(v), len(v)]
                                  for b, v in sorted(buckets.items())]}
    # Each range is its own entry; a few ranges per export, so a small cap is plenty.
    if len(_telemetry) > 16:
        _telemetry.clear()
    _telemetry[(name, since)] = (stamp, out)
    return out
