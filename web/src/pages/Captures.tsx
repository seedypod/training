import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState, type MouseEvent } from 'react'
import { api, img, paths, type CaptureDetail, type CaptureRow, type Model, type Overview, type Predictions, type Reading } from '../api'
import { Button, Card, Check, Empty, ErrorBox, Loading, PageHeader, PhotosMissing, Segmented, Select, StateChip, stateColor, Tag } from '../components/ui'
import { num, pct, when } from '../lib/format'
import { go, href, useRoute } from '../lib/router'
import { NoExport } from './Overview'

const DARK = 0.12

export function CapturesPage({ exp, params }: { exp: string | null, params: URLSearchParams }) {
  const cid = params.get('cid')
  if (!exp) return <NoExport />
  return cid ? <Viewer exp={exp} cid={cid} focus={Number(params.get('slot')) || null} /> : <Grid exp={exp} />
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
  const [dayPick, setDayPick] = useState('all')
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
      <PageHeader title="Stills" sub="Every photo in the export, newest first. Open one to see each pod's box, its label, the unit's readings and any local model's." />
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

type Overlay = 'label' | 'device' | 'model' | 'cover'

function Viewer({ exp, cid, focus }: { exp: string, cid: string, focus: number | null }) {
  const detail = useQuery({ queryKey: ['capture', exp, cid], queryFn: () => api.get<CaptureDetail>(paths.capture(exp, cid)) })
  const overview = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<Overview>(paths.exp(exp)) })
  const models = useQuery({ queryKey: ['models'], queryFn: () => api.get<Model[]>('/api/models') })
  const [chosen, setChosen] = useState<string[]>([])
  useEffect(() => {
    if (!chosen.length && models.data?.length) setChosen([models.data[0].id])
  }, [models.data, chosen.length])
  const preds = useQuery({
    queryKey: ['predict', exp, cid, chosen],
    queryFn: () => api.get<Predictions>(paths.predict(exp, cid, chosen)),
    enabled: chosen.length > 0 && !!detail.data?.photo,
  })
  const [overlay, setOverlay] = useState<Overlay>('label')
  const [hover, setHover] = useState<number | null>(focus)
  // Where the pointer is while it's over a pod (box or row); the tooltip follows it. Null until the pointer moves.
  const [pointer, setPointer] = useState<{ x: number, y: number } | null>(null)
  const enter = (slot: number) => (e: MouseEvent) => {
    setHover(slot)
    setPointer({ x: e.clientX, y: e.clientY })
  }
  const move = (e: MouseEvent) => setPointer({ x: e.clientX, y: e.clientY })
  const leave = () => {
    setHover(null)
    setPointer(null)
  }
  const d = detail.data
  const tz = overview.data?.unit?.timezone
  const firstModel = chosen[0]
  const modelReading = (slot: number): Reading | null => {
    const p = firstModel ? preds.data?.[firstModel] : undefined
    return p && 'slots' in p ? p.slots[String(slot)] ?? null : null
  }

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
      if (e.key === 'ArrowLeft' && d?.prev) go('captures', { cid: d.prev }, true)
      if (e.key === 'ArrowRight' && d?.next) go('captures', { cid: d.next }, true)
      if (e.key === 'Escape') go('captures')
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [d?.prev, d?.next])

  if (detail.isLoading) return <Loading />
  if (detail.error) return <ErrorBox error={detail.error} />
  if (!d) return null
  const device = overview.data?.deviceAnalyzers ?? []

  const boxText = (s: CaptureDetail['slots'][number]): { text: string, state: string | null } => {
    if (overlay === 'label') return { text: s.label?.label ?? '', state: s.label?.label === 'seeded' ? 'empty' : s.label?.label ?? null }
    if (overlay === 'device') {
      const r = s.device['pod-state'] ?? Object.values(s.device)[0]
      return { text: r?.state ?? '', state: r?.state ?? null }
    }
    if (overlay === 'model') {
      const r = modelReading(s.slot)
      return { text: r?.state ?? '', state: r?.state ?? null }
    }
    const c = Math.max(...Object.values(s.cover), -1)
    return { text: c >= 0 ? pct(c, 0) : '', state: null }
  }

  return (
    <>
      <PageHeader
        title={`${d.capture.camera === 'upper' ? 'Upper' : 'Lower'} camera · ${when(d.capture.ts, tz)}`}
        sub={<span className="font-mono text-xs">{d.capture.id} · brightness {d.brightness ?? '–'}{(d.brightness ?? 1) < DARK ? ' (light off: training and the model skip it)' : ''}</span>}
        actions={(
          <>
            <Button small onClick={() => go('captures')}>All stills</Button>
            <Button small disabled={!d.prev} onClick={() => d.prev && go('captures', { cid: d.prev }, true)}>← Earlier</Button>
            <Button small disabled={!d.next} onClick={() => d.next && go('captures', { cid: d.next }, true)}>Later →</Button>
          </>
        )}
      />
      <div className="grid gap-5 2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card
          title="Pod boxes"
          actions={(
            <Segmented
              value={overlay}
              onChange={setOverlay}
              options={[{ value: 'label', label: 'Labels' }, { value: 'device', label: 'Unit' }, { value: 'model', label: 'Local model' }, { value: 'cover', label: 'Leaf cover' }]}
            />
          )}
        >
          {d.photo
            ? (
                <div className="relative">
                  <img src={img.still(exp, cid, 0)} alt="" className="w-full rounded-[6px]" />
                  <svg viewBox={`0 0 ${d.width} ${d.height}`} className="absolute inset-0 size-full">
                    {d.slots.map((s) => {
                      const { text, state } = boxText(s)
                      const x = s.box.x * d.width
                      const y = s.box.y * d.height
                      const w = s.box.w * d.width
                      const h = s.box.h * d.height
                      const on = hover === s.slot
                      return (
                        <g key={s.slot} onMouseEnter={enter(s.slot)} onMouseMove={move} onMouseLeave={leave}>
                          <rect x={x} y={y} width={w} height={h} fill={on ? 'rgba(255,255,255,0.08)' : 'transparent'} stroke={state ? stateColor(state) : 'rgba(255,255,255,0.7)'} strokeWidth={on ? 4 : 2.5} rx={4} />
                          <rect x={x} y={y - 26} width={Math.max(34, (text.length + 4) * 10)} height={24} rx={4} fill="rgba(17,16,12,0.82)" />
                          <text x={x + 6} y={y - 9} fontSize={16} fill="#efe8da" fontFamily="IBM Plex Mono, monospace">{s.slot}{text ? ` ${text}` : ''}</text>
                        </g>
                      )
                    })}
                  </svg>
                </div>
              )
            : <p className="text-sm text-fg-2">No photo for this still here. Sync copies it off the unit.</p>}
          {overlay === 'model' && preds.data && firstModel && 'dark' in (preds.data[firstModel] ?? {}) && <p className="mt-2 text-sm text-fg-2">The model skips this still: darker than its minimum brightness.</p>}
          <ErrorBox error={preds.error} />
        </Card>
        <Card
          title="Each pod"
          actions={models.data?.length
            ? (
                <Select
                  value={firstModel ?? ''}
                  onChange={v => setChosen([v])}
                  options={models.data.map(m => ({ value: m.id, label: `${m.revision} v${m.version}` }))}
                />
              )
            : <a className="text-xs text-link" href={href('models')}>Add a model →</a>}
        >
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-fg-3">
                <tr>
                  <th className="py-1 pr-2 font-normal">Pod</th>
                  <th className="py-1 pr-2 font-normal">Label</th>
                  <th className="py-1 pr-2 font-normal" title="Leaf cover: green-threshold / exg-otsu">Cover</th>
                  {device.map(a => <th key={a} className="py-1 pr-2 font-normal">Unit {a}</th>)}
                  {firstModel && <th className="py-1 pr-2 font-normal">Local</th>}
                </tr>
              </thead>
              <tbody>
                {d.slots.map(s => (
                  <tr
                    key={s.slot}
                    className={`border-t border-line ${hover === s.slot ? 'bg-active' : ''}`}
                    onMouseEnter={enter(s.slot)}
                    onMouseMove={move}
                    onMouseLeave={leave}
                  >
                    <td className="py-1.5 pr-2">
                      <a className="text-link" href={href('pod', { slot: s.slot })}>{s.slot}</a>
                      {s.pod?.plant && <div className="text-xs text-fg-3">{s.pod.plant}</div>}
                    </td>
                    <td className="py-1.5 pr-2">{s.label ? <StateChip state={s.label.label} title={s.label.source ?? undefined} /> : <span className="text-fg-3">–</span>}</td>
                    <td className="tabular py-1.5 pr-2 text-xs text-fg-2">
                      {pct(s.cover['green-threshold'], 1)}
                      {' / '}
                      {pct(s.cover['exg-otsu'], 1)}
                    </td>
                    {device.map(a => <td key={a} className="py-1.5 pr-2"><StateChip state={s.device[a]?.state} conf={s.device[a]?.confidence} /></td>)}
                    {firstModel && (
                      <td className="py-1.5 pr-2">
                        {preds.isLoading ? <span className="text-fg-3">…</span> : <StateChip state={modelReading(s.slot)?.state} conf={modelReading(s.slot)?.confidence} />}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
      {hover !== null && pointer && (
        <PodTip
          at={pointer}
          slot={d.slots.find(s => s.slot === hover)!}
          local={modelReading(hover)}
          localName={models.data?.find(m => m.id === firstModel)?.revision ?? 'local'}
          exp={exp}
          cid={cid}
        />
      )}
    </>
  )
}

const TIP_W = 340

function PodTip({ at, slot: s, local, localName, exp, cid }: {
  at: { x: number, y: number }
  slot: CaptureDetail['slots'][number]
  local: Reading | null
  localName: string
  exp: string
  cid: string
}) {
  const sources: [string, Reading][] = [
    ...Object.entries(s.device).map(([a, r]) => [`unit ${a}`, r] as [string, Reading]),
    ...(local ? [[localName, local] as [string, Reading]] : []),
  ]
  const classes = [...new Set(sources.flatMap(([, r]) => Object.keys(r.probabilities ?? {})))]
  // Beside the pointer, flipped to stay on screen.
  const left = at.x + 16 + TIP_W > window.innerWidth ? at.x - 16 - TIP_W : at.x + 16
  const below = at.y + 16
  const style = below + 300 > window.innerHeight ? { left, bottom: window.innerHeight - at.y + 16 } : { left, top: below }
  return (
    <div role="tooltip" className="pointer-events-none fixed z-50 rounded-ctl border border-line-2 bg-surface p-3 text-xs shadow-xl" style={{ ...style, width: TIP_W }}>
      <div className="flex gap-3">
        <img src={img.crop(exp, cid, s.slot, 160)} alt="" className="size-20 shrink-0 rounded-[6px] bg-app object-contain" />
        <div className="min-w-0 space-y-1">
          <div className="text-sm font-medium">Pod {s.slot}{s.pod?.plant ? ` · ${s.pod.plant}` : ''}</div>
          {s.pod?.plantedAt && <div className="text-fg-3">sown {s.pod.plantedAt}</div>}
          <div className="flex items-center gap-1.5 text-fg-2">label {s.label ? <StateChip state={s.label.label} /> : <span className="text-fg-3">none</span>}</div>
          <div className="tabular text-fg-2">cover {pct(s.cover['exg-otsu'], 1)} otsu · {pct(s.cover['green-threshold'], 1)} threshold</div>
        </div>
      </div>
      {sources.length > 0
        ? (
            <table className="mt-3 w-full">
              <thead>
                <tr className="text-fg-3">
                  <th className="pb-1 text-left font-normal" />
                  {sources.map(([name]) => <th key={name} className="truncate pb-1 pl-2 text-left font-normal" title={name}>{name}</th>)}
                </tr>
              </thead>
              <tbody>
                {classes.map(c => (
                  <tr key={c}>
                    <td className="w-16 py-0.5 pr-1 text-fg-2">{c}</td>
                    {sources.map(([name, r]) => {
                      const p = r.probabilities?.[c] ?? 0
                      const top = r.state === c
                      return (
                        <td key={name} className="py-0.5 pl-2">
                          <div className="flex items-center gap-1.5">
                            <span className="h-2 flex-1 rounded-r bg-app">
                              <span className="block h-2 rounded-r" style={{ width: `${p * 100}%`, background: stateColor(c) }} />
                            </span>
                            <span className={`tabular w-8 text-right ${top ? 'font-semibold text-fg' : 'text-fg-2'}`}>{Math.round(p * 100)}%</span>
                          </div>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )
        : <div className="mt-3 text-fg-3">No model readings for this pod.</div>}
    </div>
  )
}
