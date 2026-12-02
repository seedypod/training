"""Long work (syncing, training, evaluating) as subprocesses, one folder each under `data/jobs/<id>/`.

`job.json` holds the state and `log.txt` the output; a training run's weights file and report land beside them.
Jobs outlive a page reload but not the server: one still `running` when Research starts is marked `interrupted`.
"""

from __future__ import annotations

import ast
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import threading
from datetime import UTC, datetime
from pathlib import Path

from . import config

ACTIVE = ("queued", "running")
EPOCH = re.compile(r"^epoch (\d+)/(\d+): loss ([0-9.]+) \((\d+) s\)", re.M)
FRAME = re.compile(r"^frame (\d+)/(\d+)$", re.M)
DATA = re.compile(r"^crops labelled: (\{.*?\}); abstained/skipped: (\{.*?\}); synthetic classes: (\[.*?\])$", re.M)

_procs: dict[str, subprocess.Popen] = {}
_lock = threading.Lock()


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _dir(job_id: str) -> Path:
    path = (config.JOBS / job_id).resolve()
    if path.parent != config.JOBS.resolve() or not (path / "job.json").exists():
        raise KeyError(job_id)
    return path


def _write(job: dict) -> None:
    path = config.JOBS / job["id"] / "job.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(job, indent=2) + "\n")
    tmp.replace(path)


def _data(log: str) -> dict | None:
    """The training data, as the trainer prints it before the first epoch."""
    m = DATA.search(log)
    if not m:
        return None
    try:
        return {"real": ast.literal_eval(m[1]), "skipped": ast.literal_eval(m[2]), "synthetic": ast.literal_eval(m[3])}
    except (ValueError, SyntaxError):
        return None


def _last_line(job_id: str) -> str | None:
    path = _dir(job_id) / "log.txt"
    if not path.exists():
        return None
    with path.open("rb") as f:
        f.seek(max(0, path.stat().st_size - 4096))
        lines = [line.strip() for line in f.read().decode("utf-8", errors="replace").splitlines() if line.strip()]
    return lines[-1][:300] if lines else None


def get(job_id: str) -> dict:
    job = json.loads((_dir(job_id) / "job.json").read_text())
    if job["kind"] == "train":
        log = log_text(job_id)
        job["epochs"] = [{"epoch": int(e), "of": int(n), "loss": float(loss), "seconds": int(s)} for e, n, loss, s in EPOCH.findall(log)]
        job["data"] = _data(log)
    if job["kind"] == "timelapse":
        done = FRAME.findall(log_text(job_id))
        job["frames"] = {"done": int(done[-1][0]), "of": int(done[-1][1])} if done else None
    # The runs list shows why a run failed without opening its log: a traceback's last line names the error.
    if job["status"] == "failed":
        job["error"] = _last_line(job_id)
    return job


def list_jobs() -> list[dict]:
    if not config.JOBS.exists():
        return []
    out = []
    for p in config.JOBS.iterdir():
        if (p / "job.json").exists():
            out.append(get(p.name))
    return sorted(out, key=lambda j: j["createdAt"], reverse=True)


def log_text(job_id: str, offset: int = 0) -> str:
    path = _dir(job_id) / "log.txt"
    if not path.exists():
        return ""
    with path.open("rb") as f:
        f.seek(offset)
        return f.read().decode("utf-8", errors="replace")


def file(job_id: str, name: str) -> Path:
    path = _dir(job_id) / name
    if not path.is_file():
        raise KeyError(name)
    return path


def start(kind: str, title: str, args: list[str], params: dict, single: bool = False) -> dict:
    """Run `python <args>` from the repository root. `args` may use `{out}` for the job's folder."""
    with _lock:
        if single and any(j["kind"] == kind and j["status"] in ACTIVE for j in list_jobs()):
            raise RuntimeError(f"a {kind} job is already running")
        job_id = f"{kind}-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(2)}"
        out = config.JOBS / job_id
        out.mkdir(parents=True)
        argv = [sys.executable, "-u", *(a.replace("{out}", str(out)) for a in args)]
        job = {"id": job_id, "kind": kind, "title": title, "params": params, "argv": argv, "status": "running",
               "createdAt": _now(), "finishedAt": None, "exitCode": None}
        _write(job)
        log = (out / "log.txt").open("wb")
        proc = subprocess.Popen(argv, cwd=config.ROOT, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
                                env={**os.environ, "PYTHONUNBUFFERED": "1", "PYTHONPATH": str(config.ROOT)})
        _procs[job_id] = proc
        job["pid"] = proc.pid
        _write(job)
    threading.Thread(target=_wait, args=(job_id, proc, log), daemon=True).start()
    return get(job_id)


def _wait(job_id: str, proc: subprocess.Popen, log) -> None:
    code = proc.wait()
    log.close()
    with _lock:
        _procs.pop(job_id, None)
        job = json.loads((config.JOBS / job_id / "job.json").read_text())
        if job["status"] == "running":
            job["status"] = "done" if code == 0 else "failed"
        job["exitCode"] = code
        job["finishedAt"] = _now()
        _write(job)


def cancel(job_id: str) -> dict:
    with _lock:
        proc = _procs.get(job_id)
        if proc is None:
            raise KeyError(job_id)
        job = json.loads((_dir(job_id) / "job.json").read_text())
        job["status"] = "cancelled"
        _write(job)
        os.killpg(proc.pid, signal.SIGTERM)
    return get(job_id)


def delete(job_id: str) -> None:
    path = _dir(job_id)
    if job_id in _procs:
        raise RuntimeError("cancel it first")
    shutil.rmtree(path)


def _alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def recover() -> None:
    """At startup: a job still marked running whose process is gone was cut off. One whose process lives belongs to
    another Research on the same data folder (a second port, a worktree), so leave it to that one."""
    if not config.JOBS.exists():
        return
    for p in config.JOBS.iterdir():
        f = p / "job.json"
        if f.exists():
            job = json.loads(f.read_text())
            if job["status"] in ACTIVE and not _alive(job.get("pid")):
                job["status"] = "interrupted"
                job["finishedAt"] = job["finishedAt"] or _now()
                _write(job)
