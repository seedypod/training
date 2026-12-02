# Leaf cover rules v3

A better rule-based leaf cover reader, prototyped here (`seedypod_training/cover.py`) and scored against
the human pod labels, to port to core. Research shows it as the reader `rules-v3` ("Leaf cover rules v3")
next to the old `rules`.

Data: export `seedypod-gardyn-20261102-20261202` (892 stills, 709 lit), its 200 human labels, 192 of
them on lit stills (22 stills: 158 empty incl. `seeded`, 21 sprouted, 13 growing, no ready).

## 1. The port of core's analysers, and parity

`cover.py` mirrors core `dev` (`src/vision/greenArea.ts`: `isGreen`, `isLeafColour`, `coverByPod`;
`src/vision/analyzer.ts`: `excessGreen`, `otsu`, `plantMask`). Blobs are labelled by run-length union-find
rather than core's pixel flood fill; `tests/test_pipeline.py` checks it against a flood fill.

Against the 13,278 v2 readings per analyser the unit stored in the export:

| Decoder | Exact (to 0.001) | Within 0.001 | Mean abs diff | Max |
|---|---|---|---|---|
| jpeg-js 0.4.4 (core's own, via Node) | 99.37 % | 99.52 % | 0.00003 | 0.030 |
| Pillow (libjpeg-turbo), what Research uses | 91.3 % | 95.5 % | 0.0002 | 0.037 |

- With core's decoder every Otsu threshold matches, and every mismatch (84 readings on 69 stills) is on
  the lower camera before 2026-11-22 21:03 UTC, mostly slots 17, 21, 22 and 26; the 102 lower stills since
  are all exact. That fits the lower camera's boxes having moved then: the export carries only today's
  boxes, and the unit scored older stills on the old ones.
- With Pillow the gap is the decoder: libjpeg upsamples chroma smoothly and jpeg-js repeats it, so pixel
  values differ by a step or two and pixels near the gate's edges flip. Good enough to study the
  algorithm on; a parity fixture for core would need jpeg-js-decoded pixels.
- `exg-otsu` and `green-threshold` agree on every still because the leaf gate makes the excess-green test
  redundant: with green the largest channel, 2G − R − B ≥ max − min ≥ 0.35 · max ≥ 24.5, which already
  clears `isGreen`'s 20 and Otsu's floor of 138 (ExG ≥ 22). Otsu rose above the floor on 11 % of stills
  but never moved a reading.

## 2. Why the cover jumps

Pods 22, 16, 6 and 10 (planted, with human sprouted or growing labels), and the growing pods 3, 19, 26
that read near 0. Per pod and per pair of consecutive lit stills at steady brightness, each change split
into parts (the scripts and overlay images stayed in a scratch folder: photos never go into Git):

- **Not attribution.** Across these pods no counted blob was ever given to another pod, and cover with
  attribution switched off (every blob ≥ MIN_BLOB counts) jitters exactly as much (median |Δ| 0.0030 vs
  0.0030 on pod 22, 0.0027 vs 0.0027 on pod 16). Specks under MIN_BLOB are 0.1–0.9 % of a box.
- **The colour gate, mostly.** Real leaves under this light sit right at v2's saturation edge: moving
  it from 0.30 to 0.40 · max changes pod 22's cover by 1.7 × its median value and pod 16's by 2.2 ×, so a
  small shift in rendering moves the reading a lot. Pale or shaded leaves fail outright: the onion leaves of pod 3 fail `max ≥ 70`, the pale
  leaves of pods 19 and 26 fail `span ≥ 0.35 max`, so growing pods read 0–0.04 and the rules call them
  empty or sprouted (growing recall 0).
- **The image.** Two kinds of change, both outside the algorithm:
  - *Camera rendering at night.* From about 23:00 to 04:00 local the camera's white point turns warm
    (blue/green 0.83–0.88 instead of 0.99), the light is dimmer and the stills noisier (JPEGs grow from
    ~115 KB to ~190 KB). v2 reads 0.43 of the same pod's daytime cover in those stills (median over pod-days;
    0.39 for the unit's own values), and ~0 in the dimmest (brightness 0.20–0.28).
  - *The scene.* The pod 22 example: 01:03 and 02:03 UTC on Nov 22 show a leafy plant filling the cup
    (v2 0.047, 0.050); from 03:03 the cup holds a different pod with one leaf and its card showing (v2
    0.013 → 0.004): pods were moved, as they often are (pods 16 and 22 also swapped on Nov 21). 07:03 is the
    first warm night still (v2 back to 0.046, mostly noise speckle and yellowed edges).

## 3. Variants

Each scored on the 192 labels (`seeded` counts as empty) with `seedypod_training.evaluate.scores`:

- **Fixed thresholds**: the rules' own (empty ≤ 0.5 %, sprouted < 8 %, growing < 35 %, ready ≥ 35 %).
- **LOPO**: leave one pod out. Thresholds (empty cut from 0–5 %, sprouted/growing cut from 0.5–35 %;
  ready stays at 35 %, no ready labels) fitted for macro F1 on the other pods' labels, scored on the held-out
  pod; never fitted and scored on the same labels. "Per camera" fits each camera's thresholds on that
  camera's other pods only. "w/o 6" drops six `growing` labels on the lower camera at 2026-11-11 03:00, which
  name pods holding a seed card and no visible plant (they predate the `seeded` label).
- **Jitter**: consecutive lit stills of a camera ≤ 1.6 h apart with brightness within 0.02, on the 14
  pods that have a sprouted or growing label, since Nov 15, where either reading is ≥ 0.5 %. Median |Δ|,
  median |Δ| / mean of the pair, and the share of pairs whose class changes (at that variant's fitted
  thresholds; pair counts differ because looser gates see more plants).
- **Night/day**: per planted pod and day, median cover of warm-white stills over median of neutral ones
  (1 is ideal; only meaningful before smoothing).

| Variant | F1, fixed thr | F1, LOPO | recall empty / sprouted / growing (LOPO) | F1, LOPO per camera | F1, LOPO w/o 6 | jitter med abs | rel | class flips | night/day |
|---|---|---|---|---|---|---|---|---|---|
| Old rules (the unit's values) | 0.426 | 0.358 | 1.00 / 0.10 / 0.00 | 0.573 | 0.364 | 0.005 | 0.164 | 16.3 % | 0.39 |
| v2 port (Pillow) | 0.423 | 0.358 | 1.00 / 0.10 / 0.00 | 0.570 | 0.363 | 0.005 | 0.154 | 15.5 % | 0.43 |
| a. v2 + fitted thresholds | — | 0.358 | as above | 0.570 | 0.363 | | | | |
| e. v2 + 24 h median | 0.400 | 0.398 | 1.00 / 0.10 / 0.08 | 0.560 | 0.425 | 0.0004 | 0.016 | 2.6 % | |
| e′. v2 + persistence (min of 2) | 0.426 | 0.335 | 1.00 / 0.05 / 0.00 | 0.520 | 0.340 | 0.0027 | 0.074 | 13.1 % | |
| Relaxed gate, no white balance | 0.640 | 0.621 | 0.97 / 0.52 / 0.23 | 0.471 | 0.702 | 0.0048 | 0.128 | 14.1 % | 0.73 |
| b. White-balanced gate | 0.651 | 0.617 | 0.98 / 0.48 / 0.23 | 0.466 | 0.698 | 0.0048 | 0.121 | 15.3 % | 1.00 |
| c. b + per-pod baseline | 0.646 | 0.617 | 0.98 / 0.48 / 0.23 | 0.466 | 0.698 | 0.0048 | 0.119 | 15.1 % | 0.92 |
| d. b + soft attribution | 0.646 | 0.623 | 0.99 / 0.48 / 0.23 | 0.466 | 0.704 | 0.0048 | 0.121 | 14.8 % | 0.92 |
| **b + e: rules v3** | 0.641 | **0.657** | 0.98 / 0.62 / 0.23 | 0.574 | **0.742** | **0.0006** | **0.014** | **2.8 %** | |
| b + d + e | 0.647 | 0.657 | 0.98 / 0.62 / 0.23 | 0.594 | 0.742 | 0.0006 | 0.014 | 2.8 % | |

(c and d ran on b's floating-point prototype, which scores the same as b but corrects night stills a little
less, 0.92.)

What each did:

- **a. Fitted thresholds** can't rescue v2: its covers for sprouted and growing pods overlap empty ones at
  0–1 %, and LOPO picks cuts that fail on the held-out pod (0.358, below the fixed thresholds' 0.426).
  Per-camera fits look better for v2 (0.57) and worse for every looser gate: with 2 sprouted labels on the
  lower camera and 3 growing on the upper, a camera's own fit has almost nothing to learn from. Shared
  thresholds are the choice.
- **b. White balance on the tower** (details below) fixes night and dim stills: night/day goes from 0.43
  to 1.00, and dim stills read like their neighbours instead of 0. The looser gate it allows is what lifts
  sprouted recall (0.10 → 0.48) and finds some growing pods. On the labels alone balance and a plain looser
  gate tie (the labelled stills are all daytime, neutral ones); balance is what keeps night readings in
  line. Gate settings near the chosen one (span 0.15–0.25 · max, max ≥ 40–55) score 0.58–0.63 LOPO; picking
  the gate itself inside each fold from 80 settings (nested LOPO) gives 0.50, the most pessimistic estimate.
- **c. Per-pod baseline** (pixels leaf-coloured in at least half the pod's lit stills on days 1–3 after
  sowing, removed before blobs) changes nothing: no pixel of any box was leaf-coloured in more than 39 % of
  those stills (the warm night ones). The static scene has no leaf-coloured parts once the gate is right,
  and pods move between slots, so a per-slot baseline would go stale anyway. Dropped.
- **d. Soft attribution** (each blob pixel counted for the pod whose box centre is nearest) matches hard
  attribution within noise, as the diagnosis predicted. Dropped: v2's attribution stays.
- **e. Temporal smoothing.** A trailing 24 h median of the pod's lit stills cuts jitter tenfold (relative
  0.12 → 0.014, class flips 15 % → 3 %) and raises sprouted recall (0.48 → 0.62): a sprout seen in most of
  a day's stills counts even if the labelled still is a poor one. Requiring two consecutive stills
  (persistence) does less and loses recall. The cost is lag: a real change (a pod swapped in) takes about
  half a day of lit stills to move the call.

Growing recall stays at 0.23: of the 13 growing labels, 6 are the seed-card labels above, and the real
growing pods read 1–10 % (pale, side-on or thin-leaved: onions), overlapping sprouted pods at 4–6 %. Cover
alone can't separate the two; planting age or a learned reader has to.

## 4. Rules v3, precisely

Per still (decoded RGB, 8 bits per channel, W × H; core's frames are 1280 × 960):

1. **White point.** Over every 4th pixel of every 4th row (x, y multiples of 4), select pixels with
   `150 ≤ max < 250` and `4 · (max − min) < max` (bright, near grey: the white tower). With `n ≥ 64`
   selected, sum each channel `S_c` over them and set the gain
   `k_c = clamp(floor((2 · 200 · 256 · n + S_c) / (2 · S_c)), 128, 1024)`
   (= round(200 · 256 / mean), i.e. the gain that brings the tower's mean to 200, in 1/256ths, kept
   within 0.5×–4×). With fewer, `k = 256` for all three (no correction). `S_c` fits in 32 bits for a
   1280 × 960 frame, but `2 · 200 · 256 · n` doesn't: use 64-bit integers in Rust (JS numbers are exact
   here).
2. **Balance.** Per pixel `r' = min(255, (r · k_r) >> 8)`, likewise g', b'.
3. **Leaf gate** (all integer): `g' ≥ r'`, `g' ≥ b'`, `g' ≥ 40`, and with `span = g' − min(r', b')` and
   `d = b' − r'`: `5 · span ≥ g'`, `4 · d ≥ −3 · span`, `6 · d ≤ 5 · span` (saturation ≥ 0.2, hue 75°–170°).
   No excess-green test (it is implied: 2G − R − B ≥ span).
4. **Blobs and attribution:** exactly v2's `coverByPod` on that mask (4-connected blobs, MIN_BLOB =
   max(2, round(W · H / 40000)), a blob counts for the pod whose box holds its centre or whose middle
   third it reaches; cover = counted pixels / box pixels).

Per pod, over time:

5. **Smooth.** The value called on is the median of the pod's covers from its lit stills (brightness ≥
   0.12) in the 24 hours up to and including this still (mean of the middle two for an even count).
