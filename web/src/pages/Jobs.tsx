import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Download, FlaskConical, Info, Square, Trash2, Upload } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { api, CLASSES, paths, type ModelRow, type Report, type Run, type RunData, type Scores, type TrainerForm } from '../api'
import { Confusion, LineChart } from '../components/charts'
import { JobLog } from '../components/JobLog'
import { TimelapseView } from '../components/Timelapse'
import { Button, Card, cx, Empty, ErrorBox, Loading, PageHeader, Segmented, StateChip, StatusTag, Tag } from '../components/ui'
import { duration, num, pct, when } from '../lib/format'
import { go, href } from '../lib/router'
import { EvalView } from './Evaluate'

const KINDS = { train: 'Training', evaluate: 'Evaluate', sync: 'Sync', timelapse: 'Timelapse' } as Record<string, string>
const STATUSES = ['running', 'done', 'failed', 'cancelled', 'interrupted'] as const

const secs = (s: number) => duration(new Date(0).toISOString(), new Date(s * 1000).toISOString())

/** Where a training run is: its last epoch, and the time left at the pace so far. */
function progress(j: Run) {
  const last = j.epochs?.at(-1)
  if (!last) return null
  const per = last.seconds / last.epoch
  return { ...last, per, left: Math.round(per * (last.of - last.epoch)) }
}

function runError(j: Run): string | null {
  if (j.status === 'interrupted') return 'Interrupted: Research stopped while it ran'
  if (j.status === 'failed') return j.error ?? `exit ${j.exitCode ?? '?'}`
  return null
}

