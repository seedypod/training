"""Everything Research can train. A trainer is a CLI script with an argparse parser; the form is built from its options.

To add one: write its script and parser beside `seedypod_training/train.py`, then list it in `TRAINERS`.
"""

from __future__ import annotations

import argparse
from collections.abc import Callable
from dataclasses import dataclass

from seedypod_training import train

from . import config, labels


@dataclass(frozen=True)
class Trainer:
    id: str
    title: str
    description: str
    script: str
    parser: Callable[[], argparse.ArgumentParser]
    # Options Research fills in itself: the data, and where the run writes.
    managed: frozenset[str] = frozenset({"export", "pod", "days", "images", "regions", "out", "labels_file"})


TRAINERS = {
    t.id: t for t in [
        Trainer("pod-state", "Pod state", "The CNN core runs on every still: empty, sprouted, growing, ready or unhealthy per pod. "
                "Writes pod-state.json for core's model registry.", "scripts/train.py", train.parser),
    ]
}


def _kind(action: argparse.Action) -> str:
    if isinstance(action, argparse._StoreFalseAction | argparse._StoreTrueAction):
        return "bool"
    return {int: "int", float: "float"}.get(action.type, "str")


def params(trainer: Trainer) -> list[dict]:
    out = []
    for a in trainer.parser()._actions:
        if not a.option_strings or a.dest in trainer.managed or isinstance(a, argparse._HelpAction):
            continue
        out.append({"name": a.dest, "flag": a.option_strings[-1], "kind": _kind(a), "default": a.default, "help": a.help})
    return out


def describe() -> list[dict]:
    return [{"id": t.id, "title": t.title, "description": t.description, "params": params(t)} for t in TRAINERS.values()]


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
