"""Labels kept on this machine: candidates from any labeller, and the reviews that turn them into verified labels.

Under `data/labels/`:

- `candidates/<labeller>.jsonl`: one proposed label per pod crop, `{captureId, slot, label, confidence?, note?, at}`.
  A labeller is anything that names pods: a vision model run from Claude Code over contact sheets
  (`python -m research.sheets`), the API, or a person. The newest row per crop wins.
- `reviews.jsonl`: append-only decisions from Research's Review page, `{captureId, slot, decision, label, labeller, at,
  batch}`, where `decision` is `accepted`, `corrected` or `unclear` (nobody can tell; no label). The newest per crop
  wins. Undo appends `{retracts: batch, items?, at}`: that batch's decisions (or just those crops) stop counting, so
  the decision before them, if any, counts again. Nothing is ever deleted or rewritten.
- `verified.jsonl`: rewritten after every review, the reviewed labels training reads with `--labels-file`.

The unit's own labels stay on the unit and in its exports; where both exist, training takes the unit's.
`python -m research.labels import --labeller NAME [--sheets DIR] answers.jsonl` imports a labeller's answers;
`python -m research.labels score --labeller NAME --export EXPORT` measures it against the unit's human labels.
"""

from __future__ import annotations

import argparse
import json
import re
import secrets
import threading
from datetime import UTC, datetime
from pathlib import Path

from seedypod_training.dataset import _jsonl

from . import config, store

LABELS = ("empty", "seeded", "sprouted", "growing", "ready", "unhealthy")
UNCLEAR = "unclear"
DECISIONS = ("accepted", "corrected", UNCLEAR)
NAME = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")

_lock = threading.Lock()


def _dir() -> Path:
    return config.DATA / "labels"


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _latest(rows: list[dict]) -> dict[tuple[str, int], dict]:
    return {(r["captureId"], int(r["slot"])): r for r in rows}


def check_labeller(name: str) -> str:
    if not NAME.match(name or ""):
        raise ValueError(f"labeller names are lowercase letters, digits, '.', '_' or '-': {name!r}")
    return name


def candidates(labeller: str) -> dict[tuple[str, int], dict]:
    return _latest(_jsonl(_dir() / "candidates" / f"{check_labeller(labeller)}.jsonl"))


def _effective(rows: list[dict]) -> dict[tuple[str, int], dict]:
    """The newest decision per crop that no retraction has taken back."""
    whole: set[str] = set()
    some: set[tuple[str, str, int]] = set()
    for r in rows:
        if "retracts" in r:
            if r.get("items"):
                some |= {(r["retracts"], c, int(s)) for c, s in r["items"]}
            else:
                whole.add(r["retracts"])
    out = {}
    for r in rows:
        b = r.get("batch")
        if "retracts" in r or (b and (b in whole or (b, r["captureId"], int(r["slot"])) in some)):
            continue
        out[(r["captureId"], int(r["slot"]))] = r
    return out


def reviews() -> dict[tuple[str, int], dict]:
    return _effective(_jsonl(_dir() / "reviews.jsonl"))


def verified() -> list[dict]:
    return _jsonl(_dir() / "verified.jsonl")


def verified_path() -> Path | None:
    path = _dir() / "verified.jsonl"
    return path if path.exists() and path.stat().st_size else None


def labellers() -> list[dict]:
    folder = _dir() / "candidates"
    done = reviews()
    out = []
    for f in sorted(folder.glob("*.jsonl")) if folder.exists() else []:
        rows = _latest(_jsonl(f))
        out.append({"name": f.stem, "candidates": len(rows), "reviewed": sum(1 for k in rows if k in done)})
    return out


