"""Pull a unit's data: photos by rsync over SSH (incremental), then a dataset export without photos over HTTP.

Read-only on the unit: one rsync, one GET. `python -m research.sync --help`.
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
from datetime import UTC, datetime, timedelta
from pathlib import Path

from seedypod_training.dataset import extract

SSH = "ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15"


def rsync(ssh: str, remote: str, images: Path) -> None:
    images.mkdir(parents=True, exist_ok=True)
    before = sum(1 for _ in images.glob("*.jpg"))
    print(f"copying photos from {ssh}:{remote} into {images} ({before} already here)", flush=True)
    # Flat: the pod-ID stills in captures/podid/ are a different size and not in the export.
    cmd = ["rsync", "-a", "--partial", "--timeout=120", "--exclude=*/", "-e", SSH, f"{ssh}:{remote.rstrip('/')}/", f"{images}/"]
    for attempt in range(1, 4):
        if subprocess.run(cmd).returncode == 0:
            break
        print(f"rsync failed (attempt {attempt} of 3); retrying, it resumes where it stopped", flush=True)
        time.sleep(5)
    else:
        raise SystemExit("rsync kept failing; check `ssh` in Settings and that the unit is up")
    print(f"photos: {sum(1 for _ in images.glob('*.jpg'))} ({sum(1 for _ in images.glob('*.jpg')) - before} new)", flush=True)


def export(pod: str, days: int, exports: Path) -> Path:
    host = pod if pod.startswith("http") else f"http://{pod}"
    to = datetime.now(UTC)
    q = urllib.parse.urlencode({"from": (to - timedelta(days=days)).isoformat(), "to": to.isoformat(), "images": "0"})
    print(f"exporting {days} days from {host} without photos (the unit takes a few minutes)", flush=True)
    exports.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=exports) as tmp:
        tar = Path(tmp) / "export.tar"
        got, mark, t0 = 0, 0, time.time()
        with urllib.request.urlopen(f"{host}/api/datasets/export?{q}", timeout=1800) as r, tar.open("wb") as f:  # noqa: S310
            while chunk := r.read(1 << 16):
                f.write(chunk)
                got += len(chunk)
                if got - mark >= 2 << 20:
                    mark = got
                    print(f"  {got / 1e6:.0f} MB ({time.time() - t0:.0f} s)", flush=True)
        root = extract(tar, Path(tmp) / "x")
        dest = exports / root.name
        if dest.exists():
            shutil.rmtree(dest)
        shutil.move(str(root), dest)
    print(f"export: {dest.name} ({got / 1e6:.1f} MB in {time.time() - t0:.0f} s)", flush=True)
    return dest


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--pod", required=True, help="The unit's API, host[:port]")
    ap.add_argument("--days", type=int, default=30)
    ap.add_argument("--exports", type=Path, required=True)
    ap.add_argument("--images", type=Path, required=True)
    ap.add_argument("--ssh", default="", help="user@host for rsync; empty skips the photos")
    ap.add_argument("--remote", default="/opt/seedypod/data/captures")
    args = ap.parse_args(argv)
    if args.ssh:
        rsync(args.ssh, args.remote, args.images)
    else:
        print("no SSH login set: skipping photos", flush=True)
    export(args.pod, args.days, args.exports)


if __name__ == "__main__":
    main()
