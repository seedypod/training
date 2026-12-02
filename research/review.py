"""Review labels (`#/review`): a labeller's proposals grouped by pod and paged, how far to trust it, and decisions.

Builds on `labels`: candidates, the append-only review log and `score()`. Wherever a proposal meets one of your pod
labels, seeded counts as empty (`LABEL_CLASS`), the way training reads it.
"""

from __future__ import annotations

from collections import Counter
from datetime import date, datetime

from seedypod_training.dataset import LABEL_CLASS
from seedypod_training.model import CLASSES
from seedypod_training.regions import camera_slots

from . import config, labels, models, store, timeline

SURE = 0.7
SAFE = ("empty", "seeded")
VIEWS = ("all", "agree", "disagree", "single")
ACTIONS = ("accept", "set", "cant_tell")


def _cls(label: str | None) -> str | None:
    return LABEL_CLASS.get(label, label) if label else None


def item_id(cid: str, slot: int) -> str:
    return f"{cid}#{slot}"


def parse_id(s: str) -> tuple[str, int]:
    cid, _, slot = str(s).rpartition("#")
    if not cid or not slot.isdigit():
        raise ValueError(f"not a crop id: {s!r}")
    return cid, int(slot)


def _parse(ts: str) -> datetime:
    return datetime.fromisoformat(ts.replace("Z", "+00:00"))


def _local(name: str, camera: str) -> tuple[dict | None, dict | None]:
    """The newest local model and its cached calls on this camera. Never runs it here: Timeline fills the cache."""
    found = models.list_models()
    if not found:
        return None, None
    m = found[0]
    cached = (config.CACHE / "preds" / f"{name}--{m['id']}--{camera}.json").exists()
    return m, timeline.model_probs(name, m["id"], camera) if cached else None


def _rows(name: str, labeller: str, against: str = "") -> tuple[store.Loaded, list[dict], dict | None]:
    """Every proposal of `labeller` on this export's stills, with what the review page shows beside it."""
    data = store.load(name)
    done = labels.reviews()
    second = labels.candidates(against) if against else {}
    pods = {p["slot"]: p for p in data.export.pods}
    analyzer = data.device_analyzers[0] if data.device_analyzers else None
    model, probs = None, {}
    for camera in ("upper", "lower"):
        model, probs[camera] = _local(name, camera)
    rows = []
    for (cid, slot), c in labels.candidates(labeller).items():
        cap = data.captures.get(cid)
        if cap is None:
            continue
        key = (cid, slot)
        mine = data.labels.get(key)
        pod = pods.get(slot) or {}
        plant = (mine or {}).get("plant") or pod.get("plant")
        sown = (mine or {}).get("plantedAt") or pod.get("plantedAt")
        o = second.get(key)
        dev = data.device.get(key, {}).get(analyzer) if analyzer else None
        local = None
        ps = (probs.get(cap["camera"]) or {}).get(cid)
        if ps:
            p = ps[camera_slots(cap["camera"]).index(slot)]
            i = max(range(len(p)), key=p.__getitem__)
            local = {"state": CLASSES[i], "p": p[i]}
        r = done.get(key)
        rows.append({
            "id": item_id(cid, slot), "captureId": cid, "slot": slot, "camera": cap["camera"], "ts": cap["ts"],
            "plant": plant, "sown": sown,
            "day": (mine or {}).get("daysSinceSowing") if mine and mine.get("daysSinceSowing") is not None
            else (date.fromisoformat(data.day(cap["ts"])) - date.fromisoformat(sown[:10])).days if sown else None,
            "proposal": c["label"], "confidence": c.get("confidence"), "note": c.get("note"),
            "other": {"label": o["label"], "confidence": o.get("confidence"), "note": o.get("note")} if o else None,
            "view": "all" if not against else "single" if o is None else "agree" if o["label"] == c["label"] else "disagree",
            "podLabel": {"state": mine["label"], "at": mine["ts"], "source": mine.get("source")} if mine else None,
            # Only a label on this very crop can contradict it, compared the way training reads both.
            "differs": bool(mine) and c["label"] != labels.UNCLEAR and _cls(c["label"]) != _cls(mine["label"]),
            "unit": {"state": dev["state"], "p": dev.get("confidence")} if dev and dev.get("state") else None,
            "local": local,
            "cover": data.export.cover.get(key, {}).get("exg-otsu"),
            "decision": {"decision": r["decision"], "label": r["label"], "labeller": r.get("labeller"), "at": r["at"],
                         "batch": r.get("batch")} if r else None,
        })
    rows.sort(key=lambda r: (r["slot"], r["ts"]))
    return data, rows, {"id": model["id"], "revision": model["revision"], "version": model["version"],
                        "cached": any(v is not None for v in probs.values())} if model else None


