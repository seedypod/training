"""Research's API on a synthetic export: no unit, no photos of anyone's home."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

import torch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))

_tmp = tempfile.TemporaryDirectory()
os.environ["RESEARCH_DATA"] = _tmp.name

from fastapi.testclient import TestClient  # noqa: E402
from test_pipeline import _export  # noqa: E402

from research import config, evaluate, jobs, labels, sheets, timeline, trainers  # noqa: E402
from research.server import app  # noqa: E402
from seedypod_training.model import PodStateNet, to_file  # noqa: E402
from seedypod_training.preprocess import ModelInput  # noqa: E402

NAME = "seedypod-test-20261101-20261102"


def setUpModule() -> None:
    config.EXPORTS.mkdir(parents=True)
    label = {"captureId": "upper-a", "ts": "2026-11-01T12:00:00.000Z", "camera": "upper", "slot": 4, "label": "seeded",
             "source": "picked", "region": None, "box": {"x": 0, "y": 0, "w": 0.25, "h": 0.25}}
    _export(config.EXPORTS, [label])
    (config.EXPORTS / "junk").mkdir()  # not an export: no manifest


def tearDownModule() -> None:
    _tmp.cleanup()


def _model_file() -> bytes:
    torch.manual_seed(0)
    return json.dumps(to_file(PodStateNet(), ModelInput(), version=2, revision="unit-test", min_brightness=0.12)).encode()


class Api(unittest.TestCase):
    client = TestClient(app)

    def test_settings_round_trip(self):
        r = self.client.put("/api/settings", json={"pod": "10.0.0.5:3000", "days": 9999, "nonsense": 1})
        self.assertEqual((r.json()["pod"], r.json()["days"]), ("10.0.0.5:3000", 365))
        self.assertNotIn("nonsense", r.json())

    def test_lists_and_reads_the_export(self):
        self.assertEqual([e["name"] for e in self.client.get("/api/exports").json()], [NAME])
        o = self.client.get(f"/api/exports/{NAME}").json()
        self.assertEqual((o["captures"], o["photos"], o["labels"]), (4, 3, {"seeded": 1}))
        self.assertEqual([d["day"] for d in o["perDay"]], ["2026-11-01", "2026-11-02"])
        caps = self.client.get(f"/api/exports/{NAME}/captures").json()
        self.assertEqual([c["photo"] for c in caps], [True, True, True, False])
        self.assertLess(caps[1]["brightness"], 0.12)
        d = self.client.get(f"/api/exports/{NAME}/captures/upper-a").json()
        self.assertEqual((d["width"], d["height"], d["prev"], d["next"]), (320, 240, None, "upper-b"))
        self.assertEqual(d["slots"][3]["box"], {"x": 0, "y": 0, "w": 0.25, "h": 0.25})  # the label's own box
        self.assertEqual(len(self.client.get(f"/api/exports/{NAME}/slots/1").json()), 4)

    def test_refuses_what_isnt_an_export(self):
        self.assertEqual(self.client.get("/api/exports/junk").status_code, 404)
        self.assertEqual(self.client.get("/api/exports/%2E%2E").status_code, 404)
        # A slash collapses the path out of /api; whatever answers, it isn't a file outside the data folder.
        self.assertNotIn("root:", self.client.get("/img/..%2F..%2F..%2Fetc%2Fpasswd").text)
        self.assertEqual(self.client.get(f"/img/{NAME}/upper-a/20.jpg").status_code, 404)  # a lower-camera pod

    def test_images(self):
        r = self.client.get(f"/img/{NAME}/upper-a.jpg?w=100")
        self.assertEqual((r.status_code, r.headers["content-type"]), (200, "image/jpeg"))
        self.assertEqual(self.client.get(f"/img/{NAME}/upper-a/4.jpg?size=64").status_code, 200)
        self.assertEqual(self.client.get(f"/img/{NAME}/upper-d.jpg").status_code, 404)

    def test_overview_pods_gaps_and_attention(self):
        o = self.client.get(f"/api/exports/{NAME}").json()
        pods = {p["slot"]: p for p in o["pods"]}
        self.assertEqual(len(pods), 30)
        # The newest lit upper still is upper-c (upper-d has no photo here); lower has no stills at all.
        self.assertEqual((pods[2]["cover"], pods[2]["coverState"], pods[2]["coverStill"]), (0.5, "ready", "upper-c"))
        self.assertEqual((pods[3]["plantedAt"], pods[3]["coverState"]), ("2026-10-01", "empty"))
        self.assertIsNone(pods[20]["cover"])
        self.assertEqual(o["gaps"], [["2026-11-01T12:00:00.000Z", "2026-11-01T23:00:00.000Z"]])
        self.assertEqual([a["kind"] for a in o["attention"]], ["no-stills"])
        self.assertIsNone(self.client.get(f"/api/exports/{NAME}/labels").json()[0]["sowingConflict"])

    def test_sowing_conflicts(self):
        from research.store import sowing_conflict

        self.assertEqual(sowing_conflict({"label": "growing", "plantedAt": None}), "growing on a pod with no sowing record")
        self.assertEqual(sowing_conflict({"label": "growing", "plantedAt": "x", "daysSinceSowing": 2}), "growing 2 days after sowing")
        self.assertIsNone(sowing_conflict({"label": "sprouted", "plantedAt": "x", "daysSinceSowing": 2}))
        self.assertIsNone(sowing_conflict({"label": "empty", "plantedAt": None}))

    def test_telemetry_since(self):
        rows = [{"ts": f"2026-11-01T{h:02d}:00:00Z", "sensor": "air_temp", "value": float(h)} for h in range(24)]
        (config.EXPORTS / NAME / "telemetry.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n")
        every = self.client.get(f"/api/exports/{NAME}/telemetry").json()["air_temp"]
        self.assertEqual((every["n"], sum(p[4] for p in every["points"])), (24, 24))
        late = self.client.get(f"/api/exports/{NAME}/telemetry?since=2026-11-01T20:00:00Z").json()["air_temp"]
        self.assertEqual((late["n"], late["points"][0][1:5], late["points"][-1][1:5]), (4, [20.0, 20.0, 20.0, 1], [23.0, 23.0, 23.0, 1]))

    def test_import_predict_and_evaluate(self):
        m = self.client.post("/api/models/import", content=_model_file()).json()
        self.assertEqual((m["revision"], m["source"]), ("unit-test", "imported"))
        p = self.client.get(f"/api/exports/{NAME}/captures/upper-a/predict?models={m['id']}").json()
        self.assertEqual(len(p[m["id"]]["slots"]), 15)
        self.assertAlmostEqual(sum(p[m["id"]]["slots"]["1"]["probabilities"].values()), 1, places=3)
        self.assertEqual(self.client.get(f"/api/exports/{NAME}/captures/upper-b/predict?models={m['id']}").json(), {m["id"]: {"dark": True}})
        with tempfile.TemporaryDirectory() as d:
            doc = evaluate.run(NAME, [m["id"]], Path(d))
        self.assertEqual(len(doc["rows"]), 30)  # two lit stills with photos x 15 pods
        row = next(r for r in doc["rows"] if r["id"] == "upper-a" and r["slot"] == 4)
        self.assertEqual((row["human"], row["source"]), ("empty", "picked"))
        self.assertEqual(len(row["models"][m["id"]]), 5)
        self.assertEqual((row["deviceConf"], doc["deviceRevisions"]), ({}, {}))  # the synthetic export has no unit readings
        self.assertEqual(self.client.post("/api/models/import", content=b'{"format":"other"}').status_code, 400)
        t = self.client.get(f"/api/exports/{NAME}/timeline?models={m['id']}&slots=4").json()
        self.assertEqual([r["key"] for r in t["readers"]], ["label", f"model:{m['id']}", "rules"])
        self.assertEqual(t["cameras"]["upper"]["ids"], ["upper-a", "upper-c"])  # lit stills with a photo
        self.assertEqual(t["cameras"]["upper"]["gaps"], [["2026-11-01T12:00:00.000Z", "2026-11-01T23:00:00.000Z"]])
        lane = t["slots"]["4"]
        self.assertEqual(lane["label"][0], [0, None, None])  # seeded is shown as empty, as training reads it
        self.assertEqual(len(lane[f"model:{m['id']}"][0]), 3)
        self.assertEqual(lane["rules"], [[0, None, None], [0, None, None]])
        self.assertEqual(self.client.get(f"/api/exports/{NAME}/timeline?slots=31").status_code, 404)

    def test_device_revisions(self):
        data = SimpleNamespace(device={("a", 1): {"pod-state": {"revision": "r2"}}, ("a", 2): {"pod-state": {"revision": "r1"}},
                                       ("b", 1): {"pod-state": {"revision": None}, "pod-state@2": {"revision": "r3"}}})
        self.assertEqual(timeline.device_revisions(data), {"pod-state": ["r1", "r2"], "pod-state@2": ["r3"]})


class Labels(unittest.TestCase):
    client = TestClient(app)

    def test_sheets_import_review_and_train(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "sheets"
            picks = sheets.select(NAME, 0, planted_only=False, gold=False, skip=None)
            self.assertEqual(len(picks), 30)  # two lit stills with photos x 15 pods
            m = sheets.render(NAME, picks, out, per=16)
            self.assertEqual(sorted(m["sheets"]), ["sheet-0001", "sheet-0002"])
            self.assertTrue((out / "sheet-0001.jpg").exists() and (out / "INSTRUCTIONS.md").exists())
            rows = labels.from_sheets(out, [{"sheet": "sheet-0001", "index": 1, "label": "Sprouted", "confidence": 0.7},
                                            {"sheet": "sheet-0001", "index": 2, "label": "unclear"}])
            with self.assertRaises(ValueError):
                labels.from_sheets(out, [{"sheet": "sheet-0009", "index": 1, "label": "empty"}])
            pods = sheets.render(NAME, picks, Path(d) / "by-pod", per=16, by_pod=True)
            self.assertEqual(len(pods["sheets"]), 15)  # one sheet per pod
            self.assertEqual({t["slot"] for t in pods["sheets"]["sheet-0004"]}, {4})
            shown = sheets.reference(NAME, Path(d) / "ref", per_class=2)
            self.assertEqual(shown, {("upper-a", 4)})  # the one labelled crop on a lit still
            self.assertTrue((Path(d) / "ref" / "reference.jpg").exists())
        self.assertEqual(labels.import_candidates("test-labeller", rows), 2)
        self.assertEqual(labels.score(NAME, "test-labeller")["crops"], 0)  # neither tile is a crop the unit labelled
        labels.import_candidates("second", [{"captureId": rows[0]["captureId"], "slot": rows[0]["slot"], "label": "sprouted"},
                                            {"captureId": rows[1]["captureId"], "slot": rows[1]["slot"], "label": "empty"}])
        both = self.client.get(f"/api/exports/{NAME}/review?labeller=test-labeller&against=second&agreement=agree").json()
        self.assertEqual([(r["proposed"], r["other"]["label"]) for r in both["rows"]], [("sprouted", "sprouted")])
        apart = self.client.get(f"/api/exports/{NAME}/review?labeller=test-labeller&against=second&agreement=disagree").json()
        self.assertEqual([(r["proposed"], r["other"]["label"]) for r in apart["rows"]], [("unclear", "empty")])
        # sprouted at 0.7 and unclear with no confidence (read as 0)
        self.assertEqual(len(sheets.recheck(NAME, "test-labeller", 0.7, set())), 1)
        self.assertEqual(len(sheets.recheck(NAME, "test-labeller", 0.7, {"sprouted"})), 2)
        with self.assertRaises(ValueError):
            labels.import_candidates("test-labeller", [{"captureId": "upper-a", "slot": 1, "label": "huge"}])
        q = self.client.get(f"/api/exports/{NAME}/review?labeller=test-labeller").json()
        self.assertEqual((q["total"], q["counts"]), (2, {"sprouted": 1, "unclear": 1}))
        first = q["rows"][0]
        r = self.client.post("/api/labels/reviews", json={"items": [
            {"captureId": first["captureId"], "slot": first["slot"], "decision": "corrected", "label": "growing", "labeller": "test-labeller"},
            {"captureId": q["rows"][1]["captureId"], "slot": q["rows"][1]["slot"], "decision": "unclear", "label": None}]})
        self.assertEqual(r.json(), {"saved": 2})
        self.assertEqual(self.client.get(f"/api/exports/{NAME}/review?labeller=test-labeller").json()["total"], 0)
        self.assertEqual([v["label"] for v in labels.verified()], ["growing"])  # unclear verifies nothing
        bad = {"items": [{"captureId": "x", "slot": 1, "decision": "maybe"}]}
        self.assertEqual(self.client.post("/api/labels/reviews", json=bad).status_code, 400)
        argv = trainers.argv(trainers.TRAINERS["pod-state"], NAME, {})
        self.assertEqual(argv[argv.index("--labels-file") + 1], str(labels.verified_path()))
        self.assertEqual(self.client.get("/api/labels/labellers").json(), [{"name": "second", "candidates": 2, "reviewed": 2},
                                                                            {"name": "test-labeller", "candidates": 2, "reviewed": 2}])
        self.assertEqual(self.client.post("/api/labels/import?labeller=Bad Name", content=b"").status_code, 400)


class Trainers(unittest.TestCase):
    def test_form_comes_from_the_parser(self):
        t = trainers.TRAINERS["pod-state"]
        params = {p["name"]: p for p in trainers.params(t)}
        self.assertNotIn("export", params)
        self.assertEqual((params["synthetic"]["kind"], params["synthetic"]["default"]), ("bool", True))
        argv = trainers.argv(t, NAME, {"synthetic": False, "epochs": "3", "notes": ""})
        self.assertIn("--no-synthetic", argv)
        self.assertEqual(argv[argv.index("--epochs") + 1], "3")
        self.assertNotIn("--notes", argv)


def _finish(job_id: str) -> dict:
    for _ in range(600):
        job = jobs.get(job_id)
        if job["status"] != "running":
            return job
        time.sleep(0.05)
    raise AssertionError(f"{job_id} still running")


class TrainRuns(unittest.TestCase):
    client = TestClient(app)

    def test_form_groups_and_later_trainers(self):
        ts = self.client.get("/api/trainers").json()
        pod = next(t for t in ts if t["id"] == "pod-state")
        self.assertEqual({p["name"] for p in pod["params"] if p["essential"]}, {"version", "revision", "notes", "synthetic"})
        self.assertIn("dark still", pod["skips"])
        self.assertTrue(next(t for t in ts if t["id"] == "dot-code")["later"])

    def test_command_preview_matches_the_run(self):
        body = {"trainer": "pod-state", "export": NAME, "params": {"epochs": 3, "synthetic": False}}
        argv = self.client.post("/api/train/command", json=body).json()["argv"]
        self.assertEqual(argv[:2], ["python", "scripts/train.py"])
        self.assertEqual(argv[1:], trainers.argv(trainers.TRAINERS["pod-state"], NAME, body["params"]))
        self.assertIn("--no-synthetic", argv)
        self.assertEqual(self.client.post("/api/train/command", json={**body, "export": "nope"}).status_code, 404)

    def test_learn_from_the_newest_evaluate_run(self):
        args = ["-m", "research.evaluate", "--export", NAME, "--models", "", "--out", "{out}"]
        job = _finish(jobs.start("evaluate", "Evaluate rules", args, {"export": NAME, "models": []})["id"])
        self.assertEqual(job["status"], "done")
        d = self.client.get(f"/api/train/learn?export={NAME}").json()["data"]
        self.assertEqual(d["run"], job["id"])
        self.assertGreaterEqual(d["crops"]["empty"], 1)  # the seeded label trains as empty
        self.assertEqual(d["stills"] - d["heldOut"], max(1, int(d["stills"] * 0.8)))
        self.assertIn("ready", d["synthetic"])
        self.assertEqual(self.client.get(f"/api/train/learn?export={NAME}&synthetic=false").json()["data"]["synthetic"], [])
        jobs.delete(job["id"])
        self.assertIsNone(self.client.get(f"/api/train/learn?export={NAME}").json()["data"])

    def test_a_runs_data_and_error_come_from_its_log(self):
        line = "crops labelled: {'empty': 3}; abstained/skipped: {'dark still': 2}; synthetic classes: ['ready']"
        job = _finish(jobs.start("train", "Fails", ["-c", f"print({line!r}); raise SystemExit('no photos here')"], {})["id"])
        self.assertEqual(job["status"], "failed")
        self.assertEqual(job["data"], {"real": {"empty": 3}, "skipped": {"dark still": 2}, "synthetic": ["ready"]})
        self.assertEqual(job["error"], "no photos here")
        jobs.delete(job["id"])

    def test_health_reports_an_unreachable_unit(self):
        h = self.client.get("/api/pod/health?pod=127.0.0.1:9").json()
        self.assertFalse(h["ok"])
        self.assertEqual(h["url"], "http://127.0.0.1:9/api/healthcheck")


class Jobs(unittest.TestCase):
    def test_runs_a_process_and_keeps_its_log(self):
        job = jobs.start("test", "Say hi", ["-c", "print('hi from {out}')"], {})
        for _ in range(100):
            if jobs.get(job["id"])["status"] != "running":
                break
            time.sleep(0.05)
        self.assertEqual(jobs.get(job["id"])["status"], "done")
        self.assertIn("hi from", jobs.log_text(job["id"]))
        jobs.delete(job["id"])
        with self.assertRaises(KeyError):
            jobs.get("../../etc")


if __name__ == "__main__":
    unittest.main()
