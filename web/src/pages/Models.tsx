import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleCheck, Download, FileUp, FlaskConical, PackageOpen, RefreshCw, Trash2, Upload as UploadIcon, X } from 'lucide-react'
import { useState } from 'react'
import { api, type ExportSummary, type ModelRow, type PodModel, type Run, type Settings } from '../api'
import { Button, Card, Check, cx, Empty, ErrorBox, Field, inputClass, Loading, PageHeader, Select, Tag } from '../components/ui'
import { pct, when } from '../lib/format'
import { go, href, useRoute } from '../lib/router'

const kb = (bytes: number) => `${Math.round(bytes / 1000).toLocaleString()} KB`

export function ModelsPage({ exp }: { exp: string | null }) {
  const qc = useQueryClient()
  const { params } = useRoute()
  const models = useQuery({ queryKey: ['models'], queryFn: () => api.get<ModelRow[]>('/api/models') })
  const exports = useQuery({ queryKey: ['exports'], queryFn: () => api.get<ExportSummary[]>('/api/exports') })
  const runs = useQuery({ queryKey: ['jobs'], queryFn: () => api.get<Run[]>('/api/jobs') })
  // The unit is a Pi Zero on lossy Wi-Fi: ask it only when someone presses the button.
  const pod = useQuery({ queryKey: ['pod-models'], queryFn: () => api.get<PodModel[]>('/api/pod/models'), enabled: false, retry: 0 })
  const [selected, setSelected] = useState<string[]>(() => (params.get('evaluate') ? [params.get('evaluate')!] : []))
  const [evalExport, setEvalExport] = useState<string | null>(null)
  const [uploading, setUploading] = useState<string | null>(params.get('upload'))

  const invalidate = () => qc.invalidateQueries({ queryKey: ['models'] })
  const shipped = useMutation({ mutationFn: () => api.post<ModelRow>('/api/models/shipped'), onSuccess: invalidate })
  const importFile = useMutation({ mutationFn: (f: File) => api.upload<ModelRow>('/api/models/import', f), onSuccess: invalidate })
  const remove = useMutation({ mutationFn: (id: string) => api.del(`/api/models/${id}`), onSuccess: invalidate })
  const target = evalExport ?? exp
  const evaluate = useMutation({
    mutationFn: () => api.post<Run>('/api/evaluate', { export: target, models: selected }),
    onSuccess: (job) => {
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      go('jobs', { id: job.id })
    },
  })

  const onPod = new Map((pod.data ?? []).map(m => [m.id, m]))
  const training = (runs.data ?? []).filter(j => j.kind === 'train' && j.status === 'running')
  const toggle = (id: string) => setSelected(s => (s.includes(id) ? s.filter(x => x !== id) : [...s, id]))
  const upModel = models.data?.find(m => m.id === uploading)

  return (
    <>
      <PageHeader
        title="Models"
        sub="Every weights file from a training run here, plus any you import. Ids are the file's SHA-256 prefix, the same id the unit shows."
        actions={(
          <>
            <Button icon={<PackageOpen />} onClick={() => shipped.mutate()} disabled={shipped.isPending}>{shipped.isPending ? 'Importing…' : 'Import core\'s shipped model'}</Button>
            <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-ctl border border-line-2 bg-surface px-3 text-[13px] font-medium hover:bg-active [&>svg]:size-3.5">
              <FileUp />
              Import a file…
              <input type="file" accept=".json,application/json" className="hidden" onChange={e => e.target.files?.[0] && importFile.mutate(e.target.files[0])} />
            </label>
          </>
        )}
      />
      <ErrorBox error={models.error ?? shipped.error ?? importFile.error ?? remove.error} onRetry={models.error ? () => void models.refetch() : undefined} />
      {models.isLoading && <Loading what="Reading weights files" />}
      {models.data?.length === 0 && !training.length && <Empty>No models yet. <a className="text-link" href={href('train')}>Train one</a>, or import core's shipped model to compare against.</Empty>}
      {(!!models.data?.length || training.length > 0) && (
        <Card title="Here" sub={`${models.data?.length ?? 0} weights files`} flush>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-[13px]">
              <thead className="text-left text-xs text-fg-3">
                <tr>
                  <th className="w-10 py-2 pl-4" aria-label="Include" />
                  <th className="py-2 pr-3 font-normal">Revision</th>
                  <th className="py-2 pr-3 font-normal">Version</th>
                  <th className="py-2 pr-3 font-normal">Trained</th>
                  <th className="py-2 pr-3 font-normal">Held-out real</th>
                  <th className="py-2 pr-3 font-normal">Source</th>
                  <th className="py-2 pr-3 font-normal">Id</th>
                  <th className="py-2 pr-3 font-normal" />
                  <th className="py-2 pr-4" />
                </tr>
              </thead>
              <tbody>
                {training.map((j) => {
                  const last = j.epochs?.at(-1)
                  return (
                    <tr key={j.id} className="border-t border-line align-top">
                      <td className="py-2.5 pl-4" />
                      <td className="py-2.5 pr-3 font-mono text-xs whitespace-nowrap text-fg">{String(j.params.revision ?? 'local')}</td>
                      <td className="tabular py-2.5 pr-3">{String(j.params.version ?? '–')}</td>
                      <td className="py-2.5 pr-3 text-fg-2">{last ? `epoch ${last.epoch} of ${last.of}` : 'starting'}</td>
                      <td className="py-2.5 pr-3 text-fg-3">when it finishes</td>
                      <td className="py-2.5 pr-3"><a className="text-link" href={href('jobs', { id: j.id })}>run →</a></td>
                      <td className="py-2.5 pr-3 text-fg-3">–</td>
                      <td className="py-2.5 pr-3"><Tag tone="ok">training</Tag></td>
                      <td className="py-2.5 pr-4" />
                    </tr>
                  )
                })}
                {models.data?.map((m) => {
                  const unit = onPod.get(m.id)
                  const on = selected.includes(m.id)
                  return (
                    <tr key={m.id} className={cx('border-t border-line align-top', on && 'bg-active/60')}>
                      <td className="py-2.5 pl-4"><input type="checkbox" className="accent-[var(--brand)]" aria-label={`Include ${m.revision}`} checked={on} onChange={() => toggle(m.id)} /></td>
                      <td className="py-2.5 pr-3">
                        <div className="font-mono text-xs font-medium whitespace-nowrap text-fg">{m.revision}</div>
                        {m.notes && <div className="mt-0.5 max-w-sm min-w-[240px] text-xs text-fg-3">{m.notes}</div>}
                      </td>
                      <td className="tabular py-2.5 pr-3">{m.version}</td>
                      <td className="py-2.5 pr-3 whitespace-nowrap text-fg-2">{when(m.trainedAt)}</td>
                      <td className="tabular py-2.5 pr-3 text-xs whitespace-nowrap text-fg-2">
                        {m.training?.real ? <>acc {pct(m.training.real.model.accuracy)} · F1 {m.training.real.model.macroF1?.toFixed(2) ?? '–'}</> : '–'}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        {m.job
                          ? <a className="text-link" href={href('jobs', { id: m.job })}>run →</a>
                          : <Tag>{m.origin === 'core' ? 'imported core' : 'imported file'}</Tag>}
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="font-mono text-xs">{m.id}</div>
                        <div className="font-mono text-[11px] whitespace-nowrap text-fg-3" title={m.sha256}>sha {m.sha256.slice(12, 20)}… · {kb(m.bytes)}</div>
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-wrap gap-1">
                          {unit && <Tag tone="ok">on the unit</Tag>}
                          {unit?.enabled && <Tag tone="ok">running</Tag>}
                          {unit?.primary && <Tag solid>primary</Tag>}
                        </div>
                      </td>
                      <td className="py-2.5 pr-4 text-right whitespace-nowrap">
                        <span className="inline-flex gap-1.5">
                          <a href={`/api/models/${m.id}/file`}><Button small icon={<Download />}>Download</Button></a>
                          <Button small icon={<UploadIcon />} onClick={() => setUploading(m.id)}>Upload…</Button>
                          {m.source === 'imported' && <Button small variant="danger" icon={<Trash2 />} onClick={() => window.confirm(`Remove ${m.revision} from this machine?`) && remove.mutate(m.id)}>Remove</Button>}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-line bg-app/40 px-4 py-3">
            <span className="text-[13px]">
              <strong className="tabular">{selected.length}</strong> selected <span className="text-fg-3">(+ unit and rules always)</span>
            </span>
            <span className="flex-1" />
            <Select
              className="min-w-0 font-mono text-xs sm:w-auto"
              value={target ?? ''}
              onChange={setEvalExport}
              options={(exports.data ?? []).map(e => ({ value: e.name, label: e.name }))}
            />
            <Button variant="pri" icon={<FlaskConical />} disabled={evaluate.isPending || !target} onClick={() => evaluate.mutate()}>
              {evaluate.isPending ? 'Starting…' : `Evaluate ${selected.length} selected`}
            </Button>
          </div>
          {evaluate.error && <div className="px-4 pb-3"><ErrorBox error={evaluate.error} /></div>}
        </Card>
      )}
      {uploading && upModel && <UploadPanel model={upModel} onClose={() => setUploading(null)} onDone={() => void pod.refetch()} />}
      <Card
        title="On the unit"
        sub="its model registry, read only when you ask"
        actions={<Button small icon={<RefreshCw />} onClick={() => void pod.refetch()} disabled={pod.isFetching}>{pod.isFetching ? 'Asking…' : pod.data ? 'Refresh' : 'Load from the unit'}</Button>}
      >
        <ErrorBox error={pod.error} title="The unit didn't answer" />
        {!pod.data && !pod.error && <p className="text-[13px] text-fg-2">The unit's Wi-Fi is lossy and it's a Pi Zero, so Research asks for <code className="font-mono text-xs">GET /api/models</code> only when you press Load.</p>}
        {pod.data && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead className="text-left text-xs text-fg-3">
                <tr>
                  <th className="py-1 pr-3 font-normal">Revision</th>
                  <th className="py-1 pr-3 font-normal">Version</th>
                  <th className="py-1 pr-3 font-normal">From</th>
                  <th className="py-1 pr-3 font-normal">State</th>
                  <th className="py-1 pr-3 font-normal">Id</th>
                </tr>
              </thead>
              <tbody>
                {pod.data.map(m => (
                  <tr key={m.id} className="border-t border-line">
                    <td className="py-1.5 pr-3 font-mono text-xs">{m.revision}</td>
                    <td className="tabular py-1.5 pr-3">{m.version}</td>
                    <td className="py-1.5 pr-3 text-fg-2">{m.source}{m.uploadedAt ? ` ${when(m.uploadedAt)}` : ''}</td>
                    <td className="py-1.5 pr-3">
                      <span className="inline-flex gap-1">
                        {m.primary && <Tag solid>primary</Tag>}
                        {m.enabled ? <Tag tone="ok">running</Tag> : <Tag>off</Tag>}
                      </span>
                    </td>
                    <td className="py-1.5 pr-3 font-mono text-xs">{m.id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-fg-3">Enable, disable, make primary or roll back on the unit's Analysis screen.</p>
      </Card>
    </>
  )
}

// Uploading writes to the unit, so it's always an explicit step: token typed here, never stored by Research.
function UploadPanel({ model, onClose, onDone }: { model: ModelRow, onClose: () => void, onDone: () => void }) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<Settings>('/api/settings') })
  const [token, setToken] = useState('')
  const [enable, setEnable] = useState(false)
  const upload = useMutation({
    mutationFn: () => api.post('/api/pod/models', { model: model.id, token, enable }),
    onSuccess: () => {
      setToken('')
      onDone()
    },
  })
  return (
    <Card title="Upload to the unit" sub={`${model.revision} · version ${model.version}`} actions={<Button small variant="ghost" icon={<X />} onClick={onClose}>Close</Button>}>
      {upload.isSuccess
        ? (
            <p className="flex items-center gap-2 text-[13px] text-ok">
              <CircleCheck className="size-4" />
              Uploaded{enable ? ` and enabled: it runs on every new still as pod-state-${model.revision}` : ', not enabled'}. Re-run it over stored photos from the unit's Analysis screen.
            </p>
          )
        : (
            <div className="grid max-w-2xl gap-4">
              <p className="text-[13px] text-fg-2">This writes to the unit. The file is stored as a revision beside the shipped model; nothing is replaced unless you make it primary there.</p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-ctl border border-line bg-app px-3 py-2.5 text-xs">
                <dt className="text-fg-3">Destination</dt>
                <dd className="truncate font-mono">POST http://{settings.data?.pod ?? '…'}/api/models</dd>
                <dt className="text-fg-3">File</dt>
                <dd className="truncate font-mono">{model.file} · {kb(model.bytes)} · sha {model.sha256.slice(0, 12)}</dd>
                <dt className="text-fg-3">Revision</dt>
                <dd className="font-mono">pod-state-{model.revision} · version {model.version}</dd>
              </dl>
              <Field label="Result ingest token" help="On the unit: Settings → Off-device storage and analysis. Sent once, never saved.">
                <input type="password" autoComplete="off" className={inputClass} value={token} onChange={e => setToken(e.target.value)} />
              </Field>
              <div>
                <Check checked={enable} onChange={setEnable}>Enable it now</Check>
                <p className="mt-1 pl-6 text-xs text-fg-3">{enable ? 'It runs beside the shipped model on every new still from now on.' : 'Stored but off: nothing on the unit changes until you enable it there.'}</p>
              </div>
              <div><Button variant="pri" icon={<UploadIcon />} disabled={!token || upload.isPending} onClick={() => upload.mutate()}>{upload.isPending ? 'Uploading…' : 'Upload'}</Button></div>
              <ErrorBox error={upload.error} title="The upload didn't go through" />
            </div>
          )}
    </Card>
  )
}