6. **Call:** empty ≤ 0.75 %, sprouted < 6 %, growing < 35 %, ready ≥ 35 %. 0.75 % / 6 % is the fit on
   all 192 labels, and what 29 of the 30 LOPO folds chose (the other: 0.75 % / 8 %); 35 % is unchanged
   and untested (no ready labels).

`cover_v3`, `smooth_v3` and `rule_class_v3` in `seedypod_training/cover.py` are this, in numpy.

## 5. Cost on a Pi Zero

Per 1280 × 960 still, after decoding (the same for every analyser), with no NEON and no floats:

- White point: 76,800 sampled pixels × ~8 integer ops (max, min, two compares, three adds) ≈ 0.6 M ops.
- Balance and gate: 1.23 M pixels × ~15–20 ops (3 multiplies, 3 shifts, 3 mins, then compares that
  exit early on most non-green pixels) ≈ 20–25 M ops. v2's gate is ~10–25 ops per pixel and a float
  division on its candidates; core runs it twice (green-threshold and exg-otsu, the latter with an Otsu
  histogram pass).
- Blobs and attribution: as v2, proportional to plant pixels; v3's mask holds 3–5× v2's on planted pods,
  still a few percent of the frame.
- Smoothing: per pod a median of ≤ ~24 numbers.

