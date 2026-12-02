"""Everything Research can train. A trainer is a CLI script with an argparse parser; the form is built from its options.

To add one: write its script and parser beside `seedypod_training/train.py`, then list it in `TRAINERS`.
"""

from __future__ import annotations

import argparse
import json
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from seedypod_training import train
from seedypod_training.dataset import LABEL_CLASS
from seedypod_training.model import CLASSES

from . import config, jobs, labels


@dataclass(frozen=True)
class Trainer:
    id: str
    title: str
    description: str
    script: str
    parser: Callable[[], argparse.ArgumentParser]
    # Options Research fills in itself: the data, and where the run writes.
    managed: frozenset[str] = frozenset({"export", "pod", "days", "images", "regions", "out", "labels_file"})
    # Options the form shows up front; the rest go under Advanced.
    essentials: frozenset[str] = frozenset()
    # Of the reasons a run's report counts crops under, the ones that left a crop out (the rest labelled it).
    skips: tuple[str, ...] = ()


TRAINERS = {
    t.id: t for t in [
        Trainer("pod-state", "Pod state", "The CNN core runs on every still: empty, sprouted, growing, ready or unhealthy per pod. "
                "Writes pod-state.json for core's model registry.", "scripts/train.py", train.parser,
                essentials=frozenset({"version", "revision", "notes", "synthetic"}),
                # weak_labels.weak_label's abstentions.
                skips=("dark still", "planted, no cover: failed or too small to see", "cover on an unplanted pod",
                       "no rule-based reading", "cover before sprouting is due")),
    ]
}

# Shown on the form so it's clear what's coming; nothing to run yet.
LATER = [
    {"id": "dot-code", "title": "Dot-code reading", "description": "Reads the dot code on each pod's lid from the unit's "
     "pod-ID stills, so a pod names its plant itself.", "params": [], "skips": [], "later": True},
]


def _kind(action: argparse.Action) -> str:
    if isinstance(action, argparse._StoreFalseAction | argparse._StoreTrueAction):
        return "bool"
    return {int: "int", float: "float"}.get(action.type, "str")


def params(trainer: Trainer) -> list[dict]:
    out = []
    for a in trainer.parser()._actions:
        if not a.option_strings or a.dest in trainer.managed or isinstance(a, argparse._HelpAction):
            continue
        out.append({"name": a.dest, "flag": a.option_strings[-1], "kind": _kind(a), "default": a.default, "help": a.help,
                    "essential": a.dest in trainer.essentials})
    return out


def describe() -> list[dict]:
    return [{"id": t.id, "title": t.title, "description": t.description, "params": params(t), "skips": list(t.skips),
             "later": False} for t in TRAINERS.values()] + LATER


def argv(trainer: Trainer, export_name: str, values: dict) -> list[str]:
    """The script's command line for a run writing into the job's folder (`{out}`)."""
    out = [trainer.script, "--export", str(config.EXPORTS / export_name), "--images", str(config.images_dir()), "--out", "{out}"]
    # Labels reviewed in Research train like the unit's own.
    if labels.verified_path():
        out += ["--labels-file", str(labels.verified_path())]
    for p in params(trainer):
        v = values.get(p["name"], p["default"])
        if p["kind"] == "bool":
            if bool(v) != bool(p["default"]):
                out.append(p["flag"])
        elif v is not None and v != "":
            out += [p["flag"], str({"int": int, "float": float}.get(p["kind"], str)(v))]
    return out


_evals: dict[Path, tuple[float, dict]] = {}


def _eval_doc(path: Path) -> dict:
    stamp = path.stat().st_mtime
    hit = _evals.get(path)
    if not hit or hit[0] != stamp:
        _evals.clear()
        _evals[path] = hit = (stamp, json.loads(path.read_text()))
    return hit[1]


def learn_from(export_name: str, holdout: float = 0.2, synthetic: bool = True) -> dict | None:
    """What a pod-state run on this export would train on, without labelling every crop again.

    The newest evaluate run on the export already holds each lit crop's weak label and skip reason; the unit's labels
    and the ones reviewed here (as they are now) override those, as in training. None until something was evaluated.
    """
    run = next((j for j in jobs.list_jobs() if j["kind"] == "evaluate" and j["status"] == "done"
                and j["params"].get("export") == export_name), None)
    if run is None:
        return None
    doc = _eval_doc(jobs.file(run["id"], "eval.json"))
    kept = {(r["captureId"], r["slot"]): LABEL_CLASS.get(r["label"], r["label"]) for r in labels.verified()}
    real, skipped, offunit = Counter(), Counter({"dark still": doc.get("dark", 0)}), 0
    first: dict[str, str] = {}
    picks: dict[str, list[dict]] = {}
    for r in doc["rows"]:
        label = r["human"]
        if label is None and (r["id"], r["slot"]) in kept:
            label = kept[(r["id"], r["slot"])]
            offunit += 1
        label = label or r["weak"]
        if label not in CLASSES:
            skipped[r["reason"]] += 1
            continue
        real[label] += 1
        first.setdefault(r["id"], r["ts"])
        picks.setdefault(label, []).append({"captureId": r["id"], "slot": r["slot"], "ts": r["ts"]})
    stills = sorted(first.values())
    held = len(stills) - max(1, int(len(stills) * (1 - holdout))) if stills else 0
    # Four crops a class, spread over the window rather than its first morning.
    samples = {c: [rows[int(i * (len(rows) - 1) / 3)] for i in range(4)] if len(rows) >= 4 else rows for c, rows in picks.items()}
    return {"run": run["id"], "at": run["finishedAt"], "crops": {c: real[c] for c in CLASSES if real[c]},
            "offUnit": offunit, "skipped": dict(skipped.most_common()), "window": [stills[0], stills[-1]] if stills else None,
            "stills": len(stills), "heldOut": held,
            "synthetic": [c for c in CLASSES if c != "empty" and real[c] < train.MIN_REAL] if synthetic else [],
            "samples": samples}
