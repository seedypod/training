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
still: a round white cup in a white column, seen from an angle, sometimes with a plant growing out of it. Parts of
neighbouring pods or leaves may show at the edges; label only the cup nearest the middle of the tile.

Give every tile exactly one label:

- `empty`: a capped cup, no yCube (the square seed sponge) and nothing growing.
- `seeded`: a yCube is in the cup, but nothing green is visible yet.
- `sprouted`: only seed leaves, the first pair of small rounded leaves, or a tiny green shoot.
- `growing`: true leaves (the plant's own leaf shape), from a small plant to a large one.
- `ready`: a full, dense plant that looks ready to harvest.
- `unhealthy`: yellow, brown, wilted or rotting leaves dominate.
- `unclear`: the cup can't be seen (out of frame, covered, glare, too dark) or you can't tell.

Prefer `unclear` to a guess. Write one JSON object per tile, one per line, to `answers.jsonl` in this folder:

```
{"sheet": "sheet-0001", "index": 1, "label": "sprouted", "confidence": 0.8}
```

`confidence` is your own 0-1 estimate. Label every tile on every sheet you were given.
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


def render(export_name: str, picks: list[tuple[dict, int]], out: Path, per: int = 16, tile: int = 224) -> dict:
    data = store.load(export_name)
    out.mkdir(parents=True, exist_ok=True)
    cols = 4
    try:
        font = ImageFont.truetype("Helvetica", 28)
    except OSError:
        font = ImageFont.load_default()
    manifest = {"export": export_name, "per": per, "sheets": {}}
    for n, start in enumerate(range(0, len(picks), per), start=1):
        chunk = picks[start:start + per]
        rows = (len(chunk) + cols - 1) // cols
        sheet = Image.new("RGB", (cols * tile + (cols + 1) * 6, rows * tile + (rows + 1) * 6), (20, 20, 20))
        draw = ImageDraw.Draw(sheet)
        name = f"sheet-{n:04d}"
        tiles = []
        for i, (cap, slot) in enumerate(chunk, start=1):
            rgb = data.export.image(cap)
            h, w = rgb.shape[:2]
            x0, y0, x1, y1 = crop_window(data.rect(cap, slot, w, h), w, h)
            crop = Image.fromarray(rgb[y0:y1, x0:x1])
            # Pod windows are often ~100 px: scale up to fill the tile, so a labeller sees the detail it has.
            scale = tile / max(crop.width, crop.height)
            crop = crop.resize((max(1, round(crop.width * scale)), max(1, round(crop.height * scale))), Image.Resampling.LANCZOS)
            cx, cy = 6 + ((i - 1) % cols) * (tile + 6), 6 + ((i - 1) // cols) * (tile + 6)
            sheet.paste(crop, (cx + (tile - crop.width) // 2, cy + (tile - crop.height) // 2))
            draw.rectangle((cx, cy, cx + 44, cy + 36), fill=(0, 0, 0))
            draw.text((cx + 6, cy + 2), str(i), fill=(255, 255, 255), font=font)
            tiles.append({"index": i, "captureId": cap["id"], "slot": slot})
        sheet.save(out / f"{name}.jpg", quality=90)
        manifest["sheets"][name] = tiles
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
    args = ap.parse_args(argv)
    picks = select(args.export, args.every, not args.all_pods, args.gold, args.skip)
    if args.limit:
        picks = picks[:args.limit]
    m = render(args.export, picks, args.out, args.per)
    print(f"wrote {len(m['sheets'])} sheets with {len(picks)} crops to {args.out}")


if __name__ == "__main__":
    main()
