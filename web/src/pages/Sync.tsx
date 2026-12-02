import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, type ExportSummary, type Job, type Settings } from '../api'
import { JobLog } from '../components/JobLog'
import { Button, Card, ErrorBox, Field, inputClass, PageHeader, StatusTag } from '../components/ui'
import { mb, when } from '../lib/format'
import { href } from '../lib/router'

export function SyncPage({ exportsQuery }: { exportsQuery: UseQueryResult<ExportSummary[]> }) {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<Settings>('/api/settings') })
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api.get<Job[]>('/api/jobs'), refetchInterval: q => (q.state.data?.some(j => j.status === 'running') ? 2000 : false) })
  const [form, setForm] = useState<Settings | null>(null)
  useEffect(() => {
    if (settings.data && !form) setForm(settings.data)
  }, [settings.data, form])
  const save = useMutation({
    mutationFn: (s: Settings) => api.put<Settings>('/api/settings', s),
    onSuccess: (s) => {
      qc.setQueryData(['settings'], s)
      setForm(s)
    },
  })
  const sync = useMutation({
    mutationFn: () => api.post<Job>('/api/sync', { days: form?.days }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['jobs'] }),
  })
  const del = useMutation({
    mutationFn: (name: string) => api.del(`/api/exports/${encodeURIComponent(name)}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['exports'] }),
  })
  const latest = jobs.data?.find(j => j.kind === 'sync')
  const running = latest?.status === 'running'
  const [wasRunning, setWasRunning] = useState(false)
  useEffect(() => {
    if (running) setWasRunning(true)
    else if (wasRunning) {
      setWasRunning(false)
      void qc.invalidateQueries({ queryKey: ['exports'] })
    }
  }, [running, wasRunning, qc])

  const set = (k: keyof Settings, v: string | number) => form && setForm({ ...form, [k]: v })

  return (
    <>
      <PageHeader
        title="Sync & settings"
        sub="Sync copies new photos off the unit with rsync over SSH, then downloads a dataset export without photos. Both are reads; the unit is a Pi Zero, so one sync at a time."
      />
      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Unit" actions={<Button small onClick={() => form && save.mutate(form)} disabled={!form || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>}>
          {form && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="API address" help="host[:port] of the unit's web app"><input className={inputClass} value={form.pod} onChange={e => set('pod', e.target.value)} /></Field>
              <Field label="SSH login" help="For rsync; key-only. Empty skips photos."><input className={inputClass} value={form.ssh} onChange={e => set('ssh', e.target.value)} /></Field>
              <Field label="Photos on the unit"><input className={inputClass} value={form.remoteCaptures} onChange={e => set('remoteCaptures', e.target.value)} /></Field>
              <Field label="Photos here"><input className={inputClass} value={form.images} onChange={e => set('images', e.target.value)} /></Field>
              <Field label="Days to export"><input type="number" min={1} max={365} className={inputClass} value={form.days} onChange={e => set('days', Number(e.target.value))} /></Field>
              <Field label="Research's data folder"><div className="truncate py-1.5 font-mono text-xs text-fg-2" title={form.data}>{form.data}</div></Field>
            </div>
          )}
          <ErrorBox error={save.error} />
        </Card>
        <Card
          title="Sync"
          actions={(
            <>
              {latest && <StatusTag status={latest.status} />}
              <Button variant="primary" small disabled={running || sync.isPending} onClick={() => sync.mutate()}>{running ? 'Syncing…' : 'Sync now'}</Button>
            </>
          )}
        >
          <ErrorBox error={sync.error} />
          {latest
            ? (
                <>
                  <div className="mb-2 text-xs text-fg-3">{latest.title} · started {when(latest.createdAt)}</div>
                  <JobLog id={latest.id} running={running} height="h-64" />
                </>
              )
            : <p className="text-sm text-fg-2">Not synced yet. A first sync copies every photo (about 110 MB a month); later ones copy only what's new. The export itself takes the unit a few minutes.</p>}
        </Card>
      </div>
      <Card title="Datasets here" className="mt-5">
        <ErrorBox error={exportsQuery.error ?? del.error} />
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-fg-3">
            <tr>
              <th className="py-1 pr-3 font-normal">Export</th>
              <th className="py-1 pr-3 font-normal">Exported</th>
              <th className="py-1 pr-3 font-normal">Stills</th>
              <th className="py-1 pr-3 font-normal">Photos here</th>
              <th className="py-1 pr-3 font-normal">Size</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {exportsQuery.data?.map(e => (
              <tr key={e.name} className="border-t border-line">
                <td className="py-1.5 pr-3 font-mono text-xs">{e.name}</td>
                <td className="py-1.5 pr-3 text-fg-2">{when(e.exportedAt)}</td>
                <td className="tabular py-1.5 pr-3">{e.captures}</td>
                <td className="tabular py-1.5 pr-3">{e.photos}</td>
                <td className="tabular py-1.5 pr-3 text-fg-2">{mb(e.bytes)}</td>
                <td className="py-1.5 text-right">
                  <Button small variant="danger" onClick={() => window.confirm(`Delete ${e.name}? Photos stay.`) && del.mutate(e.name)}>Delete</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!exportsQuery.data?.length && <p className="text-sm text-fg-2">None yet. Sync, or unpack an export tar into the data folder's <code>exports/</code>.</p>}
        <p className="mt-3 text-xs text-fg-3">Photos and exports stay in Research's data folder and never go into Git. <a className="text-link" href={href('jobs')}>All runs →</a></p>
      </Card>
    </>
  )
}