export function JobsPage({ params }: { params: URLSearchParams }) {
  const id = params.get('id')
  const jobs = useQuery({
    queryKey: ['jobs'],
    queryFn: () => api.get<Run[]>('/api/jobs'),
    refetchInterval: q => (q.state.data?.some(j => j.status === 'running') ? 2000 : false),
  })
  const [kind, setKind] = useState('all')
  const [status, setStatus] = useState('all')
  if (id) return <JobDetail id={id} />
  const all = jobs.data ?? []
  const byKind = all.filter(j => kind === 'all' || j.kind === kind)
  const shown = byKind.filter(j => status === 'all' || j.status === status)
  return (
    <>
      <PageHeader title="Runs" sub="Every sync, training run, evaluation and timelapse, newest first. Each keeps its log and output in Research's data folder." />
      {jobs.isLoading && <Loading what="Reading runs" />}
      <ErrorBox error={jobs.error} onRetry={() => void jobs.refetch()} />
      {jobs.data?.length === 0 && <Empty>Nothing has run yet. <a className="text-link" href={href('train')}>Train a model</a> or <a className="text-link" href={href('sync')}>sync</a>.</Empty>}
      {all.length > 0 && (
        <Card
          flush
          title="Runs"
          sub={`${shown.length} of ${all.length}`}
          actions={(
            <>
              <Segmented
                label="Kind"
                value={kind}
                onChange={setKind}
                options={[{ value: 'all', label: 'All', count: all.length }, ...Object.entries(KINDS).map(([k, l]) => ({ value: k, label: l, count: all.filter(j => j.kind === k).length }))]}
              />
              <Segmented
                label="Status"
                value={status}
                onChange={setStatus}
                options={[{ value: 'all', label: 'Any' }, ...STATUSES.filter(s => byKind.some(j => j.status === s)).map(s => ({ value: s, label: s, count: byKind.filter(j => j.status === s).length }))]}
              />
            </>
          )}
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-[13px]">
              <thead className="text-left text-xs text-fg-3">
                <tr>
                  <th className="px-4 py-2 font-normal">Run</th>
                  <th className="py-2 pr-3 font-normal">Kind</th>
                  <th className="py-2 pr-3 font-normal">Status</th>
                  <th className="py-2 pr-3 font-normal">Started</th>
                  <th className="py-2 pr-4 font-normal">Took</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((j) => {
                  const p = progress(j)
                  const err = runError(j)
                  const running = j.status === 'running'
                  return (
                    <tr key={j.id} className={cx('border-t border-line align-top', running && 'bg-okbg')}>
                      <td className={cx('px-4 py-2', running && 'shadow-[inset_2px_0_0_var(--ok)]')}>
                        <a className="font-medium text-fg hover:text-link" href={href('jobs', { id: j.id })}>{j.title}</a>
                        {running && (
                          <div className="mt-1 flex max-w-md items-center gap-2 text-xs text-fg-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-active">
                              {p || j.frames
                                ? <div className="h-1.5 rounded-full bg-brand" style={{ width: `${(p ? p.epoch / p.of : j.frames!.done / j.frames!.of) * 100}%` }} />
                                : <div className="h-1.5 w-1/3 animate-pulse rounded-full bg-brand" />}
                            </div>
                            <span className="tabular whitespace-nowrap">{p ? `epoch ${p.epoch} of ${p.of} · loss ${p.loss.toFixed(2)} · ~${secs(p.left)} left` : j.frames ? `frame ${j.frames.done} of ${j.frames.of}` : 'starting'}</span>
                          </div>
                        )}
                        {err && <div className="mt-0.5 max-w-xl truncate font-mono text-xs text-danger" title={err}>{err}</div>}
                      </td>
                      <td className="py-2 pr-3"><Tag>{KINDS[j.kind] ?? j.kind}</Tag></td>
                      <td className="py-2 pr-3"><StatusTag status={j.status} /></td>
                      <td className="py-2 pr-3 whitespace-nowrap text-fg-2">{when(j.createdAt)}</td>
                      <td className="tabular py-2 pr-4 whitespace-nowrap text-fg-2">{running ? `${duration(j.createdAt, null)} so far` : duration(j.createdAt, j.finishedAt)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {!shown.length && <p className="px-4 py-6 text-center text-[13px] text-fg-3">No runs match these filters.</p>}
          </div>
        </Card>
      )}
    </>
  )
}

function JobDetail({ id }: { id: string }) {
  const qc = useQueryClient()
  const job = useQuery({
    queryKey: ['job', id],
    queryFn: () => api.get<Run>(paths.job(id)),
    refetchInterval: q => (q.state.data?.status === 'running' ? 2000 : false),
  })
  const j = job.data
  const train = j?.kind === 'train'
  const done = j?.status === 'done'
  const report = useQuery({ queryKey: ['report', id], queryFn: () => api.get<Report>(paths.jobFile(id, 'report.json')), enabled: done && train })
  const models = useQuery({ queryKey: ['models'], queryFn: () => api.get<ModelRow[]>('/api/models'), enabled: done && train })
  const trainers = useQuery({ queryKey: ['trainers'], queryFn: () => api.get<TrainerForm[]>('/api/trainers'), enabled: train })
  const skips = trainers.data?.find(t => t.id === j?.params.trainer)?.skips ?? []
  const model = models.data?.find(m => m.job === id)
  const cancel = useMutation({
    mutationFn: () => api.post(`${paths.job(id)}/cancel`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['job', id] })
      void qc.invalidateQueries({ queryKey: ['jobs'] })
    },
  })
  const del = useMutation({
    mutationFn: () => api.del(paths.job(id)),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      void qc.invalidateQueries({ queryKey: ['models'] })
      go('jobs')
    },
  })
  if (job.isLoading) return <Loading what="Reading the run" />
  if (job.error) return <ErrorBox error={job.error} onRetry={() => void job.refetch()} />
  if (!j) return null
  const running = j.status === 'running'
  const epochs = j.epochs ?? []
  const p = progress(j)
  const err = runError(j)
  const data: RunData | null = report.data?.data
    ? { real: report.data.data.labels.real, skipped: report.data.data.labels.skipped, synthetic: report.data.data.synthetic }
    : j.data ?? null

  const loss = epochs.length > 0 && (
    <Card title="Loss" sub="training loss per epoch">
      <LineChart
        height={200}
        series={[{ label: 'Training loss', color: 'var(--brand)', points: epochs.map(e => ({ x: e.epoch, y: e.loss })) }]}
        yMin={0}
        xMax={p?.of}
        ahead={running && p && p.epoch < p.of ? { from: p.epoch, label: p.of - p.epoch === 1 ? `epoch ${p.of} to come` : `epochs ${p.epoch + 1}–${p.of} to come` } : undefined}
        formatX={x => `epoch ${x}`}
        formatY={y => y.toFixed(3)}
      />
    </Card>
  )

  return (
    <>
      <div>
        <a href={href('jobs')} className="inline-flex items-center gap-1 text-xs text-fg-3 hover:text-fg"><ArrowLeft className="size-3.5" />Runs</a>
      </div>
      <PageHeader
        title={j.title}
        sub={(
          <span className="inline-flex flex-wrap items-center gap-2">
            <Tag>{KINDS[j.kind] ?? j.kind}</Tag>
            <StatusTag status={j.status} />
            <span>started {when(j.createdAt)} · {running ? `${duration(j.createdAt, null)} so far` : `took ${duration(j.createdAt, j.finishedAt)}`}</span>
            <span className="font-mono text-xs text-fg-3">{j.id}</span>
          </span>
        )}
        actions={running
          ? <Button variant="danger" icon={<Square />} disabled={cancel.isPending} onClick={() => cancel.mutate()}>Cancel</Button>
          : <Button variant="ghost" icon={<Trash2 />} onClick={() => window.confirm('Delete this run and its files (including its model)?') && del.mutate()}>Delete</Button>}
      />
      <ErrorBox error={cancel.error ?? del.error} />
      {err && !train && <ErrorBox title={j.status === 'interrupted' ? 'Interrupted' : 'This run failed'} error={err} />}

      {train && !done && (
        <>
          <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <ProgressCard j={j} />
            {loss || (
              <Card title="Loss" sub="training loss per epoch">
                <p className="py-6 text-center text-[13px] text-fg-3">{running ? 'The first point lands when epoch 1 finishes.' : 'No epochs logged.'}</p>
              </Card>
            )}
          </div>
          {data && <TrainingData data={data} skips={skips} holdout={Number(j.params.holdout ?? 0.2)} />}
          {running && <p className="text-xs text-fg-3">Scores and the model card appear when epoch {p?.of ?? String(j.params.epochs ?? 14)} finishes.</p>}
        </>
      )}

      {train && done && (
        <>
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <ModelCard model={model} loading={models.isLoading} />
            {data && <TrainingData data={data} skips={skips} holdout={report.data?.data?.holdout ?? 0.2} window={report.data?.data?.window ?? null} />}
          </div>
          <ErrorBox error={report.error} />
          {report.data?.real && (
            <HeldOut
              title="Held-out real crops"
              sub={`the newest ${Math.round((report.data.data?.holdout ?? 0.2) * 100)} % of stills, never trained on`}
              note={report.data.real.note}
              model={report.data.real.model}
              rules={report.data.real.rules}
              byConstruction
            />
          )}
          {report.data?.synthetic && (
            <HeldOut
              title="Held-out synthetic plants"
              sub="painted on held-out empties"
              note={`${report.data.synthetic.note} Synthetic scores say nothing about real seedlings.`}
              model={report.data.synthetic.model}
              rules={report.data.synthetic.rules}
            />
          )}
        </>
      )}

      {j.kind === 'evaluate' && done && <EvalView jobId={id} />}
      {j.kind === 'timelapse' && done && <TimelapseView jobId={id} />}

      <div className={cx('grid gap-4', train && done && loss && 'xl:grid-cols-2')}>
        {train && done && loss}
        <Card title="Log" sub={running ? 'live' : undefined}>
          <JobLog id={id} running={running} height={j.kind === 'evaluate' && done ? 'h-40' : train && done ? 'h-[200px]' : 'h-96'} />
        </Card>
      </div>
    </>
  )
}

function ProgressCard({ j }: { j: Run }) {
  const p = progress(j)
  const running = j.status === 'running'
  const of = p?.of ?? Number(j.params.epochs ?? 14)
  return (
    <Card title="Progress" actions={<StatusTag status={j.status} />}>
      <div className="text-[22px] leading-tight font-bold">
        {p ? <>Epoch {p.epoch} <span className="font-medium text-fg-3">of {p.of}</span></> : running ? 'Labelling crops' : 'Stopped before epoch 1'}
      </div>
      <div className="tabular mt-1 text-xs text-fg-2">
        {p
          ? <>loss {p.loss.toFixed(4)} · {Math.round(p.per)} s an epoch{running ? ` · ~${secs(p.left)} left` : ''}</>
          : running ? `${duration(j.createdAt, null)} in; the first epoch follows` : runError(j)}
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-active">
        {p
          ? <div className={cx('h-1.5 rounded-full', running ? 'bg-brand' : 'bg-fg-3')} style={{ width: `${(p.epoch / p.of) * 100}%` }} />
          : running && <div className="h-1.5 w-1/4 animate-pulse rounded-full bg-brand" />}
      </div>
      <div className="mt-2 flex gap-1" aria-label={`${p?.epoch ?? 0} of ${of} epochs done`}>
        {Array.from({ length: of }, (_, i) => (
          <span
            key={i}
            title={`epoch ${i + 1}`}
            className={cx('h-2 flex-1 rounded-[2px]', i < (p?.epoch ?? 0) ? 'bg-brand' : i === (p?.epoch ?? 0) && running ? 'animate-pulse bg-brand/40' : 'bg-active')}
          />
        ))}
      </div>
      {!running && runError(j) && <div className="mt-3 font-mono text-xs break-words text-danger">{runError(j)}</div>}
    </Card>
  )
}

function ModelCard({ model, loading }: { model: ModelRow | undefined, loading: boolean }) {
  if (!model) {
    return (
      <Card title="Model">
        {loading ? <Loading what="Reading the model" /> : <p className="text-[13px] text-fg-2">No weights file from this run.</p>}
      </Card>
    )
  }
  return (
    <Card title="Model" sub="pod-state.json">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-mono text-[17px] font-medium">{model.revision}</span>
        <Tag solid>version {model.version}</Tag>
      </div>
      {model.notes && <p className="mt-1.5 text-[13px] text-fg-2">{model.notes}</p>}
      <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
        <dt className="text-fg-3">id</dt>
        <dd className="font-mono">{model.id}</dd>
        <dt className="text-fg-3">sha-256</dt>
        <dd className="truncate font-mono text-fg-2" title={model.sha256}>{model.sha256.slice(0, 24)}…</dd>
        <dt className="text-fg-3">size</dt>
        <dd className="tabular text-fg-2">{num(Math.round(model.bytes / 1000))} KB · core takes 2,000 KB at most</dd>
        <dt className="text-fg-3">trained</dt>
        <dd className="text-fg-2">{when(model.trainedAt)}</dd>
      </dl>
      <div className="mt-4 flex flex-wrap gap-2">
        <a href={`/api/models/${model.id}/file`}><Button icon={<Download />}>Download</Button></a>
        <Button icon={<FlaskConical />} onClick={() => go('models', { evaluate: model.id })}>Evaluate</Button>
        <Button icon={<Upload />} onClick={() => go('models', { upload: model.id })}>Upload to unit…</Button>
      </div>
    </Card>
  )
}

export function TrainingData({ data, skips, holdout, window }: { data: RunData, skips: string[], holdout: number, window?: [string, string] | null }) {
  const total = Object.values(data.real).reduce((a, b) => a + b, 0)
  const left = Object.entries(data.skipped).filter(([r, n]) => skips.includes(r) && n > 0).sort((a, b) => b[1] - a[1])
  const by = Object.entries(data.skipped).filter(([r, n]) => !skips.includes(r) && n > 0).sort((a, b) => b[1] - a[1])
  return (
    <Card title="Training data" sub={`${num(total)} labelled crops`}>
      <div className="grid gap-5 text-xs sm:grid-cols-3">
        <div>
          <div className="sp-overline mb-1.5">Crops by class</div>
          <div className="space-y-1">
            {CLASSES.filter(c => data.real[c] || data.synthetic.includes(c)).map(c => (
              <div key={c} className="flex items-center justify-between gap-2">
                <StateChip state={c} sm />
                <span className="tabular text-fg">{data.real[c] ? num(data.real[c]) : <span className="text-fg-3">synthetic only</span>}</span>
              </div>
            ))}
          </div>
          {by.length > 0 && (
            <>
              <div className="sp-overline mt-3 mb-1">Labelled by</div>
              {by.map(([r, n]) => (
                <div key={r} className="flex justify-between gap-2 text-fg-2">
                  <span>{r === 'human' ? 'the unit\'s labels' : r}</span>
                  <span className="tabular">{num(n)}</span>
                </div>
              ))}
            </>
          )}
        </div>
        <div>
          <div className="sp-overline mb-1.5">Left out</div>
          {left.length
            ? left.map(([r, n]) => (
                <div key={r} className="flex justify-between gap-2 text-fg-2">
                  <span>{r}</span>
                  <span className="tabular text-fg">{num(n)}</span>
                </div>
              ))
            : <span className="text-fg-3">nothing</span>}
        </div>
        <dl className="space-y-2">
          {window !== undefined && (
            <div>
              <dt className="sp-overline">Window</dt>
              <dd className="text-fg-2">{window ? `${when(window[0])} – ${when(window[1])}` : '–'}</dd>
            </div>
          )}
          <div>
            <dt className="sp-overline">Held out</dt>
            <dd className="text-fg-2">newest {Math.round(holdout * 100)} % of stills</dd>
          </div>
          <div>
            <dt className="sp-overline">Synthetic</dt>
            <dd className="flex flex-wrap gap-1 pt-0.5">{data.synthetic.length ? data.synthetic.map(c => <StateChip key={c} state={c} sm />) : <span className="text-fg-3">none</span>}</dd>
          </div>
        </dl>
      </div>
    </Card>
  )
}

function ScoreBlock({ title, s, tag }: { title: string, s: Scores, tag?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-semibold">{title}</span>
        {tag}
      </div>
      <div className="mb-3 grid grid-cols-3 gap-2">
        {([['accuracy', pct(s.accuracy)], ['macro F1', s.macroF1?.toFixed(2) ?? '–'], ['crops', num(s.n)]] as const).map(([k, v]) => (
          <div key={k} className="rounded-ctl border border-line px-2.5 py-1.5">
            <div className="sp-overline">{k}</div>
            <div className="tabular text-[17px] font-bold">{v}</div>
          </div>
        ))}
      </div>
      <Confusion matrix={s.confusion} classes={CLASSES} />
      {s.abstained > 0 && <p className="mt-1 text-xs text-fg-3">{num(s.abstained)} abstained</p>}
    </div>
  )
}

function HeldOut({ title, sub, note, model, rules, byConstruction }: { title: string, sub: string, note: string, model: Scores, rules: Scores, byConstruction?: boolean }) {
  return (
    <Card title={title} sub={sub}>
      <div className="mb-4 flex gap-2 rounded-ctl border border-line bg-app px-3 py-2 text-xs text-fg-2">
        <Info className="mt-0.5 size-3.5 shrink-0 text-fg-3" />
        <span>{note}</span>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <ScoreBlock title="Model" s={model} />
        <ScoreBlock title="Rules (leaf cover)" s={rules} tag={byConstruction && <Tag tone="warn">By construction — not a score</Tag>} />
      </div>
    </Card>
  )
}
