"""Run models over every lit pod crop of an export and keep each crop's readings: `python -m research.evaluate --help`.

Writes `eval.json`: per crop its human label, weak label, rule cover (the unit's, and rules v3's), the unit's own
pod-state readings and each model's probabilities. Research scores and filters these in the browser, so one run serves
every comparison.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

from seedypod_training.cover import rule_class_v3
from seedypod_training.dataset import LABEL_CLASS, PodCrop, iter_crops
from seedypod_training.evaluate import rule_class
from seedypod_training.model import logits_hwc
from seedypod_training.weak_labels import DARK, cover_of, weak_label

from . import labels, models, store, timeline

BATCH = 512


def run(export_name: str, model_ids: list[str], out: Path) -> dict:
    data = store.load(export_name)
    pods = {p["slot"]: p for p in data.export.pods}
    loaded = {mid: models.load(mid) for mid in model_ids}
    rows: list[dict] = []
    batch: list[tuple[dict, PodCrop]] = []
    stills, dark, t0 = set(), 0, time.time()
    kept = {(r["captureId"], r["slot"]): r["label"] for r in labels.verified()}
    v3 = {**timeline.rules_v3(export_name, "upper"), **timeline.rules_v3(export_name, "lower")}

    def score() -> None:
        for mid, (model, inp, _) in loaded.items():
            x = np.stack([crop.input(inp) for _, crop in batch])
            for (row, _), p in zip(batch, models.softmax(logits_hwc(model, x)), strict=True):
                row["models"][mid] = [round(float(v), 4) for v in p]
        batch.clear()

    # iter_crops takes a labelled pod's own box and maps `seeded` to `empty`, as training does.
    for crop in iter_crops(data.export):
        if crop.capture_id not in stills:
            stills.add(crop.capture_id)
            if len(stills) % 100 == 0:
                print(f"{len(stills)} stills, {len(rows)} crops ({time.time() - t0:.0f} s)", flush=True)
        if crop.brightness < DARK:
            dark += 1
            continue
        w = weak_label(crop, pods.get(crop.slot))
        human = data.labels.get((crop.capture_id, crop.slot))
        cover = cover_of(crop)
        cover_v3 = v3.get(crop.capture_id, {}).get(crop.slot)
        row = {"id": crop.capture_id, "ts": crop.ts, "camera": crop.camera, "slot": crop.slot,
               "human": crop.label, "source": human.get("source") if human else None,
               "verified": LABEL_CLASS.get(kept.get((crop.capture_id, crop.slot)), kept.get((crop.capture_id, crop.slot))),
               "weak": None if w.reason == "human" else w.label, "reason": w.reason,
               "cover": cover, "rules": rule_class(cover),
               # Rules v3 reads the pod's 24 h median from local photos; None where Research counts the still dark.
               "coverV3": cover_v3, "rulesV3": rule_class_v3(cover_v3),
               "device": {a: d["state"] for a, d in data.device.get((crop.capture_id, crop.slot), {}).items()},
               # The unit's own confidence in its call, for Evaluate's reliability diagram.
               "deviceConf": {a: d["confidence"] for a, d in data.device.get((crop.capture_id, crop.slot), {}).items()
                              if d.get("confidence") is not None},
               "models": {}}
        rows.append(row)
        if loaded:
            batch.append((row, crop))
            if len(batch) >= BATCH:
                score()
    if batch:
        score()
    by_id = {m["id"]: m for m in models.list_models()}
    data_of = {mid: (by_id[mid].get("training") or {}).get("data") or {} for mid in model_ids}
    meta = {mid: {"revision": by_id[mid]["revision"], "version": by_id[mid]["version"], "trainedAt": by_id[mid]["trainedAt"],
                  "window": data_of[mid].get("window"), "trainedThrough": data_of[mid].get("trainedThrough")} for mid in model_ids}
    classes = next(iter(loaded.values()))[2]["classes"] if loaded else []
    doc = {"export": export_name, "models": meta, "classes": classes, "dark": dark, "rows": rows,
           "deviceRevisions": timeline.device_revisions(data)}
    (out / "eval.json").write_text(json.dumps(doc, separators=(",", ":")))
    print(f"wrote {len(rows)} crops from {len(stills)} stills ({dark} dark crops skipped) in {time.time() - t0:.0f} s", flush=True)
    return doc


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--export", required=True, help="An export's name under data/exports")
    ap.add_argument("--models", default="", help="Comma-separated model ids; none scores only the rules and the unit")
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args(argv)
    run(args.export, [m for m in args.models.split(",") if m], args.out)


if __name__ == "__main__":
    main()