Measured in Node on a desktop, decoding with jpeg-js: v3's mask (steps 1–3) takes 2.8–3.3 ms against
1.7 ms for one v2 mask, so about 1.7–1.9 × one v2 analyser, and about what core's two v2 analysers
cost together. Scaled by the usual 40–60 × between a desktop core and the Pi Zero's ARM11, that is roughly
0.1–0.2 s per still.

## 6. Porting to core

- **Code:** in `src/vision/greenArea.ts`, `whiteGains(img)` and `isLeafColourV3` (steps 1–3); a new
  rule analyser in `analyzer.ts` with its own id (e.g. `balanced-green`, version 1, metric
  `green_fraction`) using `coverByPod` unchanged. Keep `green-threshold` and `exg-otsu` v2 running so
  results stay side by side; they are redundant with each other (section 1), so one could retire later.
- **Smoothing and the call** belong where core turns cover into a state: the 24 h median of
  `analyses.series` for the analyser, then the thresholds above. `growthTrend`'s and the weak labels'
  thresholds (`sprouting ≥ 0.3 %`, `EMPTY_COVER` etc. in `weak_labels.py`) are tuned to v2's low readings and
  would need re-fitting against v3's.
- **Parity:** a fixture of jpeg-js-decoded pixels and the expected per-pod v3 cover, generated here like
  `scripts/make_parity_fixture.py`, so core's test checks the integer arithmetic exactly.
- **Re-score history:** the analyser can run over the stills on the card, as v2 was (#132/#145).
- **Caveats:** one unit, one month, 192 labels on 22 stills, no ready or unhealthy labels, and 6
  questionable growing labels. Re-score on the next export's labels before trusting the thresholds; the
  white-point selection assumes the white tower fills a good part of the frame, as on the Gardyn.