def import_candidates(labeller: str, rows: list[dict]) -> int:
    """Keep a labeller's proposals. Rows need captureId, slot and a label (one of LABELS, or 'unclear')."""
    check_labeller(labeller)
    clean = []
    for i, r in enumerate(rows):
        label = str(r.get("label", "")).strip().lower()
        if label not in (*LABELS, UNCLEAR):
            raise ValueError(f"row {i + 1}: label {r.get('label')!r} isn't one of {', '.join((*LABELS, UNCLEAR))}")
        if not r.get("captureId") or not isinstance(r.get("slot"), int) or not 1 <= r["slot"] <= 30:
            raise ValueError(f"row {i + 1}: needs a captureId and a slot 1-30")
        row = {"captureId": r["captureId"], "slot": r["slot"], "label": label, "at": _now()}
        if isinstance(r.get("confidence"), int | float):
            row["confidence"] = round(float(r["confidence"]), 3)
        if r.get("note"):
            row["note"] = str(r["note"])[:200]
        clean.append(row)
    folder = _dir() / "candidates"
    folder.mkdir(parents=True, exist_ok=True)
    with _lock, (folder / f"{labeller}.jsonl").open("a") as f:
        for row in clean:
            f.write(json.dumps(row) + "\n")
    return len(clean)


def new_batch() -> str:
    return f"b-{datetime.now(UTC):%Y%m%dT%H%M%S}-{secrets.token_hex(3)}"


def _append(rows: list[dict]) -> None:
    """Append to the review log, then rewrite verified.jsonl from what now counts. Call with `_lock` held."""
    d = _dir()
    d.mkdir(parents=True, exist_ok=True)
    with (d / "reviews.jsonl").open("a") as f:
        for row in rows:
            f.write(json.dumps(row) + "\n")
    final = [r for r in reviews().values() if r["label"]]
    tmp = d / "verified.tmp"
    tmp.write_text("".join(json.dumps({"captureId": r["captureId"], "slot": r["slot"], "label": r["label"],
                                       "source": f"verified:{r.get('labeller') or 'research'}"}) + "\n" for r in final))
    tmp.replace(d / "verified.jsonl")


def undo(batch: str, items: list[tuple[str, int]] | None = None) -> int:
    """Take back a batch (or some of its crops) by appending a retraction. Returns how many decisions stopped counting."""
    with _lock:
        wanted = set(items) if items is not None else None
        hit = [k for k, r in reviews().items() if r.get("batch") == batch and (wanted is None or k in wanted)]
        if not hit:
            raise KeyError(batch)
        row: dict = {"retracts": batch, "at": _now()}
        if wanted is not None:
            row["items"] = [[c, s] for c, s in hit]
        _append([row])
    return len(hit)


def review(items: list[dict], batch: str | None = None) -> int:
    """Record decisions as one batch (one undo), then rewrite verified.jsonl from the newest decision per crop."""
    batch = batch or new_batch()
    rows = []
    for i, it in enumerate(items):
        decision = it.get("decision")
        if decision not in DECISIONS:
            raise ValueError(f"item {i + 1}: decision must be one of {', '.join(DECISIONS)}")
        label = None if decision == UNCLEAR else it.get("label")
        if decision != UNCLEAR and label not in LABELS:
            raise ValueError(f"item {i + 1}: label {label!r} isn't one of {', '.join(LABELS)}")
        if not it.get("captureId") or not isinstance(it.get("slot"), int):
            raise ValueError(f"item {i + 1}: needs a captureId and a slot")
        rows.append({"captureId": it["captureId"], "slot": it["slot"], "decision": decision, "label": label,
                     "labeller": it.get("labeller"), "at": _now(), "batch": batch})
    with _lock:
        _append(rows)
    return len(rows)