def _safe(r: dict) -> bool:
    """Empty or seeded, sure, and the same as your label on that crop: the suggested bulk accept."""
    return (r["decision"] is None and r["proposal"] in SAFE and (r["confidence"] or 0) >= SURE
            and r["podLabel"] is not None and not r["differs"])


def progress(rows: list[dict]) -> dict:
    """Decisions on these proposals, measured against what the labeller proposed."""
    out = {"total": len(rows), "reviewed": 0, "accepted": 0, "changed": 0, "cantTell": 0}
    for r in rows:
        d = r["decision"]
        if d is None:
            continue
        out["reviewed"] += 1
        out["cantTell" if d["label"] is None else "accepted" if d["label"] == r["proposal"] else "changed"] += 1
    return out


def page(name: str, labeller: str, against: str = "", view: str = "all", status: str = "todo", proposed: str = "",
         differs: bool = False, sure: str = "", start: int = 0, per_page: int = 6, keep: set[str] | None = None) -> dict:
    """`per_page` pods from pod `start` on. `keep` holds crops decided on the page in view, so they stay (faded) until
    the page changes."""
    labels.check_labeller(labeller)
    if against:
        labels.check_labeller(against)
    if view not in VIEWS or (view != "all" and not against):
        raise ValueError(f"view must be one of {', '.join(VIEWS)}, and only 'all' without a second labeller")
    keep = keep or set()
    _, rows, model = _rows(name, labeller, against)
    views = Counter(r["view"] for r in rows)
    views["all"] = len(rows)
    agree = disagree = None
    if against:
        a = [r for r in rows if r["view"] == "agree"]
        todo = [r for r in a if r["decision"] is None]
        open_ = [r for r in todo if r["proposal"] != labels.UNCLEAR]
        agree = {"total": len(a), "todo": len(open_), "reviewed": len(a) - len(todo),
                 "bothUnclear": sum(r["proposal"] == labels.UNCLEAR for r in todo),
                 "byClass": dict(Counter(r["proposal"] for r in open_)),
                 "safe": sum(r["proposal"] in SAFE for r in open_)}
        d = [r for r in rows if r["view"] == "disagree"]
        kinds = Counter((r["proposal"], r["other"]["label"]) for r in d)
        disagree = {"total": len(d), "todo": sum(r["decision"] is None for r in d),
                    "kinds": [{"a": a_, "b": b_, "n": n} for (a_, b_), n in kinds.most_common()]}
    shown = [r for r in rows if view == "all" or r["view"] == view]
    if status in ("todo", "pending"):
        shown = [r for r in shown if r["decision"] is None or r["id"] in keep]
    elif status in ("done", "reviewed"):
        shown = [r for r in shown if r["decision"] is not None]
    counts = dict(Counter(r["proposal"] for r in shown))
    differ_n = sum(r["differs"] for r in shown)
    sure_n = {"hi": sum((r["confidence"] or 0) >= SURE for r in shown)}
    sure_n["lo"] = len(shown) - sure_n["hi"]
    if proposed:
        shown = [r for r in shown if r["proposal"] == proposed]
    if differs:
        shown = [r for r in shown if r["differs"]]
    if sure in ("hi", "lo"):
        shown = [r for r in shown if ((r["confidence"] or 0) >= SURE) == (sure == "hi")]
    by_pod: dict[int, list[dict]] = {}
    for r in shown:
        by_pod.setdefault(r["slot"], []).append(r)
    slots = sorted(by_pod)
    per_page = max(1, min(per_page, 30))
    # Pages start at a pod, not a page number: in "to review", decided pods drop out and would shift numbered pages.
    at = next((i for i, s in enumerate(slots) if s >= start), len(slots)) if slots else 0
    if at == len(slots) and slots:
        at = max(0, len(slots) - per_page)
    data = store.load(name)
    newest: dict[int, dict] = {}
    for lab in sorted(data.export.labels, key=lambda r: r["ts"]):
        newest[lab["slot"]] = lab
    groups = []
    for slot in slots[at:at + per_page]:
        items = by_pod[slot]
        ts = [_parse(r["ts"]) for r in items]
        gaps = [(b - a).total_seconds() / 3600 for a, b in zip(ts, ts[1:], strict=False)]
        # Pods move freely: name the group by your newest label on it, else by its newest crop shown.
        last = newest.get(slot)
        plant, sown = (last.get("plant"), last.get("plantedAt")) if last else (items[-1]["plant"], items[-1]["sown"])
        groups.append({"pod": slot, "camera": items[0]["camera"], "plant": plant, "sown": sown,
                       "podLabel": {"state": last["label"], "at": last["ts"]} if last else None,
                       "n": len(items), "differs": sum(r["differs"] for r in items),
                       "minGapHours": round(min(gaps), 1) if gaps else None, "items": items})
    return {"labeller": labeller, "against": against or None, "model": model, "views": dict(views),
            "counts": counts, "differs": differ_n, "sure": sure_n, "progress": progress(rows),
            "agree": agree, "disagree": disagree, "safe": sum(_safe(r) for r in rows),
            "total": len(shown), "pods": len(slots), "index": at, "perPage": per_page,
            "next": slots[at + per_page] if at + per_page < len(slots) else None,
            "prev": slots[max(0, at - per_page)] if at > 0 else None, "groups": groups}


