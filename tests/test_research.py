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
        self.assertEqual(d["file"], "upper-a.jpg")
        self.assertEqual([d["slots"][0]["rules"], d["slots"][1]["rules"]], ["empty", "ready"])  # what cover alone says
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
        # Hourly slots of [lit, dark, no photo] per camera, None before the first still and after the last (no window).
        first, second = o["hours"]
        self.assertEqual((first["upper"][11], first["upper"][12], first["upper"][13], first["upper"][23]), (None, [1, 0, 0], [0, 0, 0], [0, 1, 0]))
        self.assertEqual((second["upper"][1], second["upper"][2], second["upper"][3], second["lower"][0]), ([1, 0, 0], [0, 0, 1], None, [0, 0, 0]))
        # upper-b is the one dark round: half an hour before it (upper-a is past a gap), halfway to lit upper-c after.
        self.assertEqual(o["lightsOff"], [["2026-11-01T22:30:00Z", "2026-11-02T00:00:00Z"]])
        self.assertIsNone(self.client.get(f"/api/exports/{NAME}/labels").json()[0]["sowingConflict"])

    def test_sowing_conflicts(self):
        from research.store import sowing_conflict

        self.assertEqual(sowing_conflict({"label": "growing", "plantedAt": None}), "growing on a pod with no sowing record")
        self.assertEqual(sowing_conflict({"label": "growing", "plantedAt": "x", "daysSinceSowing": 2}), "growing 2 days after sowing")
        self.assertIsNone(sowing_conflict({"label": "sprouted", "plantedAt": "x", "daysSinceSowing": 2}))
        self.assertIsNone(sowing_conflict({"label": "empty", "plantedAt": None}))

    def test_telemetry_since(self):
        rows = [{"ts": f"2026-11-01T{h:02d}:00:00Z", "sensor": "air_temp", "value": float(h)} for h in range(24)]
        rows += [{"ts": f"2026-11-01T{h:02d}:00:00Z", "sensor": "pump_a", "value": 0.9 if h % 4 == 0 else 0.05} for h in range(24)]
        (config.EXPORTS / NAME / "telemetry.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n")
        every = self.client.get(f"/api/exports/{NAME}/telemetry").json()["air_temp"]
        self.assertEqual((every["n"], sum(p[4] for p in every["points"])), (24, 24))
        on = self.client.get(f"/api/exports/{NAME}/telemetry").json()["pump_on"]  # derived from pump_a above 0.1 A
        self.assertEqual((on["n"], sum(p[1] * p[4] for p in on["points"])), (24, 6))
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
        self.assertEqual((row["coverV3"], row["rulesV3"]), (0.0, "empty"))
        self.assertEqual((row["deviceConf"], doc["deviceRevisions"]), ({}, {}))  # the synthetic export has no unit readings
        self.assertEqual(self.client.post("/api/models/import", content=b'{"format":"other"}').status_code, 400)
        t = self.client.get(f"/api/exports/{NAME}/timeline?models={m['id']}&slots=4").json()
        self.assertEqual([r["key"] for r in t["readers"]], ["label", f"model:{m['id']}", "rules", "rules-v3"])
        self.assertEqual(t["cameras"]["upper"]["ids"], ["upper-a", "upper-c"])  # lit stills with a photo
        self.assertEqual(t["cameras"]["upper"]["gaps"], [["2026-11-01T12:00:00.000Z", "2026-11-01T23:00:00.000Z"]])
        lane = t["slots"]["4"]
        self.assertEqual(lane["label"][0], [0, None, None])  # seeded is shown as empty, as training reads it
        self.assertEqual(t["seeded"], {"4": {"label": [0]}})  # ...and flagged beside it, for the seeded ring
        self.assertEqual(len(lane[f"model:{m['id']}"][0]), 3)
        self.assertEqual(lane["rules"], [[0, None, None], [0, None, None]])
        self.assertEqual(lane["rules-v3"], [[0, None, None], [0, None, None]])  # flat grey stills: no leaf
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


