import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, type ExportSummary, type Job, type Model, type PodModel } from '../api'
import { Button, Card, Check, Empty, ErrorBox, Field, inputClass, Loading, PageHeader, Select, Tag } from '../components/ui'
import { pct, when } from '../lib/format'
import { go, href, useRoute } from '../lib/router'

export function ModelsPage({ exp }: { exp: string | null }) {
  const qc = useQueryClient()
  const { params } = useRoute()
  const models = useQuery({ queryKey: ['models'], queryFn: () => api.get<Model[]>('/api/models') })
  const exports = useQuery({ queryKey: ['exports'], queryFn: () => api.get<ExportSummary[]>('/api/exports') })
  // The unit is a Pi Zero on lossy Wi-Fi: ask it only when someone presses the button.
  const pod = useQuery({ queryKey: ['pod-models'], queryFn: () => api.get<PodModel[]>('/api/pod/models'), enabled: false, retry: 0 })
  const [selected, setSelected] = useState<string[]>(() => (params.get('evaluate') ? [params.get('evaluate')!] : []))
  const [evalExport, setEvalExport] = useState<string | null>(null)
  const [uploading, setUploading] = useState<string | null>(params.get('upload'))

  const invalidate = () => qc.invalidateQueries({ queryKey: ['models'] })
  const shipped = useMutation({ mutationFn: () => api.post<Model>('/api/models/shipped'), onSuccess: invalidate })
  const importFile = useMutation({ mutationFn: (f: File) => api.upload<Model>('/api/models/import', f), onSuccess: invalidate })
  const remove = useMutation({ mutationFn: (id: string) => api.del(`/api/models/${id}`), onSuccess: invalidate })
  const evaluate = useMutation({
    mutationFn: () => api.post<Job>('/api/evaluate', { export: evalExport ?? exp, models: selected }),
    onSuccess: (job) => {
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      go('jobs', { id: job.id })
    },
  })

  const onPod = new Map((pod.data ?? []).map(m => [m.id, m]))
  const toggle = (id: string) => setSelected(s => (s.includes(id) ? s.filter(x => x !== id) : [...s, id]))

  return (
    <>
      <PageHeader
        title="Models"
        sub="Every weights file from a training run here, plus any you import. Ids are the file's SHA-256 prefix, the same id the unit shows."
        actions={(
          <>
            <Button small onClick={() => shipped.mutate()} disabled={shipped.isPending}>Import core's shipped model</Button>
            <label className="inline-flex cursor-pointer items-center rounded-ctl border border-line-2 px-2.5 py-1 text-xs font-medium hover:bg-active">
              Import a file…
              <input type="file" accept=".json,application/json" className="hidden" onChange={e => e.target.files?.[0] && importFile.mutate(e.target.files[0])} />
            </label>
          </>
        )}
      />
      <ErrorBox error={models.error ?? shipped.error ?? importFile.error ?? remove.error} />
      {models.isLoading && <Loading />}
      {models.data?.length === 0 && <Empty>No models yet. <a className="text-link" href={href('train')}>Train one</a>, or import core's shipped model to compare against.</Empty>}
      {!!models.data?.length && (
        <Card
          title="Here"
          actions={(
            <>
              <Select
                value={evalExport ?? exp ?? ''}
                onChange={setEvalExport}
                options={(exports.data ?? []).map(e => ({ value: e.name, label: e.name }))}
              />
              <Button small variant="primary" disabled={evaluate.isPending || !(evalExport ?? exp)} onClick={() => evaluate.mutate()}>
                Evaluate {selected.length ? `${selected.length} selected` : 'the unit\'s readings'}
              </Button>
            </>
          )}
        >
          <ErrorBox error={evaluate.error} />
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-fg-3">
                <tr>
                  <th className="w-8 py-1" />
                  <th className="py-1 pr-3 font-normal">Revision</th>
                  <th className="py-1 pr-3 font-normal">Version</th>
                  <th className="py-1 pr-3 font-normal">Trained</th>
                  <th className="py-1 pr-3 font-normal">Held-out real</th>
                  <th className="py-1 pr-3 font-normal">From</th>
                  <th className="py-1 pr-3 font-normal">Id</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {models.data?.map(m => (
                  <tr key={m.id} className="border-t border-line align-top">
                    <td className="py-2"><input type="checkbox" aria-label={`Select ${m.revision}`} checked={selected.includes(m.id)} onChange={() => toggle(m.id)} /></td>
                    <td className="py-2 pr-3">
                      <div className="font-medium">{m.revision}</div>
                      {m.notes && <div className="max-w-md text-xs text-fg-3">{m.notes}</div>}
                    </td>
                    <td className="tabular py-2 pr-3">{m.version}</td>
                    <td className="py-2 pr-3 text-fg-2">{when(m.trainedAt)}</td>
                    <td className="tabular py-2 pr-3 text-xs text-fg-2">
                      {m.training?.real ? <>acc {pct(m.training.real.model.accuracy)} · F1 {m.training.real.model.macroF1?.toFixed(2) ?? '–'}</> : '–'}
                    </td>
                    <td className="py-2 pr-3">{m.job ? <a className="text-link" href={href('jobs', { id: m.job })}>run</a> : <Tag>imported</Tag>}</td>
                    <td className="py-2 pr-3">
                      <span className="font-mono text-xs">{m.id}</span>
                      {onPod.has(m.id) && <div><Tag tone="ok">{onPod.get(m.id)!.enabled ? 'on the unit, running' : 'on the unit'}</Tag></div>}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap">
                      <a href={`/api/models/${m.id}/file`} className="mr-1.5"><Button small>Download</Button></a>
                      <Button small onClick={() => setUploading(m.id)}>Upload…</Button>
                      {m.source === 'imported' && <Button small variant="danger" className="ml-1.5" onClick={() => remove.mutate(m.id)}>Remove</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-fg-3">Evaluation runs every selected model, every pod-state analyser the unit ran and the leaf-cover rules over each lit crop, then compares them with human and weak labels.</p>
        </Card>
      )}
      {uploading && models.data && <Upload model={models.data.find(m => m.id === uploading)!} onClose={() => setUploading(null)} onDone={() => void pod.refetch()} />}
      <Card
        title="On the unit"
        className="mt-5"
        actions={<Button small onClick={() => void pod.refetch()} disabled={pod.isFetching}>{pod.isFetching ? 'Asking…' : pod.data ? 'Refresh' : 'Load from the unit'}</Button>}
      >
        <ErrorBox error={pod.error} />
        {!pod.data && !pod.error && <p className="text-sm text-fg-2">The unit's model registry (GET /api/models). Loaded on request only.</p>}
        {pod.data && (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-fg-3">
              <tr>
                <th className="py-1 pr-3 font-normal">Revision</th>
                <th className="py-1 pr-3 font-normal">Version</th>
                <th className="py-1 pr-3 font-normal">Source</th>
                <th className="py-1 pr-3 font-normal">State</th>
                <th className="py-1 pr-3 font-normal">Id</th>
              </tr>
            </thead>
            <tbody>
              {pod.data.map(m => (
                <tr key={m.id} className="border-t border-line">
                  <td className="py-1.5 pr-3">{m.revision}</td>
                  <td className="tabular py-1.5 pr-3">{m.version}</td>
                  <td className="py-1.5 pr-3 text-fg-2">{m.source}{m.uploadedAt ? ` ${when(m.uploadedAt)}` : ''}</td>
                  <td className="py-1.5 pr-3">{m.primary ? <Tag tone="ok">primary</Tag> : m.enabled ? <Tag tone="ok">running</Tag> : <Tag>off</Tag>}</td>
                  <td className="py-1.5 pr-3 font-mono text-xs">{m.id}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="mt-3 text-xs text-fg-3">Enable, disable, make primary or roll back on the unit's Analysis screen, or with PATCH /api/models/&#123;id&#125;.</p>
      </Card>
    </>
  )
}

// Uploading writes to the unit, so it's always an explicit step: token typed here, never stored by Research.
function Upload({ model, onClose, onDone }: { model: Model, onClose: () => void, onDone: () => void }) {
  const [token, setToken] = useState('')
  const [enable, setEnable] = useState(false)
  const upload = useMutation({ mutationFn: () => api.post('/api/pod/models', { model: model.id, token, enable }), onSuccess: onDone })
  if (!model) return null
  return (
    <Card title={`Upload ${model.revision} v${model.version} to the unit`} className="mt-5" actions={<Button small onClick={onClose}>Close</Button>}>
      {upload.isSuccess
        ? <p className="text-sm text-ok">Uploaded{enable ? ' and enabled: it runs on every new capture as pod-state-' + model.revision : ', disabled'}. Re-run it on stored photos from the unit's Analysis screen.</p>
        : (
            <div className="grid max-w-xl gap-3">
              <p className="text-sm text-fg-2">This writes to the unit. It stores the file as a revision beside the shipped model; nothing replaces the shipped model unless you make it primary there.</p>
              <Field label="Result ingest token" help="Settings → Off-device storage and analysis on the unit. Sent once, not saved.">
                <input type="password" autoComplete="off" className={inputClass} value={token} onChange={e => setToken(e.target.value)} />
              </Field>
              <Check checked={enable} onChange={setEnable}>Enable it now (runs on every new capture)</Check>
              <div><Button variant="primary" disabled={!token || upload.isPending} onClick={() => upload.mutate()}>{upload.isPending ? 'Uploading…' : 'Upload'}</Button></div>
              <ErrorBox error={upload.error} />
            </div>
          )}
    </Card>
  )
}
