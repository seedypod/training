"""Timelapse videos of the grow, made here: one pod's crop, a whole camera, or both cameras stacked, over a range of days.
`python -m research.timelapse --help`.

Frames are the lit stills with a photo here, oldest first, optionally thinned to the brightest of each hour or of each
day. A pod's frames are the crop window its models read (the export's box for the pod, held still across frames, so the
video doesn't jitter the way per-label boxes would), scaled up. Both cameras pair each upper still with the lower one of
its capture round (seconds apart) and stack them, upper above lower; a round where either is missing or dark is skipped.
Optionally each frame is evened out against the run's typical frame, measured on the whole still (mostly white tower, so
a growing plant doesn't drag it): one gain for exposure, or one per channel that also holds the white balance. A caption
names the local date, time and, for a pod, the day since sowing. ffmpeg encodes `timelapse.mp4` (H.264, yuv420p) and
`timelapse.gif` into the job's folder.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import time
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from seedypod_training.preprocess import box_to_rect, crop_window
from seedypod_training.regions import camera_slots
from seedypod_training.weak_labels import DARK

from . import config

CAMERAS = ("upper", "lower")
SCOPES = (*CAMERAS, "both")
SAMPLES = ("all", "hour", "day")
NORMALISE = ("off", "exposure", "colour")
FORMATS = ("mp4", "gif")
POD_SIDE = 480
CAMERA_WIDTH = 960
# Each camera's width when stacked: 640 x 960 for the pair.
BOTH_WIDTH = 640
GIF_WIDTH = 480
# The two stills of a capture round are seconds apart; one further than this from an upper still is another round.
ROUND_SECONDS = 600
# A dimmed hour can sit near the dark threshold; past this a gain only shows noise.
MAX_GAIN = 4.0
FONTS = ("IBMPlexMono-Medium.ttf", "IBMPlexMono-Medium.otf", "IBMPlexMono-Regular.ttf", "IBMPlexMono-Regular.otf",
         str(config.ROOT / "web/node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff"))


def ffmpeg() -> str | None:
    """ffmpeg on PATH, else Homebrew's (a server started outside a shell may not have it on PATH)."""
    found = shutil.which("ffmpeg")
    if found:
        return found
    return next((p for p in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg") if Path(p).is_file()), None)


def need_ffmpeg() -> str:
    binary = ffmpeg()
    if binary is None:
        raise ValueError("ffmpeg isn't installed here, and timelapses need it: brew install ffmpeg")
    return binary


@dataclass
class Still:
    id: str
    ts: str
    local: datetime
    path: Path | None
    brightness: float | None
    # Both cameras: the lower still of the round, stacked under `path`.
    lower: Path | None = None

    def paths(self) -> list[Path]:
        return [p for p in (self.path, self.lower) if p is not None]


def pair(upper: list[Still], lower: list[Still]) -> tuple[list[Still], Counter]:
    """Each upper still with the nearest unused lower one within ROUND_SECONDS: one Still per round, with no photo when
    either has none and the darker one's brightness, so `select` skips the round if either is missing or dark."""
    skipped: Counter = Counter()
    pool = sorted(lower, key=lambda s: s.local)
    used: set[str] = set()
    out = []
    for u in sorted(upper, key=lambda s: s.local):
        near = [s for s in pool if s.id not in used and abs((s.local - u.local).total_seconds()) <= ROUND_SECONDS]
        if not near:
            skipped["no lower still in its round"] += 1
            continue
        lo = min(near, key=lambda s: abs((s.local - u.local).total_seconds()))
        used.add(lo.id)
        whole = u.path is not None and lo.path is not None
        light = None if u.brightness is None or lo.brightness is None else min(u.brightness, lo.brightness)
        out.append(Still(u.id, u.ts, u.local, u.path if whole else None, light if whole else None, lo.path if whole else None))
    if len(pool) > len(used):
        skipped["no upper still in its round"] += len(pool) - len(used)
    return out, skipped


def select(stills: list[Still], sample: str = "all") -> tuple[list[Still], Counter]:
    """The frames, oldest first, and how many stills were skipped for each reason. `sample`: every lit still, or only
    the brightest of each local hour or day."""
    skipped: Counter = Counter()
    lit = []
    for s in sorted(stills, key=lambda s: s.ts):
        if s.path is None:
            skipped["no photo here"] += 1
        elif s.brightness is None or s.brightness < DARK:
            skipped["dark"] += 1
        else:
            lit.append(s)
    if sample == "all":
        return lit, skipped
    key: Callable[[Still], object] = (lambda s: (s.local.date(), s.local.hour)) if sample == "hour" else (lambda s: s.local.date())
    best: dict[object, Still] = {}
    for s in lit:
        k = key(s)
        if k not in best or s.brightness > best[k].brightness:
            best[k] = s
    kept = sorted(best.values(), key=lambda s: s.ts)
    if len(lit) > len(kept):
        skipped[f"not the brightest of its {sample}"] = len(lit) - len(kept)
    return kept, skipped


def channel_means(paths: list[Path]) -> np.ndarray:
    """The whole stills' mean R, G and B, 0-255, decoded at 1/8 scale."""
    out = []
    for path in paths:
        with Image.open(path) as im:
            im.draft("RGB", (im.width // 8, im.height // 8))
            out.append(np.asarray(im.convert("RGB"), dtype=np.float64).reshape(-1, 3).mean(0))
    return np.mean(out, axis=0)


def gains(means: list[np.ndarray], mode: str) -> list[np.ndarray | None]:
    """Per frame, what to multiply its R, G, B by to match the run's median frame; None for `off`."""
    if mode == "off" or not means:
        return [None] * len(means)
    m = np.array(means)
    if mode == "exposure":
        level = m.mean(1)
        out = np.repeat((np.median(level) / np.maximum(level, 1e-3))[:, None], 3, axis=1)
    else:
        out = np.median(m, axis=0)[None, :] / np.maximum(m, 1e-3)
    return list(np.clip(out, 1 / MAX_GAIN, MAX_GAIN).astype(np.float32))


def font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """IBM Plex Mono when PIL can find it (installed, or the web app's copy), else PIL's own."""
    for name in FONTS:
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size)


def caption(still: Still, sown: date | None) -> str:
    text = f"{still.local:%b} {still.local.day} · {still.local:%H:%M}"
    return f"{text} · day {(still.local.date() - sown).days}" if sown else text


def out_size(width: int, height: int, pod: bool, size: int) -> tuple[int, int]:
    """Even dimensions (H.264 in yuv420p needs them): a pod's crop fitted in `size` square, a camera `size` wide."""
    scale = size / max(width, height) if pod else size / width
    w, h = max(2, round(width * scale)), max(2, round(height * scale))
    return w - w % 2, h - h % 2


def render(paths: list[Path], box: dict | None, tile: tuple[int, int] | None, gain: np.ndarray | None, text: str,
           side: int) -> Image.Image:
    """One frame: the pod's crop (when `box`) or the whole still, each of `paths` at `tile` (from the first still when
    None; `side` sizes it) stacked top to bottom, evened out by `gain`, captioned top left (a player's controls
    cover the bottom)."""
    tiles = []
    for path in paths:
        with Image.open(path) as im:
            im = im.convert("RGB")
            if box is not None:
                im = im.crop(crop_window(box_to_rect(box, im.width, im.height), im.width, im.height))
            tile = tile or out_size(im.width, im.height, box is not None, side)
            tiles.append(im.resize(tile, Image.Resampling.LANCZOS))
    if len(tiles) == 1:
        im = tiles[0]
    else:
        im = Image.new("RGB", (tile[0], tile[1] * len(tiles)))
        for i, t in enumerate(tiles):
            im.paste(t, (0, i * tile[1]))
    if gain is not None:
        im = Image.fromarray(np.clip(np.asarray(im, dtype=np.float32) * gain, 0, 255).astype(np.uint8))
    w, h = tile
    f = font(max(12, round(min(w, h) / 22)))
    draw = ImageDraw.Draw(im, "RGBA")
    pad = max(4, round(min(w, h) / 60))
    left, top, right, bottom = draw.textbbox((0, 0), text, font=f)
    x, y = pad * 2, pad * 2
    draw.rounded_rectangle((x - pad, y - pad, x + right - left + pad, y + bottom - top + pad), radius=pad, fill=(0, 0, 0, 150))
    draw.text((x - left, y - top), text, font=f, fill=(255, 255, 255, 255))
    return im


def encode(frames: Path, out: Path, fps: int, formats: list[str], binary: str) -> dict[str, int]:
    """`frames/000001.jpg`… into the asked formats in `out`; returns each file's size in bytes."""
    pattern = ["-framerate", str(fps), "-i", str(frames / "%06d.jpg")]
    base = [binary, "-hide_banner", "-loglevel", "error", "-y"]
    done = {}
    for fmt in formats:
        target = out / f"timelapse.{fmt}"
        if fmt == "mp4":
            cmd = [*base, *pattern, "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
                   "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-movflags", "+faststart", str(target)]
        else:
            cmd = [*base, *pattern, "-vf", f"scale='min({GIF_WIDTH},iw)':-2:flags=lanczos,split[a][b];"
                   "[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle", "-loop", "0", str(target)]
        print(f"encoding {target.name}", flush=True)
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode != 0:
            raise RuntimeError(f"ffmpeg failed on {target.name}: {r.stderr.strip()[-500:]}")
        done[fmt] = target.stat().st_size
        print(f"wrote {target.name} ({done[fmt] / 1e6:.1f} MB)", flush=True)
    return done


def make(stills: list[Still], out: Path, *, box: dict | None = None, sown: date | None = None, sample: str = "all",
         fps: int = 12, normalise: str = "off", formats: list[str] | None = None, size: int | None = None,
         unpaired: Counter | None = None) -> dict:
    """Select, render and encode; writes `timelapse.json` beside the videos and returns it. `unpaired`, for both cameras
    stacked: stills left out by `pair` (a round missing one camera), counted with the skips."""
    binary = need_ffmpeg()
    formats = formats or list(FORMATS)
    kept, skipped = select(stills, sample)
    skipped.update(unpaired or {})
    counted = "stills" if unpaired is None else "rounds"
    reasons = ", ".join(f"{n} {why}" for why, n in skipped.most_common()) or "none"
    print(f"{len(stills)} {counted} in range: {len(kept)} frames kept; "
          f"skipped: {reasons}", flush=True)
    if not kept:
        raise SystemExit("no lit stills with a photo here in that range: nothing to make a timelapse of")
    t0 = time.time()
    g = gains([channel_means(s.paths()) for s in kept], normalise)
    side = size or (POD_SIDE if box is not None else BOTH_WIDTH if kept[0].lower else CAMERA_WIDTH)
    out.mkdir(parents=True, exist_ok=True)
    every = max(1, len(kept) // 40)
    with tempfile.TemporaryDirectory(dir=out, prefix="frames-") as tmp:
        frames, tile, dims = Path(tmp), None, (0, 0)
        for i, (s, gain) in enumerate(zip(kept, g, strict=True), 1):
            im = render(s.paths(), box, tile, gain, caption(s, sown), side)
            dims, tile = im.size, (im.width, im.height // len(s.paths()))
            im.save(frames / f"{i:06d}.jpg", quality=95)
            if i % every == 0 or i == len(kept):
                print(f"frame {i}/{len(kept)}", flush=True)
        files = encode(frames, out, fps, formats, binary)
    doc = {"frames": len(kept), "stills": len(stills), "of": counted, "skipped": dict(skipped), "fps": fps, "seconds": round(len(kept) / fps, 1),
           "size": list(dims), "sample": sample, "normalise": normalise, "files": files,
           "first": kept[0].ts, "last": kept[-1].ts, "sown": sown.isoformat() if sown else None}
    (out / "timelapse.json").write_text(json.dumps(doc, indent=2) + "\n")
    print(f"done in {time.time() - t0:.0f} s: {len(kept)} frames at {fps} fps, {doc['seconds']} s long", flush=True)
    return doc


def _day(text: str | None) -> date | None:
    if not text:
        return None
    try:
        return date.fromisoformat(text[:10])
    except ValueError as e:
        raise ValueError(f"not a date: {text!r} (YYYY-MM-DD)") from e


def check(p: dict) -> dict:
    """A request from the web app, checked: what the job's command line gets. Raises ValueError on anything off."""
    slot, camera = p.get("slot"), p.get("camera")
    if slot is not None:
        slot = int(slot)
        if not 1 <= slot <= 30:
            raise ValueError("pods are 1-30")
        camera = next(c for c in CAMERAS if slot in camera_slots(c))
    elif camera not in SCOPES:
        raise ValueError("pick a pod, a camera (upper or lower) or both")
    sample, normalise = p.get("sample") or "hour", p.get("normalise") or "off"
    if sample not in SAMPLES:
        raise ValueError(f"sample is one of {', '.join(SAMPLES)}")
    if normalise not in NORMALISE:
        raise ValueError(f"normalise is one of {', '.join(NORMALISE)}")
    fps = int(12 if p.get("fps") is None else p["fps"])
    if not 1 <= fps <= 60:
        raise ValueError("fps is 1-60")
    formats = [f for f in FORMATS if f in (p.get("formats") or FORMATS)]
    if not formats:
        raise ValueError("pick MP4, GIF or both")
    first, last = _day(p.get("from")), _day(p.get("to"))
    if first and last and first > last:
        raise ValueError("the range ends before it starts")
    need_ffmpeg()
    return {"slot": slot, "camera": camera, "from": first.isoformat() if first else None, "to": last.isoformat() if last else None,
            "sample": sample, "fps": fps, "normalise": normalise, "formats": formats}


def argv(export: str, p: dict) -> list[str]:
    args = ["-m", "research.timelapse", "--export", export, "--sample", p["sample"], "--fps", str(p["fps"]),
            "--normalise", p["normalise"], "--formats", ",".join(p["formats"]), "--out", "{out}"]
    args += ["--slot", str(p["slot"])] if p["slot"] else ["--camera", p["camera"]]
    for k in ("from", "to"):
        if p[k]:
            args += [f"--{k}", p[k]]
    return args


def title(p: dict) -> str:
    if p["slot"]:
        what, start = f"pod {p['slot']} ({p['camera']})", p["from"] or "sowing"
    else:
        what, start = "both cameras" if p["camera"] == "both" else f"{p['camera']} camera", p["from"] or "start"
    return f"Timelapse of {what}, {start} to {p['to'] or 'end'}"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--export", required=True, help="export name under data/exports")
    ap.add_argument("--slot", type=int, help="one pod (its crop); else --camera")
    ap.add_argument("--camera", choices=SCOPES, help="a whole camera's frame, or both stacked")
    ap.add_argument("--from", dest="first", help="first local day, YYYY-MM-DD (default: sowing for a pod, else the export's start)")
    ap.add_argument("--to", dest="last", help="last local day, YYYY-MM-DD (default: the export's end)")
    ap.add_argument("--sample", choices=SAMPLES, default="hour", help="every lit still, or the brightest of each hour or day")
    ap.add_argument("--fps", type=int, default=12)
    ap.add_argument("--normalise", choices=NORMALISE, default="off", help="even out exposure, or exposure and white balance")
    ap.add_argument("--formats", default="mp4,gif")
    ap.add_argument("--size", type=int, help=f"a pod's side ({POD_SIDE}) or a camera's width ({CAMERA_WIDTH}; {BOTH_WIDTH} stacked) in pixels")
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()

    from . import images, store

    data = store.load(a.export)
    camera = next(c for c in CAMERAS if a.slot in camera_slots(c)) if a.slot else a.camera
    if camera is None:
        raise SystemExit("--slot or --camera")
    pod = next((p for p in data.export.pods if p["slot"] == a.slot), {}) if a.slot else {}
    sown = _day(pod.get("plantedAt"))
    first = _day(a.first) or sown
    last = _day(a.last)
    plant = f" ({pod['plant']})" if pod.get("plant") else ""
    what = f"pod {a.slot}{plant} on the {camera} camera" if a.slot else "both cameras" if camera == "both" else f"the {camera} camera"
    print(f"timelapse of {what}, {first or 'the start'} to {last or 'the end'}{f'; sown {sown}' if sown else ''}", flush=True)
    by: dict[str, list[Still]] = {c: [] for c in CAMERAS}
    for c in data.export.captures:
        if c["camera"] not in by or camera not in (c["camera"], "both"):
            continue
        local = datetime.fromisoformat(c["ts"].replace("Z", "+00:00")).astimezone(data.tz)
        if (first and local.date() < first) or (last and local.date() > last):
            continue
        path = data.export.image_path(c)
        by[c["camera"]].append(Still(c["id"], c["ts"], local, path, images.brightness(path) if path else None))
    images.flush()
    stills, unpaired = pair(by["upper"], by["lower"]) if camera == "both" else (by[camera], None)
    box = data.export.regions[camera][a.slot] if a.slot else None
    make(stills, a.out, box=box, sown=sown, sample=a.sample, fps=a.fps, normalise=a.normalise,
         formats=[f for f in a.formats.split(",") if f in FORMATS], size=a.size, unpaired=unpaired)


if __name__ == "__main__":
    sys.exit(main())