def queue(export_name: str, labeller: str, status: str = "pending", label: str = "", slot: int | None = None,
          offset: int = 0, limit: int = 120, against: str = "", agreement: str = "all") -> dict:
    """A labeller's proposals on this export's stills, by pod then time, with any review and the unit's own label.

    `against` names a second labeller (a stronger model that rechecked the unsure ones): each row then carries its
    call as `other`, and `agreement` keeps only the crops where the two `agree`, `disagree`, or where only the first
    called it (`single`: the ones it was sure of)."""
    data = store.load(export_name)
    done = reviews()
    second = candidates(against) if against else {}
    plants = {p["slot"]: p.get("plant") for p in data.export.pods}
    rows = []
    for (cid, s), c in candidates(labeller).items():
        cap = data.captures.get(cid)
        if cap is None or (slot and s != slot) or (label and c["label"] != label):
            continue
        r = done.get((cid, s))
        if (status == "pending" and r) or (status == "reviewed" and not r):
            continue
        o = second.get((cid, s))
        if agreement == "single" and o is not None:
            continue
        if agreement in ("agree", "disagree") and (o is None or (o["label"] == c["label"]) != (agreement == "agree")):
            continue
        unit = data.labels.get((cid, s))
        rows.append({"captureId": cid, "slot": s, "ts": cap["ts"], "camera": cap["camera"], "plant": plants.get(s),
                     "proposed": c["label"], "confidence": c.get("confidence"), "note": c.get("note"),
                     "other": {"label": o["label"], "confidence": o.get("confidence")} if o else None,
                     "review": {"decision": r["decision"], "label": r["label"]} if r else None,
                     "unit": unit["label"] if unit else None})
    rows.sort(key=lambda r: (r["slot"], r["ts"]))
    counts: dict[str, int] = {}
    for r in rows:
        counts[r["proposed"]] = counts.get(r["proposed"], 0) + 1
    return {"total": len(rows), "counts": counts, "rows": rows[offset:offset + limit]}


def from_sheets(sheets: Path, answers: list[dict]) -> list[dict]:
    """Answers given per contact-sheet tile (`{sheet, index, label, ...}`) mapped back to the crop each tile shows."""
    manifest = json.loads((sheets / "manifest.json").read_text())
    out = []
    for i, a in enumerate(answers):
        tiles = manifest["sheets"].get(str(a.get("sheet")))
        tile = next((t for t in tiles or [] if t["index"] == a.get("index")), None)
        if tile is None:
            raise ValueError(f"answer {i + 1}: no tile {a.get('index')!r} on sheet {a.get('sheet')!r}")
        out.append({**a, "captureId": tile["captureId"], "slot": tile["slot"]})
    return out


def score(export_name: str, labeller: str) -> dict:
    """A labeller against the unit's human labels on the same crops: exact agreement, agreement on what it did call,
    the same on the model's classes (seeded counts as empty), and recall per label."""
    data = store.load(export_name)
    pairs = [(data.labels[k]["label"], c["label"]) for k, c in candidates(labeller).items() if k in data.labels]
    called = [(h, p) for h, p in pairs if p != UNCLEAR]
    model = {"seeded": "empty"}
    recall = {}
    for label in LABELS:
        mine = [p for h, p in pairs if h == label]
        if mine:
            recall[label] = {"found": sum(p == label for p in mine), "of": len(mine)}
    return {
        "crops": len(pairs),
        "unclear": len(pairs) - len(called),
        "exact": round(sum(h == p for h, p in pairs) / len(pairs), 3) if pairs else None,
        "called": round(sum(h == p for h, p in called) / len(called), 3) if called else None,
        "modelClasses": round(sum(model.get(h, h) == model.get(p, p) for h, p in called) / len(called), 3) if called else None,
        "recall": recall,
    }


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description="Import a labeller's answers into data/labels/candidates/")
    sub = ap.add_subparsers(dest="cmd", required=True)
    imp = sub.add_parser("import", help="Import answers as candidates")
    imp.add_argument("--labeller", required=True, help="e.g. claude-haiku-5-5")
    imp.add_argument("--sheets", type=Path, help="The contact-sheet folder the answers refer to (sheet + index)")
    imp.add_argument("answers", type=Path, help="JSONL: {captureId, slot, label} or, with --sheets, {sheet, index, label}")
    sc = sub.add_parser("score", help="Score a labeller against the unit's human labels")
    sc.add_argument("--labeller", required=True)
    sc.add_argument("--export", required=True)
    args = ap.parse_args(argv)
    if args.cmd == "score":
        print(json.dumps(score(args.export, args.labeller), indent=2))
        return
    rows = _jsonl(args.answers)
    if args.sheets:
        rows = from_sheets(args.sheets, rows)
    print(f"imported {import_candidates(args.labeller, rows)} candidates from {args.labeller}")


if __name__ == "__main__":
    main()
