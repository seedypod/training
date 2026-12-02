import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, CLASSES, paths, type Job, type Model, type Report, type Scores } from '../api'
import { Confusion, LineChart } from '../components/charts'
import { JobLog } from '../components/JobLog'
import { Button, Card, Empty, ErrorBox, Loading, PageHeader, StatusTag } from '../components/ui'
import { duration, pct, when } from '../lib/format'
import { go, href } from '../lib/router'
import { EvalView } from './Evaluate'

export function JobsPage({ params }: { params: URLSearchParams }) {
  const id = params.get('id')
  const jobs = useQuery({
    queryKey: ['jobs'],
    queryFn: () => api.get<Job[]>('/api/jobs'),
    refetchInterval: q => (q.state.data?.some(j => j.status === 'running') ? 2000 : false),
  })
  if (id) return <JobDetail id={id} />
  return (
    <>
      <PageHeader title="Runs" sub="Every sync, training run and evaluation, newest first. Each keeps its log and output in Research's data folder." />
      {jobs.isLoading && <Loading />}
      <ErrorBox error={jobs.error} />
      {jobs.data?.length === 0 && <Empty>Nothing has run yet. <a className="text-link" href={href('train')}>Train a model</a> or <a className="text-link" href={href('sync')}>sync</a>.</Empty>}
      {!!jobs.data?.length && (
        <Card>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-fg-3">
              <tr>
                <th className="py-1 pr-3 font-normal">Run</th>
                <th className="py-1 pr-3 font-normal">Kind</th>
                <th className="py-1 pr-3 font-normal">Status</th>
                <th className="py-1 pr-3 font-normal">Started</th>
                <th className="py-1 pr-3 font-normal">Took</th>
              </tr>
            </thead>
            <tbody>
              {jobs.data?.map(j => (
                <tr key={j.id} className="border-t border-line">
                  <td className="py-1.5 pr-3"><a className="text-link" href={href('jobs', { id: j.id })}>{j.title}</a></td>
                  <td className="py-1.5 pr-3 text-fg-2">{j.kind}</td>
                  <td className="py-1.5 pr-3"><StatusTag status={j.status} /></td>
                  <td className="py-1.5 pr-3 text-fg-2">{when(j.createdAt)}</td>
                  <td className="tabular py-1.5 pr-3 text-fg-2">{duration(j.createdAt, j.finishedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  )
}

function JobDetail({ id }: { id: string }) {
  const qc = useQueryClient()
  const job = useQuery({
    queryKey: ['job', id],
    queryFn: () => api.get<Job>(paths.job(id)),
    refetchInterval: q => (q.state.data?.status === 'running' ? 2000 : false),
  })
  const j = job.data
  const done = j?.status === 'done'
  const report = useQuery({ queryKey: ['report', id], queryFn: () => api.get<Report>(paths.jobFile(id, 'report.json')), enabled: done && j?.kind === 'train' })
  const models = useQuery({ queryKey: ['models'], queryFn: () => api.get<Model[]>('/api/models'), enabled: done && j?.kind === 'train' })
  const model = models.data?.find(m => m.job === id)
  const cancel = useMutation({ mutationFn: () => api.post(`${paths.job(id)}/cancel`), onSuccess: () => qc.invalidateQueries({ queryKey: ['job', id] }) })
  const del = useMutation({
    mutationFn: () => api.del(paths.job(id)),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      void qc.invalidateQueries({ queryKey: ['models'] })
      go('jobs')
    },
  })
  if (job.isLoading) return <Loading />
  if (job.error) return <ErrorBox error={job.error} />
  if (!j) return null
  const running = j.status === 'running'
  const epochs = j.epochs ?? []
  return (
    <>
      <PageHeader
        title={j.title}
        sub={<>{j.kind} · <StatusTag status={j.status} /> · started {when(j.createdAt)} · {duration(j.createdAt, j.finishedAt)}{j.exitCode ? ` · exit ${j.exitCode}` : ''}</>}
        actions={(
          <>
            <Button small onClick={() => go('jobs')}>All runs</Button>
            {running && <Button small variant="danger" onClick={() => cancel.mutate()}>Cancel</Button>}
            {!running && <Button small variant="danger" onClick={() => window.confirm('Delete this run and its files (including its model)?') && del.mutate()}>Delete</Button>}
          </>
        )}
      />
      <ErrorBox error={cancel.error ?? del.error} />
      {j.kind === 'train' && (
        <div className="mb-5 grid gap-5 xl:grid-cols-2">
          <Card title={epochs.length ? `Training loss · epoch ${epochs.at(-1)!.epoch} of ${epochs.at(-1)!.of}` : 'Training loss'}>
            {epochs.length
              ? (
                  <>
                    <div className="mb-2 h-1.5 rounded-full bg-app">
                      <div className="h-1.5 rounded-full bg-[var(--series-1)]" style={{ width: `${(epochs.at(-1)!.epoch / epochs.at(-1)!.of) * 100}%` }} />
                    </div>
                    <LineChart
                      height={180}
                      series={[{ label: 'Loss', color: 'var(--series-1)', points: epochs.map(e => ({ x: e.epoch, y: e.loss })) }]}
                      yMin={0}
                      formatX={x => `epoch ${x}`}
                      formatY={y => y.toFixed(3)}
                    />
                  </>
                )
              : <p className="text-sm text-fg-2">{running ? 'Labelling crops; the first epoch follows.' : 'No epochs logged.'}</p>}
          </Card>
          <Card title="Model">
            {model
              ? (
                  <div className="space-y-2 text-sm">
                    <div><span className="text-fg-2">Revision</span> {model.revision} · <span className="text-fg-2">version</span> {model.version} · <span className="font-mono text-xs">{model.id}</span></div>
                    {model.notes && <p className="text-fg-2">{model.notes}</p>}
                    <div className="flex flex-wrap gap-2 pt-1">
                      <a href={`/api/models/${model.id}/file`}><Button small>Download weights</Button></a>
                      <Button small onClick={() => go('models', { evaluate: model.id })}>Evaluate…</Button>
                      <Button small onClick={() => go('models', { upload: model.id })}>Upload to the unit…</Button>
                    </div>
                  </div>
                )
              : <p className="text-sm text-fg-2">{running ? 'Writes pod-state.json when it finishes.' : 'No model from this run.'}</p>}
          </Card>
        </div>
      )}
      {j.kind === 'train' && report.data && <ReportView report={report.data} />}
      {j.kind === 'evaluate' && done && <EvalView jobId={id} />}
      <Card title="Log" className="mt-5">
        <JobLog id={id} running={running} height={j.kind === 'evaluate' && done ? 'h-40' : 'h-96'} />
      </Card>
    </>
  )
}

function ScoreCard({ title, s, note }: { title: string, s: Scores, note?: string }) {
  return (
    <div>
      <div className="mb-1 text-sm font-medium">{title}</div>
      <div className="mb-2 text-xs text-fg-2">
        accuracy <span className="tabular text-fg">{pct(s.accuracy)}</span> · macro F1 <span className="tabular text-fg">{s.macroF1?.toFixed(3) ?? '–'}</span> · {s.n} crops{s.abstained ? ` · ${s.abstained} abstained` : ''}
      </div>
      <Confusion matrix={s.confusion} classes={CLASSES} />
      {note && <p className="mt-2 text-xs text-fg-3">{note}</p>}
    </div>
  )
}

export function ReportView({ report }: { report: Report }) {
  const d = report.data
  return (
    <div className="space-y-5">
      {d && (
        <Card title="Training data">
          <div className="grid gap-4 text-sm sm:grid-cols-3">
            <div>
              <div className="text-xs text-fg-3">Labelled crops</div>
              {Object.entries(d.labels.real).map(([k, v]) => <div key={k} className="tabular">{k}: {v}</div>)}
            </div>
            <div>
              <div className="text-xs text-fg-3">Skipped or abstained</div>
              {Object.entries(d.labels.skipped).filter(([k]) => k !== 'human').sort((a, b) => b[1] - a[1]).map(([k, v]) => <div key={k} className="tabular text-fg-2">{k}: {v}</div>)}
            </div>
            <div>
              <div className="text-xs text-fg-3">Window</div>
              <div>{d.window ? `${when(d.window[0])} – ${when(d.window[1])}` : '–'}</div>
              <div className="mt-2 text-xs text-fg-3">Synthetic classes</div>
              <div>{d.synthetic.length ? d.synthetic.join(', ') : 'none'}</div>
              <div className="mt-2 text-xs text-fg-3">Held out</div>
              <div>newest {Math.round(d.holdout * 100)} % of stills</div>
            </div>
          </div>
        </Card>
      )}
      {report.real && (
        <Card title="Held-out real crops">
          <div className="grid gap-6 xl:grid-cols-2">
            <ScoreCard title="Model" s={report.real.model} />
            <ScoreCard title="Rule-based (leaf cover)" s={report.real.rules} note={report.real.note} />
          </div>
        </Card>
      )}
      {report.synthetic && (
        <Card title="Held-out synthetic plants">
          <div className="grid gap-6 xl:grid-cols-2">
            <ScoreCard title="Model" s={report.synthetic.model} />
            <ScoreCard title="Rule-based" s={report.synthetic.rules} note={report.synthetic.note} />
          </div>
        </Card>
      )}
    </div>
  )
}
