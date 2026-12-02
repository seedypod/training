import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { CircleCheck, CircleX, Plug, RefreshCw, Save, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type ExportSummary, type PodHealth, type Run, type Settings } from '../api'
import { JobLog } from '../components/JobLog'
import { Button, Card, cx, ErrorBox, Field, inputClass, PageHeader, StatusTag, Tag } from '../components/ui'
import { duration, mb, num, when } from '../lib/format'
import { useExports } from '../lib/exportState'
import { href } from '../lib/router'

type Step = 'waiting' | 'running' | 'done' | 'skipped'

// Where a sync is, from the lines research/sync.py prints.
function steps(log: string, running: boolean, ok: boolean): [Step, Step] {
  const photos: Step = /^no SSH login set/m.test(log) ? 'skipped' : /^photos: /m.test(log) ? 'done' : /^copying photos/m.test(log) ? (running ? 'running' : 'waiting') : 'waiting'
  const data: Step = /^export: /m.test(log) || (ok && !running) ? 'done' : /^exporting /m.test(log) ? (running ? 'running' : 'waiting') : 'waiting'
  return [photos, data]
}

export function SyncPage({ exportsQuery }: { exportsQuery: UseQueryResult<ExportSummary[]> }) {
  const qc = useQueryClient()
  const { current } = useExports()
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<Settings>('/api/settings') })
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api.get<Run[]>('/api/jobs'), refetchInterval: q => (q.state.data?.some(j => j.status === 'running') ? 2000 : false) })
  const [form, setForm] = useState<Settings | null>(null)
  const [log, setLog] = useState('')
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
  // One GET of the unit's healthcheck at the address typed, saved or not. Never the export: that takes the Pi a minute.
  const test = useMutation({ mutationFn: (pod: string) => api.get<PodHealth>(`/api/pod/health?pod=${encodeURIComponent(pod)}`) })
  const sync = useMutation({
    mutationFn: () => api.post<Run>('/api/sync', { days: form?.days }),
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
  const dirty = !!form && !!settings.data && (Object.keys(form) as (keyof Settings)[]).some(k => form[k] !== settings.data![k])
  const [photos, data] = latest ? steps(log, running, latest.status === 'done') : ['waiting', 'waiting'] as [Step, Step]

  return (
    <>
      <PageHeader
        title="Sync & settings"
        sub="Sync copies new photos off the unit with rsync over SSH, then downloads a dataset export without photos. Both only read; the unit is a Pi Zero, so one sync at a time."
      />
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Card
          title="Unit"
          sub={dirty ? 'unsaved changes' : undefined}
          actions={(
            <>
              <Button small icon={<Plug />} onClick={() => form && test.mutate(form.pod)} disabled={!form?.pod || test.isPending}>{test.isPending ? 'Testing…' : 'Test connection'}</Button>
              <Button small variant="pri" icon={<Save />} onClick={() => form && save.mutate(form)} disabled={!form || !dirty || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
            </>
          )}
        >
          {form && (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
              <Field label="API address" help="host[:port] of the unit's web app"><input className={cx(inputClass, 'font-mono text-xs')} value={form.pod} onChange={e => set('pod', e.target.value)} /></Field>
              <Field label="SSH login" help="For rsync; key-only. Empty skips photos."><input className={cx(inputClass, 'font-mono text-xs')} value={form.ssh} onChange={e => set('ssh', e.target.value)} /></Field>
              <Field label="Photos on the unit"><input className={cx(inputClass, 'font-mono text-xs')} value={form.remoteCaptures} onChange={e => set('remoteCaptures', e.target.value)} /></Field>
              <Field label="Photos here"><input className={cx(inputClass, 'font-mono text-xs')} value={form.images} onChange={e => set('images', e.target.value)} /></Field>
              <Field label="Days to export" help="1–365"><input type="number" min={1} max={365} className={cx(inputClass, 'tabular')} value={form.days} onChange={e => set('days', Number(e.target.value))} /></Field>
              <Field label="Research's data folder" help="Set with RESEARCH_DATA when starting Research">
                <div className="truncate py-1.5 font-mono text-xs text-fg-2" title={form.data}>{form.data}</div>
              </Field>
            </div>
          )}
          {test.data && (
            <div className={cx('mt-3 flex items-start gap-2 rounded-ctl border px-3 py-2 text-xs', test.data.ok ? 'border-ok/40 bg-okbg text-ok' : 'border-danger/40 bg-badbg text-danger')}>
              {test.data.ok ? <CircleCheck className="mt-px size-3.5 shrink-0" /> : <CircleX className="mt-px size-3.5 shrink-0" />}
              <span className="min-w-0">
                {test.data.ok ? `The unit answered in ${num(test.data.ms)} ms.` : 'No answer from the unit.'}
                <span className="block font-mono break-all text-fg-2">GET {test.data.url}{test.data.error ? ` → ${test.data.error}` : ''}</span>
              </span>
            </div>
          )}
          <ErrorBox error={save.error ?? test.error} />
        </Card>
        <Card
          title="Sync"
          actions={(
            <>
              {latest && <StatusTag status={latest.status} />}
              <Button variant="pri" small icon={<RefreshCw className={running ? 'animate-spin' : undefined} />} disabled={running || sync.isPending} onClick={() => sync.mutate()}>{running ? 'Syncing…' : 'Sync now'}</Button>
            </>
          )}
        >
          <ErrorBox error={sync.error} />
          <div className="mb-3 text-xs text-fg-2">
            {latest
              ? <>Last run <a className="text-link" href={href('jobs', { id: latest.id })}>{when(latest.createdAt)}</a> · {running ? `${duration(latest.createdAt, null)} so far` : `took ${duration(latest.createdAt, latest.finishedAt)}`} · {latest.title}</>
              : 'Not synced yet. A first sync copies every photo (about 110 MB a month); later ones copy only what\'s new.'}
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <StepTile n={1} title="Photos" how="rsync over SSH" detail={form?.ssh ? `${form.ssh}:${form.remoteCaptures}` : 'no SSH login: skipped'} state={latest ? photos : null} />
            <StepTile n={2} title="Data" how="export over the API in 2 MB steps" detail={form ? `GET ${form.pod}/api/datasets/export · ${form.days} days, no photos` : ''} state={latest ? data : null} />
          </div>
          <p className="mt-2 text-xs text-fg-3">Both steps only read from the unit, one at a time.</p>
          {latest && (
            <div className="mt-3">
              <JobLog id={latest.id} running={running} height="h-56" onText={setLog} />
            </div>
          )}
        </Card>
      </div>
      <Card title="Datasets here" sub={exportsQuery.data ? `${exportsQuery.data.length}` : undefined} flush>
        <ErrorBox error={exportsQuery.error ?? del.error} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-[13px]">
            <thead className="text-left text-xs text-fg-3">
              <tr>
                <th className="px-4 py-2 font-normal">Export</th>
                <th className="py-2 pr-3 font-normal">Exported</th>
                <th className="py-2 pr-3 text-right font-normal">Stills</th>
                <th className="py-2 pr-3 font-normal">Photos here</th>
                <th className="py-2 pr-3 text-right font-normal">Size</th>
                <th className="py-2 pr-4" />
              </tr>
            </thead>
            <tbody>
              {exportsQuery.data?.map(e => (
                <tr key={e.name} className="border-t border-line">
                  <td className="px-4 py-2">
                    <span className="font-mono text-xs">{e.name}</span>
                    {e.name === current && <span className="ml-2"><Tag solid>current</Tag></span>}
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap text-fg-2">{when(e.exportedAt)}</td>
                  <td className="tabular py-2 pr-3 text-right">{num(e.captures)}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    <span className="tabular">{num(e.photos)}</span>
                    {e.photos < e.captures && <span className="ml-2"><Tag tone="warn">{num(e.captures - e.photos)} missing</Tag></span>}
                  </td>
                  <td className="tabular py-2 pr-3 text-right text-fg-2">{mb(e.bytes)}</td>
                  <td className="py-2 pr-4 text-right">
                    <Button small variant="danger" icon={<Trash2 />} onClick={() => window.confirm(`Delete ${e.name}? Its photos stay.`) && del.mutate(e.name)}>Delete</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!exportsQuery.data?.length && <p className="px-4 py-3 text-[13px] text-fg-2">None yet. Sync, or unpack an export tar into the data folder's <code className="font-mono text-xs">exports/</code>.</p>}
        <p className="border-t border-line px-4 py-2.5 text-xs text-fg-3">Deleting an export keeps its photos: they're shared by every export and stay in <span className="font-mono break-all">{form?.images ?? 'the photos folder'}</span>. Nothing here goes into Git.</p>
      </Card>
    </>
  )
}

function StepTile({ n, title, how, detail, state }: { n: number, title: string, how: string, detail: string, state: Step | null }) {
  return (
    <div className={cx('min-w-0 rounded-ctl border px-3 py-2.5', state === 'running' ? 'border-ok/50 bg-okbg' : 'border-line bg-app')}>
      <div className="flex items-center gap-2">
        <span className={cx('grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold', state === 'done' ? 'bg-brand text-brandink' : 'bg-active text-fg')}>{n}</span>
        <span className="text-[13px] font-semibold">{title}</span>
        <span className="flex-1" />
        {state === 'running' && <Tag tone="ok">running</Tag>}
        {state === 'done' && <Tag solid>done</Tag>}
        {state === 'skipped' && <Tag>skipped</Tag>}
      </div>
      <div className="mt-1 text-xs text-fg-2">{how}</div>
      <div className="mt-0.5 truncate font-mono text-[11px] text-fg-3" title={detail}>{detail}</div>
    </div>
  )
}
