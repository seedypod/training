"""Timelapses: which stills become frames, and (when ffmpeg is here) a tiny MP4 and GIF from synthetic images."""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from collections import Counter
from datetime import UTC, date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
# Never the real data folder, even when this file runs alone.
_tmp = tempfile.TemporaryDirectory()
os.environ.setdefault("RESEARCH_DATA", _tmp.name)

from research import timelapse  # noqa: E402
from research.timelapse import Still, pair, select  # noqa: E402

TZ = timezone(timedelta(hours=-8))
START = datetime(2026, 11, 9, 6, 0, tzinfo=TZ)


def still(i: int, minutes: int, brightness: float | None, photo: bool = True, cid: str | None = None) -> Still:
    local = START + timedelta(minutes=minutes)
    return Still(cid or f"s{i}", local.astimezone(UTC).isoformat(), local, Path(f"/x/{i}.jpg") if photo else None, brightness)


class Select(unittest.TestCase):
    def test_skips_dark_stills_and_missing_photos(self):
        kept, skipped = select([still(0, 0, 0.5), still(1, 60, 0.05), still(2, 120, None, photo=False), still(3, 180, 0.12)])
        self.assertEqual([s.id for s in kept], ["s0", "s3"])  # 0.12 is the threshold itself: lit
        self.assertEqual(skipped, {"dark": 1, "no photo here": 1})

    def test_keeps_order_whatever_it_is_given(self):
        kept, _ = select([still(1, 60, 0.4), still(0, 0, 0.4)])
        self.assertEqual([s.id for s in kept], ["s0", "s1"])

    def test_one_an_hour_keeps_the_brightest(self):
        stills = [still(0, 0, 0.3), still(1, 20, 0.6), still(2, 40, 0.05), still(3, 70, 0.2)]
        kept, skipped = select(stills, "hour")
        self.assertEqual([s.id for s in kept], ["s1", "s3"])
        self.assertEqual(skipped, {"dark": 1, "not the brightest of its hour": 1})

    def test_brightest_of_each_day(self):
        day = 24 * 60
        stills = [still(0, 0, 0.3), still(1, 300, 0.5), still(2, day, 0.2), still(3, day + 60, 0.25), still(4, 2 * day, 0.01)]
        kept, skipped = select(stills, "day")
        self.assertEqual([s.id for s in kept], ["s1", "s3"])
        self.assertEqual(skipped, {"dark": 1, "not the brightest of its day": 2})

    def test_days_follow_the_units_clock(self):
        # 23:30 and 00:30 local are different days even though both are the same UTC day.
        a, b = still(0, 17 * 60 + 30, 0.3), still(1, 18 * 60 + 30, 0.4)
        self.assertEqual(len(select([a, b], "day")[0]), 2)


class Pair(unittest.TestCase):
    def test_pairs_each_round_and_skips_half_rounds(self):
        upper = [still(0, 0, 0.5, cid="u0"), still(1, 60, 0.5, cid="u1"), still(2, 120, 0.5, cid="u2"), still(3, 180, 0.5, cid="u3")]
        lower = [still(10, 0.1, 0.4, cid="l0"), still(11, 61, 0.05, cid="l1"), still(12, 121, 0.5, photo=False, cid="l2"),
                 still(13, 400, 0.5, cid="l3")]
        rounds, unpaired = pair(upper, lower)
        self.assertEqual([r.id for r in rounds], ["u0", "u1", "u2"])
        self.assertEqual(rounds[0].paths(), [Path("/x/0.jpg"), Path("/x/10.jpg")])
        self.assertEqual(rounds[0].brightness, 0.4)  # the darker of the two
        self.assertEqual(unpaired, {"no lower still in its round": 1, "no upper still in its round": 1})
        kept, skipped = select(rounds)
        self.assertEqual([r.id for r in kept], ["u0"])
        self.assertEqual(skipped, {"dark": 1, "no photo here": 1})


