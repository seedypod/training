"""Contact sheets for labelling pod crops with any vision model (or a person): `python -m research.sheets --help`.

Writes numbered grids of crops (`sheet-0001.jpg`, ...), `manifest.json` mapping every tile back to its still and pod,
and `INSTRUCTIONS.md`, the brief a labeller works from. Its answers come back with
`python -m research.labels import --labeller NAME --sheets DIR answers.jsonl`, then get reviewed in Research.
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from seedypod_training.preprocess import crop_window
from seedypod_training.regions import camera_slots

from . import labels, store, timeline

INSTRUCTIONS = """# Label pod crops

Each sheet is a grid of numbered tiles. Every tile is one pod of a Gardyn hydroponic tower, cropped from a camera
still and scaled up, so it is often soft or blurry. Label only the cup nearest the middle of the tile; parts of
neighbouring pods or leaves may show at the edges.

What things look like on this tower:

- A **cap**: a smooth white disc filling the cup's opening, with one short dark slot across it. Nothing else.
- A **yCube** (seed sponge): a square, dark brown-grey window in the cup, usually with a printed name above it and a
  row of five dots (rings) below it.
- **Seed leaves**: one to a few small, round, bright green blobs or specks on the dark yCube, inside its square.
- **True leaves**: green leaves with their own shape (long, toothed, lobed or broad) that reach past the yCube's
  square, often out over the white cup or beyond the tile.

Give every tile exactly one label:

- `empty`: a cap, as above. No yCube is visible.
- `seeded`: a yCube with no green on it at all.
- `sprouted`: green specks or seed leaves on the yCube, but still within its square.
- `growing`: true leaves showing, not only round seed leaves; they often reach past the yCube's square.
- `ready`: a full, dense plant covering the cup, ready to harvest.
- `unhealthy`: yellow, brown, wilted or rotting leaves dominate.
- `unclear`: you can't see the cup (out of frame, side-on, covered, glare, too dark).

If the sheet says "one pod over time", its tiles are the same pod, oldest first, each captioned with its date. A plant
only moves forward (empty, seeded, sprouted, growing, ready) unless someone replants or moves the pod, which shows as a
sudden change (for example a plant replaced by a cap). Use that: a tile that looks less grown than the one before it
is usually blur, not a plant shrinking. Label each tile from what it shows, using its neighbours to settle doubt.

If `reference.jpg` exists, look at it first: it shows crops a person labelled, captioned with their label.

Prefer `unclear` to a guess. Write one JSON object per tile, one per line, to `answers.jsonl` in this folder:

```
{"sheet": "sheet-0001", "index": 1, "label": "sprouted", "confidence": 0.8}
```

