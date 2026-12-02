import { useQuery } from '@tanstack/react-query'
import { CircleCheck, CircleX, Loader2, X } from 'lucide-react'
import { useState } from 'react'
import { api, type Job } from '../api'
import { duration } from '../lib/format'
import { href } from '../lib/router'
import { cx } from './ui'

// What's running, or what just finished, so long work stays in view from any page (doc §3). Polls the runs list every
// 2 s while something runs, every 10 s otherwise. A finished or failed run stays until dismissed.

const KEY = 'research.dismissedJobs'
const FRESH = 6 * 3600_000

function dismissedIds(): string[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]
  }
  catch {
    return []
  }
}

const KIND = { train: 'Training', sync: 'Syncing', evaluate: 'Evaluating', timelapse: 'Timelapse' } as const

function describe(j: Job) {
  const last = j.epochs?.at(-1)
  const frames = j.kind === 'timelapse' ? j.frames : null
  const progress = last ? last.epoch / last.of : frames ? frames.done / frames.of : null
  const perEpoch = last ? last.seconds / last.epoch : 0
  const left = last ? Math.round(perEpoch * (last.of - last.epoch)) : null
  const target = j.kind === 'train'
    ? 'Pod state'
    : j.kind === 'sync'
      ? String(j.params.pod ?? 'the unit')
      : j.kind === 'timelapse'
        ? (j.params.slot ? `pod ${String(j.params.slot)}` : j.params.camera === 'both' ? 'both cameras' : `${String(j.params.camera)} camera`)
        : `${(j.params.models as string[] | undefined)?.length ?? 0} models`
  const detail = j.kind === 'train'
    ? `${String(j.params.revision ?? 'local')}${last ? ` · epoch ${last.epoch} of ${last.of}` : ' · preparing'}`
    : j.kind === 'sync'
      ? `${String(j.params.days ?? '')} days`
      : j.kind === 'timelapse' && j.status === 'running'
        ? (frames ? `frame ${frames.done} of ${frames.of}` : 'picking stills')
        : String(j.params.export ?? '')
  return { progress, left, last, target, detail }
}

function useJobs() {
  return useQuery({
    queryKey: ['jobs'],
    queryFn: () => api.get<Job[]>('/api/jobs'),
    refetchInterval: q => (q.state.data?.some(j => j.status === 'running') ? 2000 : 10_000),
  })
}

function useShown() {
  const jobs = useJobs()
  const [dismissed, setDismissed] = useState(dismissedIds)
  const running = (jobs.data ?? []).filter(j => j.status === 'running')
  const recent = (jobs.data ?? []).find(j => j.status !== 'running' && !dismissed.includes(j.id)
    && Date.now() - Date.parse(j.finishedAt ?? j.createdAt) < FRESH)
  const dismiss = (id: string) => {
    const next = [...dismissed, id].slice(-50)
    setDismissed(next)
    try {
      localStorage.setItem(KEY, JSON.stringify(next))
    }
    catch { /* private window */ }
  }
  return { job: running[0] ?? recent ?? null, more: Math.max(0, running.length - 1), dismiss }
}

export function RunningJob() {
  const { job, more, dismiss } = useShown()
  if (!job) return null
  const d = describe(job)
  const running = job.status === 'running'
  const failed = job.status === 'failed' || job.status === 'interrupted'
  return (
    <div className={cx('rounded-[8px] border px-3 py-2.5 text-xs', failed ? 'border-danger/40 bg-badbg' : 'border-line-2 bg-app')}>
      <div className="flex items-center gap-1.5">
        {running && <Loader2 className="size-3.5 animate-spin text-ok" />}
        {job.status === 'done' && <CircleCheck className="size-3.5 text-ok" />}
        {failed && <CircleX className="size-3.5 text-danger" />}
        <span className="font-semibold text-fg">{KIND[job.kind] ?? job.kind}</span>
        <span className="truncate text-fg-2">· {d.target}</span>
        <span className="flex-1" />
        {!running && (
          <button type="button" aria-label="Dismiss" className="text-fg-3 hover:text-fg" onClick={() => dismiss(job.id)}>
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <div className="mt-1 truncate font-mono text-[11px] text-fg-2">{d.detail}</div>
      {running && (
        <>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-active">
            {d.progress !== null
              ? <div className="h-1.5 rounded-full bg-brand" style={{ width: `${d.progress * 100}%` }} />
              : <div className="h-1.5 w-1/3 animate-pulse rounded-full bg-brand" />}
          </div>
          <div className="mt-1.5 flex justify-between text-fg-3">
            <span>{d.last ? `loss ${d.last.loss.toFixed(2)}` : duration(job.createdAt, null)}</span>
            {d.left !== null && <span>~{duration(new Date(0).toISOString(), new Date(d.left * 1000).toISOString())} left</span>}
          </div>
        </>
      )}
      {job.status === 'done' && <div className="mt-1 text-fg-2">Finished in {duration(job.createdAt, job.finishedAt)}{d.last ? ` · loss ${d.last.loss.toFixed(2)}` : ''}</div>}
      {failed && <div className="mt-1 text-danger">{job.status === 'interrupted' ? 'Interrupted when Research stopped' : `Failed with exit ${job.exitCode ?? '?'}`}</div>}
      <div className="mt-1.5 flex items-center justify-between">
        <a className="text-link" href={href('jobs', { id: job.id })}>{failed ? 'Open log →' : running ? 'Open run →' : 'Open report →'}</a>
        {more > 0 && <span className="text-fg-3">+{more} more running</span>}
      </div>
    </div>
  )
}

/** The phone top bar's version: a progress ring and "9/14". */
export function RunningJobCompact() {
  const { job } = useShown()
  if (!job || job.status !== 'running') return null
  const d = describe(job)
  const r = 9
  const c = 2 * Math.PI * r
  return (
    <a href={href('jobs', { id: job.id })} className="inline-flex items-center gap-1.5 text-xs text-fg-2" title={`${KIND[job.kind] ?? job.kind} · ${d.detail}`}>
      <svg width={22} height={22} viewBox="0 0 22 22" aria-hidden className={d.progress === null ? 'animate-spin' : undefined}>
        <circle cx={11} cy={11} r={r} fill="none" stroke="var(--active)" strokeWidth={3} />
        <circle cx={11} cy={11} r={r} fill="none" stroke="var(--brand)" strokeWidth={3} strokeLinecap="round"
          strokeDasharray={`${c * (d.progress ?? 0.3)} ${c}`} transform="rotate(-90 11 11)" />
      </svg>
      {d.last ? `${d.last.epoch}/${d.last.of}` : ''}
    </a>
  )
}
