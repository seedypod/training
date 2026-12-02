import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { api, img, paths, type CaptureRow, type Overview } from '../api'
import { Button, Card, Check, Empty, ErrorBox, Loading, PageHeader, PhotosMissing, Segmented, Select, Tag } from '../components/ui'
import { num, when } from '../lib/format'
import { href, useRoute } from '../lib/router'
import { TimelapseButton } from '../components/Timelapse'
import { NoExport } from './Overview'
import { StillViewer } from './StillViewer'

const DARK = 0.12

export function CapturesPage({ exp, params }: { exp: string | null, params: URLSearchParams }) {
  const cid = params.get('cid')
  if (!exp) return <NoExport />
  return cid ? <StillViewer exp={exp} cid={cid} focus={Number(params.get('slot')) || null} /> : <Grid exp={exp} />
}

const PAGE = 60
const dayTitle = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })

function Grid({ exp }: { exp: string }) {
  const q = useQuery({ queryKey: ['captures', exp], queryFn: () => api.get<CaptureRow[]>(paths.captures(exp)) })
  const overview = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<Overview>(paths.exp(exp)) })
  const { params } = useRoute()
  const [camera, setCamera] = useState<'all' | 'upper' | 'lower'>(() => {
    const c = params.get('camera')
    return c === 'upper' || c === 'lower' ? c : 'all'
  })
  const [lit, setLit] = useState(true)
  const [labelled, setLabelled] = useState(false)
  const [dayPick, setDayPick] = useState(() => params.get('day') ?? 'all')
  const all = q.data ?? []
  const days = useMemo(() => [...new Set(all.map(c => c.day))].reverse(), [all])
  const rows = useMemo(() => all.filter(c =>
    (camera === 'all' || c.camera === camera)
    && (!lit || (c.brightness ?? 0) >= DARK)
    && (!labelled || c.labels > 0)
    && (dayPick === 'all' || c.day === dayPick),
  ).reverse(), [all, camera, lit, labelled, dayPick])
  const perDay = useMemo(() => rows.reduce<Record<string, number>>((m, c) => ({ ...m, [c.day]: (m[c.day] ?? 0) + 1 }), {}), [rows])
  const [limit, setLimit] = useState(PAGE)
  useEffect(() => setLimit(PAGE), [camera, lit, labelled, dayPick])
  const tz = overview.data?.unit?.timezone
  // The export's last day ends when it was exported, so its count is "so far".
  const openDay = overview.data ? new Date(overview.data.window.to).toLocaleDateString('en-CA', { timeZone: tz }) : null
  const shown = rows.slice(0, limit)
  const groups = shown.reduce<{ day: string, items: CaptureRow[] }[]>((g, c) => {
    if (g[g.length - 1]?.day === c.day) g[g.length - 1].items.push(c)
    else g.push({ day: c.day, items: [c] })
    return g
  }, [])
  const count = (cam: 'upper' | 'lower') => all.filter(c => c.camera === cam).length
  const time = (ts: string) => new Date(ts).toLocaleTimeString(undefined, { timeZone: tz, hour: '2-digit', minute: '2-digit' })
  return (
    <>
      <PageHeader
        title="Stills"
        sub="Every photo in the export, newest first. Open one to see each pod's box, its label, the unit's readings and any local model's."
        actions={overview.data && (
          <TimelapseButton
            key={`${camera}-${dayPick}`}
            exp={exp}
            scope={camera === 'all' ? 'both' : camera}
            pods={overview.data.pods}
            first={overview.data.perDay[0]?.day}
            last={overview.data.perDay.at(-1)?.day}
            from={dayPick === 'all' ? undefined : dayPick}
            to={dayPick === 'all' ? undefined : dayPick}
          />
        )}
      />
      <Card className="mb-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Segmented
            label="Camera"
            value={camera}
            onChange={setCamera}
            options={[{ value: 'all', label: 'Both', count: all.length }, { value: 'upper', label: 'Upper', count: count('upper') }, { value: 'lower', label: 'Lower', count: count('lower') }]}
          />
          <div className="w-40">
            <Select value={dayPick} onChange={setDayPick} options={[{ value: 'all', label: 'Every day' }, ...days.map(d => ({ value: d, label: dayTitle(d) }))]} />
          </div>
          <Check checked={lit} onChange={setLit}>Light on only</Check>
          <Check checked={labelled} onChange={setLabelled}>Labelled only</Check>
        </div>
        <p className="mt-2 text-xs text-fg-3">Lights-off stills are skipped by every model and by training, so they're hidden unless you untick Light on only.</p>
      </Card>
      {q.isLoading && <Loading what="Listing stills (the first time measures each photo's brightness)" tiles={8} />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      <PhotosMissing missing={all.filter(c => !c.photo).length} />
      {q.isSuccess && !rows.length && <Empty>No stills match these filters.</Empty>}
      {groups.map(g => (
        <section key={g.day} className="mb-5">
          <h2 className="mb-2 text-[13px] font-semibold">
            {dayTitle(g.day)}
            <span className="font-normal text-fg-3"> · {perDay[g.day]} {perDay[g.day] === 1 ? 'still' : 'stills'}{g.day === openDay ? ' so far' : ''}</span>
          </h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(208px,1fr))] gap-3">
            {g.items.map(c => (
              <a key={c.id} href={href('captures', { cid: c.id })} className="rounded-ctl border border-line bg-surface p-1.5 hover:border-fg-3">
                {c.photo
                  ? <img loading="lazy" src={img.still(exp, c.id, 320)} alt={`${c.camera} camera, ${when(c.ts, tz)}`} className="aspect-[4/3] w-full rounded-[6px] bg-app object-cover" />
                  : (
                      <div className="flex aspect-[4/3] flex-col items-center justify-center gap-1.5 rounded-[6px] border border-dashed border-line-2 text-xs text-fg-3">
                        photo not here
                        <Tag tone="warn">sync</Tag>
                      </div>
                    )}
                <div className="mt-1.5 flex items-center justify-between gap-2 px-0.5 text-xs">
                  <span className="text-fg-2">{c.camera === 'upper' ? 'Upper' : 'Lower'} · <span className="tabular">{time(c.ts)}</span></span>
                  <span className="flex gap-1">
                    {c.labels > 0 && <Tag tone="ok">{c.labels} labelled</Tag>}
                    {(c.brightness ?? 1) < DARK && <Tag>dark</Tag>}
                  </span>
                </div>
              </a>
            ))}
          </div>
        </section>
      ))}
      {rows.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
          {rows.length > limit && <Button onClick={() => setLimit(l => l + PAGE * 2)}>Show more</Button>}
          <span className="tabular text-xs text-fg-3">{num(Math.min(limit, rows.length))} of {num(rows.length)}</span>
        </div>
      )}
    </>
  )
}
