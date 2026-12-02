// Research's HTTP API (research/server.py). Types mirror what each route returns.

export const CLASSES = ['empty', 'sprouted', 'growing', 'ready', 'unhealthy'] as const
export type State = (typeof CLASSES)[number]

export type Box = { x: number, y: number, w: number, h: number }
export type Pod = { slot: number, plant: string | null, plantedAt: string | null, status: string | null, notes?: string | null }

export type ExportSummary = {
  name: string
  exportedAt: string
  window: { from: string, to: string }
  unit: { name: string, id: string, model: string, timezone: string }
  core: string
  counts: Record<string, number>
  captures: number
  photos: number
  bytes: number
}

export type Overview = ExportSummary & {
  perDay: { day: string, upper?: number, lower?: number }[]
  labels: Record<string, number>
  labelSources: Record<string, number>
  pods: Pod[]
  deviceAnalyzers: string[]
  manifest: { analyzers?: { id: string, version: number, label: string, rows: number, primary: boolean }[] }
}

export type CaptureRow = { id: string, camera: 'upper' | 'lower', ts: string, day: string, photo: boolean, brightness: number | null, labels: number }

export type Reading = { state: string, confidence: number, probabilities: Record<string, number> }
export type DeviceReading = Reading & { version: number, revision: string | null }

export type LabelRow = {
  captureId: string
  ts: string
  camera: string
  slot: number
  label: string
  labelledAt: string
  plant: string | null
  plantedAt: string | null
  daysSinceSowing: number | null
  source: string | null
  suggested: string | null
  suggestedBy: string | null
  suggestedConfidence: number | null
}

export type SlotDetail = {
  slot: number
  box: Box
  label: LabelRow | null
  cover: Record<string, number>
  device: Record<string, DeviceReading>
  pod: Pod | null
  // What leaf cover alone says (empty / sprouted / growing / ready), null without cover.
  rules?: string | null
}

export type CaptureDetail = {
  capture: { id: string, camera: string, ts: string }
  photo: boolean
  file?: string | null
  width: number
  height: number
  brightness: number | null
  slots: SlotDetail[]
  prev: string | null
  next: string | null
}

export type Predictions = Record<string, { dark: true } | { slots: Record<string, Reading> }>

export type SeriesPoint = {
  id: string
  ts: string
  photo: boolean
  brightness: number | null
  cover: Record<string, number>
  device: Record<string, DeviceReading>
  label: string | null
}

export type Telemetry = Record<string, { n: number, points: [number, number, number, number][] }>

export type Param = { name: string, flag: string, kind: 'bool' | 'int' | 'float' | 'str', default: unknown, help: string | null }
export type Trainer = { id: string, title: string, description: string, params: Param[] }

export type JobStatus = 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted' | 'queued'
export type Job = {
  id: string
  kind: 'sync' | 'train' | 'evaluate' | 'timelapse'
  title: string
  params: Record<string, unknown>
  status: JobStatus
  createdAt: string
  finishedAt: string | null
  exitCode: number | null
  epochs?: { epoch: number, of: number, loss: number, seconds: number }[]
  // A timelapse run: frames rendered so far, from its log; null while it picks stills.
  frames?: { done: number, of: number } | null
}

// Timelapse videos (research/timelapse.py): what a run made, from its timelapse.json.
export type TimelapseScope = 'pod' | 'upper' | 'lower' | 'both'
export type TimelapseDoc = {
  frames: number
  // What `stills` counts: capture rounds when both cameras are stacked.
  stills: number
  of?: 'stills' | 'rounds'
  skipped: Record<string, number>
  fps: number
  seconds: number
  size: [number, number]
  sample: 'all' | 'hour' | 'day'
  normalise: 'off' | 'exposure' | 'colour'
  files: { mp4?: number, gif?: number }
  first: string
  last: string
  sown: string | null
}

export type Scores = {
  n: number
  abstained: number
  accuracy: number | null
  macroF1: number | null
  recall: Record<string, number>
  confusion: Record<string, Record<string, number>>
}

export type Report = {
  real?: { model: Scores, rules: Scores, note: string }
  synthetic?: { model: Scores, rules: Scores, note: string }
  data?: { captures: number, window: [string, string] | null, trainedThrough?: string | null, labels: { real: Record<string, number>, skipped: Record<string, number> }, synthetic: string[], holdout: number }
}

export type Model = {
  id: string
  sha256: string
  source: 'run' | 'imported'
  job: string | null
  file: string
  bytes: number
  analyzer: string
  version: number
  revision: string
  classes: string[]
  trainedAt: string | null
  notes: string | null
  minBrightness: number | null
  training: Report | null
  layers: number[]
}

