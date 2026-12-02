"""Research's HTTP API, and the built web app (`web/dist`) at `/`."""

from __future__ import annotations

import json
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from seedypod_training.regions import camera_slots

from . import config, images, jobs, labels, models, pod, review, store, timelapse, timeline, trainers

WEB = config.ROOT / "web" / "dist"


@asynccontextmanager
async def lifespan(_: FastAPI):
    jobs.recover()
    yield
    images.flush()


app = FastAPI(title="seedypod Research", lifespan=lifespan)


@app.exception_handler(KeyError)
async def _missing(_: Request, e: KeyError) -> JSONResponse:
    return JSONResponse({"detail": f"not found: {e.args[0] if e.args else ''}"}, 404)


@app.exception_handler(FileNotFoundError)
async def _no_photo(_: Request, e: FileNotFoundError) -> JSONResponse:
    return JSONResponse({"detail": f"no photo for {e.args[0] if e.args else 'that still'}; sync photos first"}, 404)


@app.exception_handler(RuntimeError)
async def _busy(_: Request, e: RuntimeError) -> JSONResponse:
    return JSONResponse({"detail": str(e)}, 409)


@app.exception_handler(ValueError)
async def _bad(_: Request, e: ValueError) -> JSONResponse:
    return JSONResponse({"detail": str(e)}, 400)


# Settings


@app.get("/api/settings")
def get_settings() -> dict:
    return {**config.settings(), "data": str(config.DATA)}


@app.put("/api/settings")
def put_settings(body: dict) -> dict:
    return {**config.save_settings(body), "data": str(config.DATA)}


# Data


@app.get("/api/exports")
def list_exports() -> list[dict]:
    return [store.summary(n) for n in store.export_names()]


@app.delete("/api/exports/{name}")
def delete_export(name: str) -> dict:
    store.delete(name)
    return {"ok": True}


@app.get("/api/exports/{name}")
def export_overview(name: str) -> dict:
    return store.overview(name)


@app.get("/api/exports/{name}/captures")
def export_captures(name: str) -> list[dict]:
    return store.captures(name)


@app.get("/api/exports/{name}/captures/{cid}")
def capture(name: str, cid: str) -> dict:
    return store.capture_detail(name, cid)


@app.get("/api/exports/{name}/captures/{cid}/predict")
def predict(name: str, cid: str, ids: str = Query("", alias="models")) -> dict:
    wanted = [m for m in ids.split(",") if m]
    return models.predict_capture(name, cid, wanted) if wanted else {}


@app.get("/api/exports/{name}/slots/{slot}")
def slot(name: str, slot: int) -> list[dict]:
    if not 1 <= slot <= 30:
        raise HTTPException(404, "pods are 1-30")
    return store.slot_series(name, slot)


@app.get("/api/exports/{name}/timeline")
def export_timeline(name: str, ids: str = Query("", alias="models"), slots: str = "") -> dict:
    wanted = [int(s) for s in slots.split(",") if s.strip()]
    if any(not 1 <= s <= 30 for s in wanted):
        raise HTTPException(404, "pods are 1-30")
    chosen = [m for m in ids.split(",") if m]
    for m in chosen:
        models.path_of(m)
    return timeline.timeline(name, chosen, wanted or None)


@app.get("/api/exports/{name}/labels")
def export_labels(name: str) -> list[dict]:
    return store.labels(name)


@app.get("/api/exports/{name}/telemetry")
def export_telemetry(name: str, since: str | None = None) -> dict:
    return store.telemetry(name, since=since or None)


IMMUTABLE = {"Cache-Control": "public, max-age=86400"}


@app.get("/img/{name}/{cid}.jpg")
def still(name: str, cid: str, w: int = 480) -> Response:
    path = store.load(name).image_path(cid)
    if path is None:
        raise FileNotFoundError(cid)
    return Response(images.thumb(path, w), media_type="image/jpeg", headers=IMMUTABLE)


@app.get("/img/{name}/{cid}/{slot}.jpg")
def pod_crop(name: str, cid: str, slot: int, size: int = 160) -> Response:
    data = store.load(name)
    cap = data.capture(cid)
    if slot not in camera_slots(cap["camera"]):
        raise HTTPException(404, f"pod {slot} isn't on the {cap['camera']} camera")
    path = data.image_path(cid)
    if path is None:
        raise FileNotFoundError(cid)
    width, height = images.size(path)
    return Response(images.crop(path, data.rect(cap, slot, width, height), max(16, min(size, 640))),
                    media_type="image/jpeg", headers=IMMUTABLE)