def trust(name: str, labeller: str) -> dict:
    """`labels.score()` against your pod labels, plus a matrix on the model's classes and accuracy when it was sure."""
    data = store.load(name)
    cands = {k: c for k, c in labels.candidates(labeller).items() if k[0] in data.captures}
    done = labels.reviews()
    out = {"labeller": labeller, "total": len(cands), "reviewed": sum(k in done for k in cands),
           "counts": dict(Counter(c["label"] for c in cands.values())), "gold": None}
    pairs = [(data.labels[k]["label"], c) for k, c in cands.items() if k in data.labels]
    if not pairs:
        return out
    called = [(_cls(h), _cls(c["label"]), c.get("confidence")) for h, c in pairs if c["label"] != labels.UNCLEAR]
    seen = {x for h, p, _ in called for x in (h, p)}
    classes = [c for c in CLASSES if c in seen]
    matrix = {h: {p: 0 for p in classes} for h in classes}
    for h, p, _ in called:
        matrix[h][p] += 1
    sure = [(h, p) for h, p, conf in called if conf is not None and conf >= SURE]
    out["gold"] = {**labels.score(name, labeller), "classes": classes, "matrix": matrix,
                   "sure": {"n": len(sure), "right": sum(h == p for h, p in sure),
                            "rate": round(sum(h == p for h, p in sure) / len(sure), 3) if sure else None}}
    return out


def decide(name: str, labeller: str, action: str, ids: list[str] | None = None, state: str | None = None,
           bulk: dict | None = None) -> dict:
    """Write one batch of decisions. Accepting never writes `unclear`: those proposals are skipped and reported."""
    labels.check_labeller(labeller)
    if action not in ACTIONS:
        raise ValueError(f"action must be one of {', '.join(ACTIONS)}")
    if action == "set" and state not in labels.LABELS:
        raise ValueError(f"state must be one of {', '.join(labels.LABELS)}")
    who = labeller
    if bulk:
        kind, against = bulk.get("kind"), bulk.get("against") or ""
        if action != "accept" or kind not in ("agreed", "safe") or (kind == "agreed" and not against):
            raise ValueError("bulk accepts 'agreed' (with a second labeller) or 'safe'")
        _, rows, _ = _rows(name, labeller, against if kind == "agreed" else "")
        only = set(bulk.get("classes") or [])
        if kind == "agreed":
            rows = [r for r in rows if r["view"] == "agree" and r["decision"] is None and (not only or r["proposal"] in only)]
            who = f"{labeller}+{labels.check_labeller(against)}"
        else:
            rows = [r for r in rows if _safe(r)]
        keys = [(r["captureId"], r["slot"]) for r in rows]
    else:
        keys = [parse_id(i) for i in ids or []]
    data = store.load(name)
    cands = labels.candidates(labeller)
    items, skipped = [], []
    for cid, slot in keys:
        data.capture(cid)
        c = cands.get((cid, slot))
        base = {"captureId": cid, "slot": slot, "labeller": who}
        if action == "accept":
            if c is None or c["label"] == labels.UNCLEAR:
                skipped.append(item_id(cid, slot))
                continue
            items.append({**base, "decision": "accepted", "label": c["label"]})
        elif action == "set":
            items.append({**base, "decision": "accepted" if c and c["label"] == state else "corrected", "label": state})
        else:
            items.append({**base, "decision": labels.UNCLEAR, "label": None})
    batch = labels.new_batch() if items else None
    written = labels.review(items, batch) if items else 0
    return {"batch": batch, "written": written, "ids": [item_id(i["captureId"], i["slot"]) for i in items], "skipped": skipped}