class Frames(unittest.TestCase):
    def test_gains_match_the_median_frame(self):
        means = [np.array([100.0, 100, 100]), np.array([50.0, 50, 50]), np.array([100.0, 80, 120])]
        self.assertEqual(timelapse.gains(means, "off"), [None, None, None])
        g = timelapse.gains(means, "exposure")
        self.assertAlmostEqual(float(g[1][0]), 2.0)
        self.assertTrue(np.allclose(g[1], g[1][0]))
        c = timelapse.gains(means, "colour")
        for k in range(3):  # every frame lands on the per-channel median, tint and all
            self.assertTrue(np.allclose(c[k] * means[k], [100, 80, 100]))
        self.assertLessEqual(float(timelapse.gains([np.array([1.0, 1, 1]), np.array([200.0, 200, 200])] * 2, "exposure")[0][0]),
                             timelapse.MAX_GAIN)

    def test_sizes_are_even(self):
        self.assertEqual(timelapse.out_size(195, 195, True, 480), (480, 480))
        self.assertEqual(timelapse.out_size(1280, 960, False, 961), (960, 720))
        self.assertEqual(timelapse.out_size(101, 77, True, 480), (480, 366))

    def test_caption_counts_days_since_sowing(self):
        s = still(0, 0, 0.5)
        self.assertEqual(timelapse.caption(s, date(2026, 11, 2)), "Nov 9 · 06:00 · day 7")
        self.assertEqual(timelapse.caption(s, None), "Nov 9 · 06:00")

    def test_checks_requests(self):
        if timelapse.ffmpeg() is None:
            with self.assertRaisesRegex(ValueError, "ffmpeg"):
                timelapse.check({"camera": "upper"})
            return
        p = timelapse.check({"slot": 22, "from": "2026-11-09", "sample": "hour", "fps": 12, "formats": ["gif", "mp4"]})
        self.assertEqual((p["camera"], p["formats"]), ("lower", ["mp4", "gif"]))
        self.assertIn("--slot", timelapse.argv("e", p))
        self.assertEqual(timelapse.title(p), "Timelapse of pod 22 (lower), 2026-11-09 to end")
        self.assertEqual(timelapse.check({"camera": "both"})["camera"], "both")
        for bad in ({"camera": "side"}, {"slot": 31}, {"camera": "upper", "fps": 0}, {"camera": "upper", "formats": ["avi"]},
                    {"camera": "upper", "from": "2026-11-09", "to": "2026-11-01"}, {"camera": "upper", "from": "soon"}):
            with self.assertRaises(ValueError, msg=bad):
                timelapse.check(bad)


@unittest.skipIf(timelapse.ffmpeg() is None, "ffmpeg isn't installed")
class Encode(unittest.TestCase):
    def test_three_frames_to_mp4_and_gif(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            stills = []
            for i, shade in enumerate((200, 5, 150, 180)):
                path = root / f"{i}.jpg"
                Image.new("RGB", (321, 241), (shade, shade, shade - 5)).save(path)
                stills.append(Still(f"s{i}", f"2026-11-1{i}T20:00:00Z", START + timedelta(days=i), path, shade / 255))
            out = root / "job"
            doc = timelapse.make(stills, out, box={"x": 0.1, "y": 0.1, "w": 0.2, "h": 0.4}, sown=date(2026, 11, 9), fps=6,
                                 normalise="colour", size=101)
            self.assertEqual((doc["frames"], doc["skipped"]), (3, {"dark": 1}))
            self.assertEqual(doc["size"], [68, 100])  # a 65 x 97 crop fitted in 101, rounded down to even
            for fmt in ("mp4", "gif"):
                self.assertGreater((out / f"timelapse.{fmt}").stat().st_size, 0)
            self.assertEqual(sorted(p.name for p in out.iterdir()), ["timelapse.gif", "timelapse.json", "timelapse.mp4"])
            both = [Still(s.id, s.ts, s.local, s.path, s.brightness, stills[0].path) for s in stills]
            doc = timelapse.make(both, root / "both", formats=["mp4"], size=64, unpaired=Counter({"no lower still in its round": 2}))
            self.assertEqual(doc["size"], [64, 96])  # two 64 x 48 stills stacked
            self.assertEqual((doc["of"], doc["skipped"]), ("rounds", {"dark": 1, "no lower still in its round": 2}))


if __name__ == "__main__":
    unittest.main()