# Labels kept here: a labeller's candidates, reviewed into verified labels


@app.get("/api/labels/labellers")
def list_labellers() -> list[dict]:
    return labels.labellers()


@app.get("/api/exports/{name}/review")
def review_queue(name: str, labeller: str, status: str = "pending", label: str = "", slot: int | None = None,
                 offset: int = 0, limit: int = 120, against: str = "", agreement: str = "all") -> dict:
    return labels.queue(name, labeller, status, label, slot, max(0, offset), max(1, min(limit, 5000)), against, agreement)


class ReviewBody(BaseModel):
    items: list[dict]


@app.post("/api/labels/reviews")
def post_reviews(body: ReviewBody) -> dict:
    return {"saved": labels.review(body.items)}


@app.post("/api/labels/import")
async def import_labels(request: Request, labeller: str) -> dict:
    rows = [json.loads(line) for line in (await request.body()).decode().splitlines() if line.strip()]
    return {"imported": labels.import_candidates(labeller, rows)}


# Review labels (#/review): pods paged with every reader's call, trust, batched decisions and undo


@app.get("/api/exports/{name}/review/pods")
def review_pods(name: str, labeller: str, against: str = "", view: str = "all", status: str = "todo", proposed: str = "",
                differs: bool = False, sure: str = "", start: int = 0, per_page: int = 6, keep: str = "") -> dict:
    return review.page(name, labeller, against, view, status, proposed, differs, sure, start, per_page,
                       {k for k in keep.split(",") if k})


@app.get("/api/exports/{name}/review/trust")
def review_trust(name: str, labeller: str) -> dict:
    return review.trust(name, labels.check_labeller(labeller))


class DecisionBody(BaseModel):
    labeller: str
    action: str
    items: list[str] = []
    state: str | None = None
    bulk: dict | None = None


@app.post("/api/exports/{name}/review/decisions")
def review_decide(name: str, body: DecisionBody) -> dict:
    return review.decide(name, body.labeller, body.action, body.items, body.state, body.bulk)


class UndoBody(BaseModel):
    batch: str
    items: list[str] | None = None


@app.post("/api/labels/undo")
def review_undo(body: UndoBody) -> dict:
    return {"retracted": labels.undo(body.batch, [review.parse_id(i) for i in body.items] if body.items is not None else None)}


# Jobs


class SyncBody(BaseModel):
    days: int | None = None


@app.post("/api/sync")
def sync(body: SyncBody) -> dict:
    s = config.settings()
    days = body.days or s["days"]
    args = ["-m", "research.sync", "--pod", s["pod"], "--days", str(days), "--exports", str(config.EXPORTS),
            "--images", str(config.images_dir()), "--ssh", s["ssh"], "--remote", s["remoteCaptures"]]
    return jobs.start("sync", f"Sync {days} days from {s['pod']}", args, {"days": days, "pod": s["pod"]}, single=True)


@app.get("/api/trainers")
def list_trainers() -> list[dict]:
    return trainers.describe()


class TrainBody(BaseModel):
    trainer: str
    export: str
    params: dict = {}


@app.post("/api/train")
def train(body: TrainBody) -> dict:
    t = trainers.TRAINERS[body.trainer]
    store.export_root(body.export)
    title = f"Train {t.title}: {body.params.get('revision') or 'local'} on {body.export}"
    return jobs.start("train", title, trainers.argv(t, body.export, body.params),
                      {"trainer": t.id, "export": body.export, **body.params})


@app.post("/api/train/command")
def train_command(body: TrainBody) -> dict:
    """The command Start training would run, for the form's preview."""
    store.export_root(body.export)
    return {"argv": ["python", *trainers.argv(trainers.TRAINERS[body.trainer], body.export, body.params)]}


@app.get("/api/train/learn")
def train_learn(export: str, holdout: float = 0.2, synthetic: bool = True) -> dict:
    store.export_root(export)
    return {"data": trainers.learn_from(export, holdout, synthetic)}


class EvalBody(BaseModel):
    export: str
    models: list[str] = []


