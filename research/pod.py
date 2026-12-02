"""The unit's model registry (core #186). Listing is a read; uploading writes to the unit and needs its ingest token."""

from __future__ import annotations

import json
import urllib.error
import urllib.request

from . import config, models


def _base() -> str:
    pod = config.settings()["pod"]
    return pod if pod.startswith("http") else f"http://{pod}"


def list_models() -> list[dict]:
    with urllib.request.urlopen(f"{_base()}/api/models", timeout=60) as r:  # noqa: S310
        return json.loads(r.read())


def upload(model_id: str, token: str, enable: bool) -> dict:
    """POST the weights file as core's README shows: its SHA-256 in the query, the token as a bearer."""
    meta = next(m for m in models.list_models() if m["id"] == model_id)
    raw = models.path_of(model_id).read_bytes()
    req = urllib.request.Request(f"{_base()}/api/models?sha256={meta['sha256']}&enable={1 if enable else 0}", data=raw,
                                 method="POST", headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:  # noqa: S310
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        raise ValueError(f"the unit answered {e.code}: {e.read().decode(errors='replace')[:500]}") from e
