# Training

`seedypod/training`: off-device training for the models seedypod runs on the unit.
The first is **pod-state**, a small CNN that names each pod `empty`, `sprouted`,
`growing`, `ready` or `unhealthy` from its crop of a camera still.

The unit, a Pi Zero W, has no runtime for ONNX, so core runs the model in plain
TypeScript from a weights file ([ADR 0019](https://github.com/seedypod/core/blob/dev/docs/adr/0019-pluggable-capture-analysis.md),
2026-11-09 amendment). This repository fits the model in PyTorch and writes that file.
Core's [Capture analysis](https://github.com/seedypod/core/blob/dev/docs/ANALYSIS.md#the-learned-pod-state-analyser)
guide covers the on-device side.

## Setup

Install [uv](https://docs.astral.sh/uv/), then:

```sh
uv sync --locked
```

`uv.lock` pins Python 3.11, PyTorch (CPU wheels on Linux), NumPy and Pillow.

## Research

Research is a local web app for everything that's too heavy for the unit: browse a month of stills
with every pod's box, label and readings, follow one pod day by day, chart the sensors, train
models and watch their loss, run any model on any still, and compare models with the unit's own
analysers against human labels. It runs on your machine and keeps everything under `data/`.

```sh
(cd web && pnpm install && pnpm build)   # once, and after pulling web changes
uv run --locked python -m research         # http://127.0.0.1:8765
```

- **Sync & settings** copies new photos off the unit with rsync over SSH (key-only login, e.g.
  `seedypod@seedypod.local`) and downloads a dataset export without photos. Both are reads.
- **Stills**, **One pod**, **Labels** and **Sensors** read the chosen export. A still shows each
  pod's box coloured by its human label, the unit's pod-state reading, a local model's reading or
  leaf cover, with every class probability on hover.
- **Train** builds its form from `scripts/train.py`'s options and runs it as its own process.
  **Runs** follows the log and loss, then shows `report.json`.
- **Models** lists every run's weights file and any you import (core's shipped model is one
  click). **Evaluate** scores selected models, the unit's pod-state analysers and the leaf-cover
  rules on every lit crop; the result compares them against human or weak labels, can drop stills
  inside a model's training window, and opens the crops behind any cell of a confusion matrix.
  **Upload** sends a model to the unit's registry (it writes to the unit: it asks for the ingest
  token each time and never stores it).
- **Make timelapse** (One pod, Stills, Overview) renders one pod's crop, one camera or both cameras
  stacked over a range of days into an MP4 and a GIF in the run's folder, from the lit stills, one an
  hour or the brightest of each day, captioned with the date, time and day since sowing. It needs
  ffmpeg (`brew install ffmpeg`); `python -m research.timelapse --help` makes one from the shell.

### Labelling off the unit

A good classifier needs thousands of labels; the unit's Teach screen gives tens a day. Research lets any
labeller propose labels in bulk and you verify them:

```sh
uv run --locked python -m research.sheets --export <export> --out data/sheets/batch-1   # numbered grids + INSTRUCTIONS.md
# a vision model (e.g. Claude Haiku from Claude Code) or a person writes data/sheets/batch-1/answers.jsonl
uv run --locked python -m research.labels import --labeller claude-haiku-5-5 --sheets data/sheets/batch-1 data/sheets/batch-1/answers.jsonl
```

`--gold` makes sheets of only the crops the unit already has human labels for, to measure a labeller before
trusting it (`python -m research.labels score --labeller NAME --export EXPORT`); `--by-pod` puts one pod per sheet,
oldest first and dated, so a labeller can use the order; `--reference 3` adds `reference.jpg` with three
person-labelled crops per label (left out of the sheets); `--every` (hours, default 3) thins near-identical hourly stills; `--skip <labeller>` leaves out what
it already did. **Review labels** shows the proposals by pod and time, six pods a page: arrows move, Space or a click
selects, then A accepts, 1–6 sets a label, X marks a crop nobody can tell, and U (or ⌘Z) undoes the last batch.
Decisions go to `data/labels/` (append-only: undo appends a retraction), and verified labels train
like the unit's own (`--labels-file`); the unit's label wins where both exist. Only models go back to the unit.

A cascade works best: a cheap model labels everything, a stronger one rechecks only what it was unsure of
(`--recheck <labeller>`: confidence under `--below`, default 0.7, or a label in `--classes`, default
sprouted, growing and unclear), and you review against both. On the reference unit's 180 human-labelled crops,
Claude Haiku alone matched 81 %, Sonnet 86 %, and Haiku then Sonnet on Haiku's 86 unsure crops 86 %. Where they
disagreed (13), Sonnet matched the person 11 times. In **Review labels**, pick the second labeller as B,
"Compared with": go through **Disagree** first, check the hard classes, look through a page of **Agree**, then accept
all agreed in one go.

It has no login, so it listens on 127.0.0.1 only. `RESEARCH_DATA` moves its data folder. For work
on the web app, run `pnpm dev` in `web/` (port 5173, proxying the API on 8765) next to
`python -m research --reload`. To add a trainer, give its script an argparse `parser()` and list it
in `research/trainers.py`.

## Train