`confidence` is your own 0-1 estimate for that tile: high for a clear cap or plant, low for a blurry or borderline
one. Don't give every tile the same number; it decides which tiles a person checks first. Label every tile on every
sheet you were given.
"""


def select(export_name: str, every_hours: float, planted_only: bool, gold: bool, skip: str | None) -> list[tuple[dict, int]]:
    """(capture, slot) pairs: lit stills only, at most one per pod every `every_hours`, oldest first."""
    data = store.load(export_name)
    planted = {p["slot"] for p in data.export.pods if p.get("plant")}
    done = set(labels.candidates(skip)) if skip else set()
    out = []
    for camera in ("upper", "lower"):
        caps = timeline.lit(data, camera)
        for slot in camera_slots(camera):
            if planted_only and not gold and slot not in planted:
                continue
            last = None
            for cap in caps:
                key = (cap["id"], slot)
                if key in done or (gold and key not in data.labels):
                    continue
                t = datetime.fromisoformat(cap["ts"].replace("Z", "+00:00"))
                if not gold and last is not None and (t - last).total_seconds() < every_hours * 3600:
                    continue
                last = t
                out.append((cap, slot))
    return out


def _tile(data: store.Loaded, cap: dict, slot: int, tile: int) -> Image.Image:
    rgb = data.export.image(cap)
    h, w = rgb.shape[:2]
    x0, y0, x1, y1 = crop_window(data.rect(cap, slot, w, h), w, h)
    crop = Image.fromarray(rgb[y0:y1, x0:x1])
    # Pod windows are often ~100 px: scale up to fill the tile, so a labeller sees the detail it has.
    scale = tile / max(crop.width, crop.height)
    return crop.resize((max(1, round(crop.width * scale)), max(1, round(crop.height * scale))), Image.Resampling.LANCZOS)


def _font(size: int) -> ImageFont.ImageFont:
    try:
        return ImageFont.truetype("Helvetica", size)
    except OSError:
        return ImageFont.load_default()


def _grid(data: store.Loaded, items: list[tuple[dict, int, str, str | None]], tile: int, title: str | None) -> Image.Image:
    """Tiles of (capture, slot, corner text, caption), four across, with an optional title bar."""
    cols, pad, head = 4, 6, 40 if title else 0
    rows = (len(items) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * tile + (cols + 1) * pad, head + rows * tile + (rows + 1) * pad), (20, 20, 20))
    draw = ImageDraw.Draw(sheet)
    big, small = _font(28), _font(20)
    if title:
        draw.text((pad + 4, 8), title, fill=(255, 255, 255), font=big)
    for i, (cap, slot, corner, caption) in enumerate(items):
        crop = _tile(data, cap, slot, tile)
        cx, cy = pad + (i % cols) * (tile + pad), head + pad + (i // cols) * (tile + pad)
        sheet.paste(crop, (cx + (tile - crop.width) // 2, cy + (tile - crop.height) // 2))
        w = draw.textlength(corner, font=big) + 14
        draw.rectangle((cx, cy, cx + w, cy + 36), fill=(0, 0, 0))
        draw.text((cx + 7, cy + 2), corner, fill=(255, 255, 255), font=big)
        if caption:
            cw = draw.textlength(caption, font=small) + 12
            draw.rectangle((cx, cy + tile - 28, cx + cw, cy + tile), fill=(0, 0, 0))
            draw.text((cx + 6, cy + tile - 26), caption, fill=(255, 255, 255), font=small)
    return sheet


def recheck(export_name: str, labeller: str, below: float, classes: set[str]) -> list[tuple[dict, int]]:
    """The crops a first labeller was unsure of, for a second, stronger one: confidence under `below`, or a label in
    `classes` (e.g. the hard ones, and unclear). By pod, then time, like `select`."""
    data = store.load(export_name)
    picks = []
    for (cid, slot), c in labels.candidates(labeller).items():
        cap = data.captures.get(cid)
        if cap is not None and ((c.get("confidence") if c.get("confidence") is not None else 0) < below or c["label"] in classes):
            picks.append((cap, slot))
    return sorted(picks, key=lambda p: (p[1], p[0]["ts"]))


def reference(export_name: str, out: Path, per_class: int) -> set[tuple[str, int]]:
    """reference.jpg: the newest `per_class` crops of each label a person gave on the unit (the clearest: a plant is
    furthest along then). Returns their keys, so they can be left out of what gets labelled and scored."""
    data = store.load(export_name)
    lit_ids = {c["id"] for cam in ("upper", "lower") for c in timeline.lit(data, cam)}
    by_label: dict[str, list[tuple[str, int]]] = {}
    for (cid, slot), row in sorted(data.labels.items(), key=lambda kv: kv[1]["ts"]):
        if cid in lit_ids:
            by_label.setdefault(row["label"], []).append((cid, slot))
    items, keys = [], set()
    for label in labels.LABELS:
        for cid, slot in by_label.get(label, [])[-per_class:]:
            items.append((data.captures[cid], slot, label, None))
            keys.add((cid, slot))
    if items:
        out.mkdir(parents=True, exist_ok=True)
        _grid(data, items, 224, "Reference: labelled by a person").save(out / "reference.jpg", quality=90)
    return keys


def render(export_name: str, picks: list[tuple[dict, int]], out: Path, per: int = 16, tile: int = 224, by_pod: bool = False) -> dict:
    """Sheets of numbered crops. `by_pod`: one pod per sheet (or several, for a long run), oldest first, each tile dated."""
    data = store.load(export_name)
    out.mkdir(parents=True, exist_ok=True)
    chunks: list[list[tuple[dict, int]]] = []
    if by_pod:
        for slot in sorted({s for _, s in picks}):
            mine = [p for p in picks if p[1] == slot]
            chunks += [mine[i:i + per] for i in range(0, len(mine), per)]
    else:
        chunks = [picks[i:i + per] for i in range(0, len(picks), per)]
    manifest = {"export": export_name, "per": per, "byPod": by_pod, "sheets": {}}
    for n, chunk in enumerate(chunks, start=1):
        name = f"sheet-{n:04d}"
        title = f"One pod over time: pod {chunk[0][1]}, oldest first" if by_pod else None
        items = [(cap, slot, str(i), data.day(cap["ts"])[5:] + " " + datetime.fromisoformat(cap["ts"].replace("Z", "+00:00"))
                  .astimezone(data.tz).strftime("%H:%M") if by_pod else None) for i, (cap, slot) in enumerate(chunk, start=1)]
        _grid(data, items, tile, title).save(out / f"{name}.jpg", quality=90)
        manifest["sheets"][name] = [{"index": i, "captureId": cap["id"], "slot": slot} for i, (cap, slot) in enumerate(chunk, start=1)]
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n")
    (out / "INSTRUCTIONS.md").write_text(INSTRUCTIONS)
    return manifest


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--export", required=True, help="An export's name under data/exports")
    ap.add_argument("--out", type=Path, required=True, help="Folder for the sheets, e.g. data/sheets/haiku-pilot")
    ap.add_argument("--every", type=float, default=3, help="Hours between crops of the same pod (default 3; 0 = every lit still)")
    ap.add_argument("--all-pods", action="store_true", help="Include pods with nothing planted on record")
    ap.add_argument("--gold", action="store_true", help="Only crops the unit has a human label for, to measure a labeller")
    ap.add_argument("--skip", help="Leave out crops this labeller already has candidates for")
    ap.add_argument("--per", type=int, default=16, help="Tiles per sheet")
    ap.add_argument("--limit", type=int, default=0, help="At most this many crops (0 = all)")
    ap.add_argument("--by-pod", action="store_true", help="One pod per sheet, oldest first, each tile dated")
    ap.add_argument("--reference", type=int, default=0, help="Add reference.jpg with this many person-labelled crops per label")
    ap.add_argument("--recheck", help="Instead: only the crops this labeller was unsure of (see --below and --classes)")
    ap.add_argument("--below", type=float, default=0.7, help="With --recheck: its confidence under this")
    ap.add_argument("--classes", default="sprouted,growing,unclear", help="With --recheck: or any of these labels")
    args = ap.parse_args(argv)
    if args.recheck:
        picks = recheck(args.export, args.recheck, args.below, {c.strip() for c in args.classes.split(",") if c.strip()})
    else:
        picks = select(args.export, args.every, not args.all_pods, args.gold, args.skip)
    if args.reference:
        shown = reference(args.export, args.out, args.reference)
        picks = [p for p in picks if (p[0]["id"], p[1]) not in shown]
    if args.limit:
        picks = picks[:args.limit]
    m = render(args.export, picks, args.out, args.per, by_pod=args.by_pod)
    print(f"wrote {len(m['sheets'])} sheets with {len(picks)} crops to {args.out}")


if __name__ == "__main__":
    main()