class ReviewLabels(unittest.TestCase):
    """The Review page's API: pods paged, trust, batched decisions and undo that only ever appends."""

    client = TestClient(app)

    def _page(self, **params) -> dict:
        q = {"labeller": "rev-a", "against": "rev-b", **params}
        r = self.client.get(f"/api/exports/{NAME}/review/pods", params=q)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def _decide(self, **body) -> dict:
        r = self.client.post(f"/api/exports/{NAME}/review/decisions", json={"labeller": "rev-a", **body})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def test_review_flow(self):
        # upper-a pod 4 is labelled seeded on the unit; the other crops aren't labelled.
        labels.import_candidates("rev-a", [{"captureId": "upper-a", "slot": 4, "label": "empty", "confidence": 0.9},
                                           {"captureId": "upper-a", "slot": 5, "label": "unclear"},
                                           {"captureId": "upper-c", "slot": 4, "label": "sprouted", "confidence": 0.5},
                                           {"captureId": "upper-c", "slot": 6, "label": "growing", "confidence": 0.8}])
        labels.import_candidates("rev-b", [{"captureId": "upper-a", "slot": 4, "label": "empty"},
                                           {"captureId": "upper-a", "slot": 5, "label": "empty"},
                                           {"captureId": "upper-c", "slot": 4, "label": "growing", "note": "two true leaves"}])
        a4, a5, c4, c6 = "upper-a#4", "upper-a#5", "upper-c#4", "upper-c#6"
        p = self._page(per_page=2)
        self.assertEqual(p["views"], {"all": 4, "agree": 1, "disagree": 2, "single": 1})
        self.assertEqual([g["pod"] for g in p["groups"]], [4, 5])
        self.assertEqual((p["pods"], p["index"], p["next"], p["prev"]), (3, 0, 6, None))
        pod4 = p["groups"][0]
        self.assertEqual([t["id"] for t in pod4["items"]], [a4, c4])  # by time within a pod
        self.assertEqual(pod4["podLabel"]["state"], "seeded")
        # empty against a seeded label isn't a difference: training reads seeded as empty.
        self.assertFalse(pod4["items"][0]["differs"])
        self.assertEqual(p["safe"], 1)
        self.assertEqual(p["agree"]["todo"], 1)
        self.assertEqual({(k["a"], k["b"]) for k in p["disagree"]["kinds"]}, {("unclear", "empty"), ("sprouted", "growing")})
        last = self._page(per_page=2, start=6)
        self.assertEqual(([g["pod"] for g in last["groups"]], last["prev"], last["next"]), ([6], 4, None))
        self.assertEqual(self._page(view="disagree")["total"], 2)
        self.assertEqual([t["other"]["note"] for g in self._page(view="disagree")["groups"] for t in g["items"]], ["two true leaves", None])
        self.assertEqual(self.client.get(f"/api/exports/{NAME}/review/pods", params={"labeller": "rev-a", "view": "agree"}).status_code, 400)

        t = self.client.get(f"/api/exports/{NAME}/review/trust?labeller=rev-a").json()
        self.assertEqual((t["total"], t["gold"]["crops"], t["gold"]["matrix"]), (4, 1, {"empty": {"empty": 1}}))
        self.assertEqual(t["gold"]["sure"], {"n": 1, "right": 1, "rate": 1.0})
        self.assertIsNone(self.client.get(f"/api/exports/{NAME}/review/trust?labeller=rev-b").json()["gold"]["sure"]["rate"])

        # The suggested bulk accept takes the sure, agreeing empty; one undo takes it back.
        safe = self._decide(action="accept", bulk={"kind": "safe"})
        self.assertEqual((safe["written"], safe["ids"]), (1, [a4]))
        self.assertEqual(self.client.post("/api/labels/undo", json={"batch": safe["batch"]}).json(), {"retracted": 1})

        # A on a mixed selection never writes unclear: it's skipped and reported back.
        acc = self._decide(action="accept", items=[a4, a5])
        self.assertEqual((acc["written"], acc["skipped"]), (1, [a5]))
        setc = self._decide(action="set", state="growing", items=[c4])
        cant = self._decide(action="cant_tell", items=[c6])
        p = self._page(keep=a4)
        self.assertEqual(p["progress"], {"total": 4, "reviewed": 3, "accepted": 1, "changed": 1, "cantTell": 1})
        self.assertIn(a4, [t["id"] for g in p["groups"] for t in g["items"]])  # kept while its page is open
        self.assertNotIn(c4, [t["id"] for g in self._page()["groups"] for t in g["items"]])
        mine = {(v["captureId"], v["slot"]): v["label"] for v in labels.verified()}
        self.assertEqual((mine[("upper-a", 4)], mine[("upper-c", 4)]), ("empty", "growing"))
        self.assertNotIn(("upper-a", 5), mine)

        # Undo appends a retraction: the log only grows, and verified.jsonl follows what still counts.
        log = config.DATA / "labels" / "reviews.jsonl"
        before = log.read_text()
        self.assertEqual(self.client.post("/api/labels/undo", json={"batch": cant["batch"]}).json(), {"retracted": 1})
        self.assertEqual(self.client.post("/api/labels/undo", json={"batch": setc["batch"], "items": [c4]}).json(), {"retracted": 1})
        after = log.read_text()
        self.assertTrue(after.startswith(before))
        self.assertEqual([json.loads(line).get("retracts") for line in after[len(before):].splitlines()], [cant["batch"], setc["batch"]])
        self.assertNotIn(("upper-c", 4), {(v["captureId"], v["slot"]) for v in labels.verified()})
        self.assertEqual(self.client.post("/api/labels/undo", json={"batch": cant["batch"]}).status_code, 404)
        # Undoing a later decision brings back the one before it.
        again = self._decide(action="set", state="sprouted", items=[a4])
        self.client.post("/api/labels/undo", json={"batch": again["batch"]})
        self.assertEqual(labels.reviews()[("upper-a", 4)]["label"], "empty")
        self.assertEqual(self._page(status="done")["progress"]["reviewed"], 1)
        post = lambda body: self.client.post(f"/api/exports/{NAME}/review/decisions", json={"labeller": "rev-a", **body})  # noqa: E731
        self.assertEqual(post({"action": "set", "state": "huge", "items": [a4]}).status_code, 400)
        self.assertEqual(post({"action": "accept", "items": ["nope#4"]}).status_code, 404)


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

    def test_a_second_server_leaves_a_live_run_alone(self):
        job = jobs.start("train", "Sleeps", ["-c", "import time; time.sleep(2)"], {})
        jobs.recover()
        self.assertEqual(jobs.get(job["id"])["status"], "running")
        self.assertEqual(_finish(job["id"])["status"], "done")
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
