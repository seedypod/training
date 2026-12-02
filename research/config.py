"""Where Research keeps things, and its few settings (`data/research.json`)."""

from __future__ import annotations

import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(os.environ.get("RESEARCH_DATA", ROOT / "data")).resolve()
EXPORTS = DATA / "exports"
JOBS = DATA / "jobs"
MODELS = DATA / "models"
CACHE = DATA / "cache"
SETTINGS = DATA / "research.json"

DEFAULTS = {
    # The unit's LAN API, for dataset exports and its model registry.
    "pod": "seedypod.local",
    # SSH login and folder for copying photos off with rsync; empty `ssh` skips the copy.
    "ssh": "seedypod@seedypod.local",
    "remoteCaptures": "/opt/seedypod/data/captures",
    # Local photos, `<captureId>.jpg`, filling in exports made without them.
    "images": str(DATA / "captures"),
    "days": 30,
}


def settings() -> dict:
    saved = json.loads(SETTINGS.read_text()) if SETTINGS.exists() else {}
    return {**DEFAULTS, **{k: v for k, v in saved.items() if k in DEFAULTS}}


def save_settings(patch: dict) -> dict:
    out = {**settings(), **{k: v for k, v in patch.items() if k in DEFAULTS}}
    out["days"] = max(1, min(365, int(out["days"])))
    SETTINGS.parent.mkdir(parents=True, exist_ok=True)
    SETTINGS.write_text(json.dumps(out, indent=2) + "\n")
    return out


def images_dir() -> Path:
    return Path(settings()["images"]).expanduser()