export type PodModel = {
  id: string
  source: 'shipped' | 'uploaded'
  version: number
  revision: string
  trainedAt: string | null
  uploadedAt: string | null
  enabled: boolean
  primary: boolean
}

export type EvalRow = {
  id: string
  ts: string
  camera: string
  slot: number
  human: string | null
  source: string | null
  // A label reviewed in Research, when one exists (seeded already shown as empty).
  verified?: string | null
  weak: string | null
  reason: string
  cover: number | null
  rules: string | null
  // Rules v3 (docs/leaf-cover-v3.md): its 24 h median cover and call, read from local photos; runs before it lack both.
  coverV3?: number | null
  rulesV3?: string | null
  device: Record<string, string>
  // The unit's confidence in its call; runs before this field existed lack it.
  deviceConf?: Record<string, number>
  models: Record<string, number[]>
}

export type EvalDoc = {
  export: string
  models: Record<string, { revision: string, version: number, trainedAt: string | null, window: [string, string] | null, trainedThrough?: string | null }>
  classes: string[]
  dark: number
  rows: EvalRow[]
  // Each unit analyser's model revisions in the export, so a local copy of the unit's weights can say so.
  deviceRevisions?: Record<string, string[]>
}

// Per reader, per lit still: [class index, confidence, chance of a plant (1 - P(empty))], or null.
export type TimelineCell = [number, number | null, number | null] | null
export type Timeline = {
  classes: string[]
  readers: { key: string, label: string, revisions?: string[] }[]
  // `gaps`: [start, end] of every stretch with no still at all (the unit wasn't capturing), not lights-off nights.
  cameras: Record<string, { ids: string[], ts: string[], gaps: [string, string][] }>
  slots: Record<string, Record<string, TimelineCell[]>>
  // slot -> reader -> still indices a human called `seeded` (the cells read empty, as training does).
  seeded?: Record<string, Record<string, number[]>>
}

export type Settings = { pod: string, ssh: string, remoteCaptures: string, images: string, days: number, data: string }

// Review labels (research/review.py). A labeller is A; an optional second one, B, is what A is compared with.
export type Labeller = { name: string, candidates: number, reviewed: number }
export type ReviewView = 'all' | 'agree' | 'disagree' | 'single'
export type ReviewDecision = { decision: 'accepted' | 'corrected' | 'unclear', label: string | null, labeller: string | null, at: string, batch: string | null }
export type ReviewItem = {
  id: string
  captureId: string
  slot: number
  camera: string
  ts: string
  plant: string | null
  sown: string | null
  day: number | null
  proposal: string
  confidence: number | null
  note: string | null
  other: { label: string, confidence: number | null, note: string | null } | null
  view: ReviewView
  podLabel: { state: string, at: string, source: string | null } | null
  differs: boolean
  unit: { state: string, p: number | null } | null
  local: { state: string, p: number } | null
  cover: number | null
  decision: ReviewDecision | null
}
export type ReviewGroup = {
  pod: number
  camera: string
  plant: string | null
  sown: string | null
  podLabel: { state: string, at: string } | null
  n: number
  differs: number
  minGapHours: number | null
  items: ReviewItem[]
}
export type ReviewProgress = { total: number, reviewed: number, accepted: number, changed: number, cantTell: number }
export type ReviewPage = {
  labeller: string
  against: string | null
  model: { id: string, revision: string, version: number, cached: boolean } | null
  views: Partial<Record<ReviewView, number>>
  counts: Record<string, number>
  differs: number
  sure: { hi: number, lo: number }
  progress: ReviewProgress
  agree: { total: number, todo: number, reviewed: number, bothUnclear: number, byClass: Record<string, number>, safe: number } | null
  disagree: { total: number, todo: number, kinds: { a: string, b: string, n: number }[] } | null
  safe: number
  total: number
  pods: number
  // Pages start at a pod: `index` is the first pod's position, `next` / `prev` the pod the next / previous page starts at.
  index: number
  perPage: number
  next: number | null
  prev: number | null
  groups: ReviewGroup[]
}
export type Trust = {
  labeller: string
  total: number
  reviewed: number
  counts: Record<string, number>
  gold: null | {
    crops: number
    unclear: number
    exact: number | null
    called: number | null
    modelClasses: number | null
    recall: Record<string, { found: number, of: number }>
    classes: string[]
    matrix: Record<string, Record<string, number>>
    sure: { n: number, right: number, rate: number | null }
  }
}
export type DecisionResult = { batch: string | null, written: number, ids: string[], skipped: string[] }