@app.post("/api/evaluate")
def evaluate(body: EvalBody) -> dict:
    store.export_root(body.export)
    for m in body.models:
        models.path_of(m)
    names = ", ".join(next((x["revision"] for x in models.list_models() if x["id"] == m), m) for m in body.models) or "rules only"
    args = ["-m", "research.evaluate", "--export", body.export, "--models", ",".join(body.models), "--out", "{out}"]
    return jobs.start("evaluate", f"Evaluate {names} on {body.export}", args, {"export": body.export, "models": body.models})


class TimelapseBody(BaseModel):
    export: str
    slot: int | None = None
    camera: str | None = None
    start: str | None = Field(None, alias="from")
    end: str | None = Field(None, alias="to")
    sample: str = "hour"
    fps: int = 12
    normalise: str = "off"
    formats: list[str] = ["mp4", "gif"]


@app.post("/api/timelapse")
def make_timelapse(body: TimelapseBody) -> dict:
    store.export_root(body.export)
    p = timelapse.check(body.model_dump(by_alias=True))
    return jobs.start("timelapse", timelapse.title(p), timelapse.argv(body.export, p), {"export": body.export, **p})


@app.get("/api/jobs")
def list_jobs() -> list[dict]:
    return jobs.list_jobs()


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str) -> dict:
    return jobs.get(job_id)


@app.get("/api/jobs/{job_id}/log")
def job_log(job_id: str, offset: int = 0) -> dict:
    text = jobs.log_text(job_id, offset)
    return {"text": text, "offset": offset + len(text.encode()), "status": jobs.get(job_id)["status"]}


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str) -> dict:
    return jobs.cancel(job_id)


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str) -> dict:
    jobs.delete(job_id)
    return {"ok": True}


JOB_FILES = {"report.json": "application/json", "eval.json": "application/json", "pod-state.json": "application/json",
             "timelapse.json": "application/json", "timelapse.mp4": "video/mp4", "timelapse.gif": "image/gif"}


@app.get("/api/jobs/{job_id}/files/{name}")
def job_file(job_id: str, name: str, download: bool = False) -> Response:
    if name not in JOB_FILES:
        raise HTTPException(404)
    # A filename makes it an attachment; without one the browser shows it inline (the run page's video and GIF).
    return FileResponse(jobs.file(job_id, name), media_type=JOB_FILES[name], filename=f"{job_id}.{name.split('.')[-1]}" if download else None)


# Models


@app.get("/api/models")
def list_models() -> list[dict]:
    return models.list_models()


@app.post("/api/models/import")
async def import_model(request: Request) -> dict:
    return models.save_import(await request.body())


@app.post("/api/models/shipped")
def import_shipped() -> dict:
    return models.import_shipped()


@app.delete("/api/models/{model_id}")
def delete_model(model_id: str) -> dict:
    try:
        models.delete_import(model_id)
    except PermissionError as e:
        raise HTTPException(409, str(e)) from e
    return {"ok": True}


@app.get("/api/models/{model_id}/file")
def model_file(model_id: str) -> Response:
    path = models.path_of(model_id)
    revision = json.loads(path.read_text()).get("revision") or model_id
    return FileResponse(path, media_type="application/json", filename=f"pod-state-{revision}.json")


@app.get("/api/pod/health")
def pod_health(host: str = Query("", alias="pod")) -> dict:
    # `pod` lets Settings test an address before saving it.
    return pod.health(host.strip() or None)


@app.get("/api/pod/models")
def pod_models() -> list[dict]:
    try:
        return pod.list_models()
    except OSError as e:
        raise HTTPException(502, f"can't reach {config.settings()['pod']}: {e}") from e


class UploadBody(BaseModel):
    model: str
    token: str
    enable: bool = False


@app.post("/api/pod/models")
def upload_model(body: UploadBody) -> dict:
    return pod.upload(body.model, body.token, body.enable)


# The web app


if WEB.exists():
    app.mount("/assets", StaticFiles(directory=WEB / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str) -> Response:
        file = (WEB / path).resolve()
        if path and file.is_file() and WEB.resolve() in file.parents:
            return FileResponse(file)
        return FileResponse(WEB / "index.html")
else:

    @app.get("/", include_in_schema=False)
    def no_web() -> Response:
        return Response("The web app isn't built: cd web && pnpm install && pnpm build. The API is under /api (see /docs).",
                        media_type="text/plain")