```sh
uv run --locked python scripts/train.py --pod seedypod.local --days 30 --version 2 --revision my-model-2026-12
```

`--pod` downloads a dataset export with photos from the unit (`GET /api/datasets/export`,
read-only; it is a Pi Zero, so it takes a minute). `--export` takes an export you already
downloaded (the tar or its unpacked folder). Over the unit's Wi-Fi the photos are most of
the wait, so an export made without them (`images=0`) plus `--images <folder>` of
`<captureId>.jpg` copied with rsync from `/opt/seedypod/data/captures` is quicker to refresh.
Everything lands in `--out` (default
`data/run/`, ignored by Git):

- `pod-state.json`: the weights file core reads.
- `report.json`: label counts, held-out scores for the model and for the rule-based
  analysers, and the confusion matrices.

## Put it on a unit

Upload it as a model revision (core #186). It needs the unit's result ingest token
(**Settings → Off-device storage and analysis**) and the file's SHA-256:

```sh
curl -X POST "http://seedypod.local/api/models?sha256=$(shasum -a 256 data/run/pod-state.json | cut -d' ' -f1)&enable=1" \
  -H "Authorization: Bearer $SEEDYPOD_INGEST_TOKEN" --data-binary @data/run/pod-state.json
```

An agent can do the same with core's MCP `upload_model`. An enabled revision runs on every
capture as `pod-state-<revision>`, beside the shipped model and the rule-based analysers on
the Analysis screen. `set_model` (or `PATCH /api/models/{id}`) enables, disables or makes a
revision primary; `reset` goes back to the shipped model and `rollback` undoes the newest
change. Uploading writes to the unit, so ask its owner first.

To ship a model with every unit instead, replace `models/pod-state.json` in a core PR, with
a new `--version` so its results sit beside the previous model's.

## Labels

Labels come from the export, in this order:

1. **Human labels** (core #184): `labels.jsonl`, one row per pod a grower tagged, with the
   pixel crop (`region`) and box (`box`) core used. `seeded` (nothing visible yet) trains as
   `empty`; the model has no class for it.
2. **Weak labels** (`seedypod_training/weak_labels.py`) for everything else: whether the pod
   was planted by the still's date and how long before (`pods.json`), and the rule-based
   analysers' leaf cover (`analyses.jsonl`). A pod nobody planted that reads 0.5 % cover or
   less is `empty`; a planted one with cover is `sprouted`, `growing` or, past its harvest
   days, `ready`. The rules abstain when the signals disagree, skip stills taken with the
   light off, and never say `unhealthy`.
3. **Synthetic plants** (`seedypod_training/synth.py`) for any class with fewer than 30 real
   examples: leaves drawn onto real empty-pod crops, growing in number and size from
   `sprouted` to `ready`, yellow-brown for `unhealthy`. `--no-synthetic` turns this off.

### The shipped bootstrap model

Core ships `bootstrap-2026-11`, trained on 2026-11-09 from the reference unit's first
2.5 days of photos, before anyone had labelled a pod and before any pod had sprouted. So
every real crop was weakly labelled `empty`, and the other four classes are synthetic.
It is a baseline to beat, not a validated classifier. Its held-out scores:

| Held-out set | Crops | Model accuracy | Rule-based accuracy |
|---|---|---|---|
| Real stills (weakly labelled, all `empty`) | 252 | 99.6 % | 100 % |
| Synthetic plants on those stills (all five classes) | 1,260 | 88.9 % (macro F1 0.89) | 48.6 % (macro F1 0.44) |

Per class on the synthetic set the model recalls `empty` 99.6 %, `sprouted` 73 %,
`growing` 94 %, `ready` 100 % and `unhealthy` 78 %. It was trained for 24 epochs
(`--epochs 24 --revision bootstrap-2026-11`). Of 1,530 pod crops from 102 stills, 1,230 from
83 lit stills were weakly labelled `empty` (953 unplanted, 277 seeded too recently to sprout)
and 300 skipped (285 from stills taken with the light off, 15 with cover where none was
expected). The newest 20 % of those stills were held out.

Real held-out crops are the newest 20 % of stills. The rule-based analysers score 100 % on
them because they made those labels. Synthetic scores only say the model learned the
painted plants; they say nothing about real seedlings. The photos themselves are not in this
repository and never will be.

## Parity with core

`scripts/make_parity_fixture.py` writes the fixture core's parity test reads: a seeded
(untrained) network, a synthetic still, and PyTorch's preprocessed inputs, logits and
probabilities for four pod boxes. Core checks its TypeScript forward pass against it
within 1e-4, so its CI needs no Python:

```sh
uv run --locked python scripts/make_parity_fixture.py ../core/src/vision/tests/parity/pod-state-parity.json
```

Regenerate it whenever `preprocess.py` or `model.py` changes, together with the matching
change in core's `src/vision/podState.ts` or `src/vision/cnn.ts`.

## Checks

```sh
uv run --locked ruff check .
uv run --locked python -m unittest discover -s tests -v
(cd web && pnpm install --frozen-lockfile && pnpm build)
```

The tests use synthetic exports only, including a one-epoch end-to-end training run.