export class ApiError extends Error {}

async function request<T>(method: string, path: string, body?: unknown, raw?: BodyInit): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  })
  if (!res.ok) {
    const text = await res.text()
    let detail = text
    try {
      detail = JSON.parse(text).detail ?? text
    }
    catch { /* not JSON */ }
    throw new ApiError(typeof detail === 'string' ? detail : JSON.stringify(detail))
  }
  return res.json() as Promise<T>
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
  upload: <T>(path: string, file: Blob) => request<T>('POST', path, undefined, file),
}

const e = encodeURIComponent
export const img = {
  still: (exp: string, cid: string, w = 480) => `/img/${e(exp)}/${e(cid)}.jpg?w=${w}`,
  crop: (exp: string, cid: string, slot: number, size = 160) => `/img/${e(exp)}/${e(cid)}/${slot}.jpg?size=${size}`,
}
export const paths = {
  exp: (exp: string) => `/api/exports/${e(exp)}`,
  captures: (exp: string) => `/api/exports/${e(exp)}/captures`,
  capture: (exp: string, cid: string) => `/api/exports/${e(exp)}/captures/${e(cid)}`,
  predict: (exp: string, cid: string, models: string[]) => `/api/exports/${e(exp)}/captures/${e(cid)}/predict?models=${models.map(e).join(',')}`,
  slot: (exp: string, slot: number) => `/api/exports/${e(exp)}/slots/${slot}`,
  labels: (exp: string) => `/api/exports/${e(exp)}/labels`,
  timeline: (exp: string, models: string[], slots: number[] = []) =>
    `/api/exports/${e(exp)}/timeline?models=${models.map(e).join(',')}${slots.length ? `&slots=${slots.join(',')}` : ''}`,
  telemetry: (exp: string, since?: string) => `/api/exports/${e(exp)}/telemetry${since ? `?since=${e(since)}` : ''}`,
  job: (id: string) => `/api/jobs/${e(id)}`,
  jobFile: (id: string, name: string) => `/api/jobs/${e(id)}/files/${name}`,
}

// Overview additions: each pod's leaf cover in its camera's newest lit still, stretches with no stills, each day's
// hourly stills per camera, when the lights were off (from dark stills), and the ranked findings for "Needs attention".
export type PodStatus = Pod & { cover: number | null, coverState: string | null, coverAt: string | null, coverStill: string | null }
export type Attention = { kind: string, tone: 'bad' | 'warn', title: string, detail: string, page: string, params?: Record<string, string | number> }
// One hour of one camera: [lit, dark, no photo here] stills; null outside the export (before it, or not over yet).
export type HourStills = [number, number, number] | null
export type StillHours = { day: string, upper: HourStills[], lower: HourStills[] }
export type OverviewMore = Omit<Overview, 'pods'> & {
  pods: PodStatus[]
  gaps: [string, string][]
  hours: StillHours[]
  lightsOff: [string, string][]
  attention: Attention[]
}

// Labels add why a label can't be right given when its pod was sown, when that's so.
export type LabelRowMore = LabelRow & { sowingConflict: string | null }

// Telemetry buckets with their reading count: [t (s), mean, min, max, readings]; `bucket` is the bucket width in s.
export type TelemetryBuckets = Record<string, { n: number, bucket: number, points: [number, number, number, number, number][] }>

// Train, Runs, Models and Sync (design §5).

/** A trainer as the form builds it: `essential` options show up front, `later` ones can't run yet. */
export type TrainerForm = Omit<Trainer, 'params'> & { params: (Param & { essential: boolean })[], skips: string[], later: boolean }

export type RunData = { real: Record<string, number>, skipped: Record<string, number>, synthetic: string[] }
/** A run as /api/jobs returns it: a training run carries its data once labelled, a failed one its last log line. */
export type Run = Job & { data?: RunData | null, error?: string | null }

/** What a run on an export would train on, from its newest evaluate run plus the labels reviewed here. */
export type LearnFrom = {
  run: string
  at: string
  crops: Record<string, number>
  offUnit: number
  skipped: Record<string, number>
  window: [string, string] | null
  stills: number
  heldOut: number
  synthetic: string[]
  samples: Record<string, { captureId: string, slot: number, ts: string }[]>
}

export type ModelRow = Model & { origin: 'run' | 'core' | 'file' }

export type PodHealth = { ok: boolean, url: string, ms: number, unitTime?: string | null, error?: string }
