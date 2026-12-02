import { useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { useMemo, useState } from 'react'
import { api, img, paths, type LabelRow, type Model, type Overview, type Pod, type SeriesPoint, type Timeline } from '../api'
import { LineChart, LineSwatch, type Series } from '../components/charts'
import { Crosshair, daysSince, FilmstripTile } from '../components/pod'
import { readerLook } from '../components/Readers'
import { MAX_GAP, StateLegend, Swimlanes, type Lane } from '../components/Swimlanes'
import { TimelapseButton } from '../components/Timelapse'
import { Button, Card, cx, ErrorBox, Loading, PageHeader, StateChip, Suggest, Tag } from '../components/ui'
import { day, pct, when } from '../lib/format'
import { go, href } from '../lib/router'
import { gapsOf, lanesFor, useTimeline } from '../lib/timeline'
import { NoExport } from './Overview'

const DARK = 0.12
// The block's label column (doc §5), shared by the lanes and both charts so one x scale lines them all up.
const LABEL_W = 196
const PAD_R = 8
// Daily points: a day with no lit stills breaks the line.
const DAY_BREAK = 36 * 3600_000
// The rules lane's thresholds on leaf cover (seedypod_training/weak_labels.py): above EMPTY_COVER is sprouted, and so on.
const COVER_FLOOR = 0.001
const COVER_RULES = [
  { y: 0.005, label: 'sprouted >0.5 %' },
  { y: 0.08, label: 'growing ≥8 %' },
  { y: 0.35, label: 'ready ≥35 %' },
]
// The local copy of the unit's weights is left off the chance chart while its daily medians stay this close to the unit's.
const SAME_PTS = 0.05

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

// A human label that can't be right given when the pod was sown: worth a second look before it trains anything.
export function contradiction(r: LabelRow): string | null {
  if (r.label === 'empty') return null
  if (!r.plantedAt || r.daysSinceSowing === null) return `labelled ${r.label}, but nothing was sown on record then`
  const n = r.daysSinceSowing
  if (n < 0) return `labelled ${r.label} ${-n} days before sowing`
  const soonest: Record<string, number> = { sprouted: 2, growing: 5, ready: 14 }
  if (soonest[r.label] !== undefined && n < soonest[r.label]) return `${r.label} on day ${n}: too soon after sowing`
  return null
}

function localDay(ts: string | number, tz?: string): string {
  return new Date(ts).toLocaleDateString('en-CA', { timeZone: tz })
}

// The first day a reader's calls were mostly something other than empty, and stayed so the next day it saw the pod:
// one noisy afternoon isn't leaving empty.
function leftEmpty(lane: Lane, tz?: string): number | null {
  const days = new Map<string, { first: number, n: number, plant: number }>()
  lane.cells.forEach((c, i) => {
    if (!c) return
    const k = localDay(lane.ts[i], tz)
    const d = days.get(k) ?? { first: lane.ts[i], n: 0, plant: 0 }
    d.n += 1
    if (c[0] !== 0) d.plant += 1
    days.set(k, d)
  })
  const seen = [...days.values()].sort((a, b) => a.first - b.first)
  const mostly = (d: { n: number, plant: number }) => d.plant * 2 > d.n
  const i = seen.findIndex((d, k) => mostly(d) && (k + 1 === seen.length || mostly(seen[k + 1])))
  return i >= 0 ? seen[i].first : null
}

export function PodPage({ exp, params }: { exp: string | null, params: URLSearchParams }) {
  const slot = Math.min(30, Math.max(1, Number(params.get('slot')) || 1))
  const cid = params.get('cid')
  const q = useQuery({ queryKey: ['slot', exp, slot], queryFn: () => api.get<SeriesPoint[]>(paths.slot(exp!, slot)), enabled: !!exp })
  const o = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<Overview>(paths.exp(exp!)), enabled: !!exp })
  const lq = useQuery({ queryKey: ['labels', exp], queryFn: () => api.get<LabelRow[]>(paths.labels(exp!)), enabled: !!exp })
  const tl = useTimeline(exp, [slot])
  const [cursor, setCursor] = useState<number | null>(null)
  const tz = o.data?.unit?.timezone
  const pod = o.data?.pods.find(p => p.slot === slot)
  const byId = useMemo(() => new Map((q.data ?? []).map(p => [p.id, p])), [q.data])
  const models = useQuery({ queryKey: ['models'], queryFn: () => api.get<Model[]>('/api/models') })

  const lanes = useMemo<Lane[]>(() => {
    if (!tl.data) return []
    // Reader colours in fixed roles (doc §1), the same as Timeline and Evaluate draw them.
    const meta = Object.fromEntries((models.data ?? []).map(m => [m.id, m]))
    const unitRevisions = tl.data.readers.find(r => r.key.startsWith('device:'))?.revisions ?? []
    const rings = tl.data.seeded?.[String(slot)] ?? {}
    return lanesFor(tl.data, slot).map((l) => {
      const ringed = rings[l.key] ? l.cells.map((_, i) => rings[l.key].includes(i)) : undefined
      const look = readerLook(l.key, meta, l.label, unitRevisions)
      return { ...l, color: look.color, dashed: look.dashed, ringed }
    })
  }, [tl.data, slot, models.data])
  const ts = lanes[0]?.ts ?? []
  const ids = lanes[0]?.ids ?? []
  const domain: [number, number] = ts.length ? [ts[0], ts[ts.length - 1]] : [0, 1]
  const gaps = useMemo(() => (tl.data ? gapsOf(tl.data, slot) : []), [tl.data, slot])

  const labels = useMemo(() => (lq.data ?? []).filter(r => r.slot === slot).sort((a, b) => a.ts.localeCompare(b.ts)), [lq.data, slot])
  const flagged = labels.map(r => [r, contradiction(r)] as const).filter((x): x is readonly [LabelRow, string] => x[1] !== null)

  const nearest = (t: number): number => {
    let best = -1
    for (let i = 0; i < ts.length; i++) if (best < 0 || Math.abs(ts[i] - t) < Math.abs(ts[best] - t)) best = i
    return best >= 0 && Math.abs(ts[best] - t) <= MAX_GAP ? best : -1
  }

  // Chance of a plant as one point a local day, at the middle of its lit stills: the median, with the day's min–max.
  const { dayX, chance, boot, bootSame } = useMemo(() => {
    const probLanes = lanes.filter(l => l.key.startsWith('device:') || l.key.startsWith('model:'))
    const dayOf = ts.map(t => localDay(t, tz))
    const span = new Map<string, [number, number]>()
    dayOf.forEach((d, k) => span.set(d, [span.get(d)?.[0] ?? ts[k], ts[k]]))
    const dayX = new Map([...span].map(([d, [a, b]]) => [d, (a + b) / 2]))
    const daily = probLanes.map((l) => {
      const by = new Map<string, number[]>()
      l.cells.forEach((c, k) => c?.[2] !== null && c?.[2] !== undefined && by.set(dayOf[k], [...(by.get(dayOf[k]) ?? []), c[2]]))
      const points = [...by].map(([d, v]) => ({ x: dayX.get(d)!, y: median(v), lo: Math.min(...v), hi: Math.max(...v) }))
      return { label: l.label, color: l.color!, dash: l.dashed, band: true, points }
    })
    const unit = daily[probLanes.findIndex(l => l.key.startsWith('device:'))]
    const boot = daily[probLanes.findIndex(l => l.key.startsWith('model:') && l.dashed === true)]
    // Days both read: drawn only when the local copy drifts from the unit, so a pipeline difference shows.
    const diffs = boot && unit ? boot.points.flatMap(p => unit.points.filter(u => u.x === p.x).map(u => Math.abs(u.y - p.y))) : []
    const bootSame = diffs.length > 0 && diffs.every(d => d <= SAME_PTS)
    return { dayX, chance: (bootSame ? daily.filter(s => s !== boot) : daily) as Series[], boot, bootSame }
  }, [lanes, ts, tz])

  if (!exp) return <NoExport />
  const local = lanes.find(l => l.key.startsWith('model:'))
  const dayCursor = cursor === null ? null : dayX.get(localDay(cursor, tz)) ?? null
  // Leaf cover the same way: hourly cover swings with the light and with which pod a blob of leaves is given to, so a
  // day's median carries the trend and its min–max the noise. Floored for the log axis.
  const coverOf = (key: string) => {
    const by = new Map<string, number[]>()
    ids.forEach((id, k) => {
      const v = byId.get(id)?.cover[key]
      if (v !== null && v !== undefined) by.set(localDay(ts[k], tz), [...(by.get(localDay(ts[k], tz)) ?? []), Math.max(COVER_FLOOR, v)])
    })
    return [...by].map(([d, v]) => ({ x: dayX.get(d)!, y: median(v), lo: Math.min(...v), hi: Math.max(...v) }))
  }
  const sameCover = ids.every(id => byId.get(id)?.cover['exg-otsu'] === byId.get(id)?.cover['green-threshold'])
  const cover: Series[] = [
    { label: 'exg-otsu', color: 'var(--t1)', band: true, points: coverOf('exg-otsu') },
    ...(sameCover ? [] : [{ label: 'green-threshold', color: 'var(--t3)', dash: true, band: true, points: coverOf('green-threshold') }]),
  ]
  // Midnights for the charts' x labels.
  const midnights: number[] = []
  if (ts.length) {
    const d = new Date(domain[0])
    d.setHours(0, 0, 0, 0)
    for (let t = d.getTime() + 86400_000; t < domain[1]; t += 86400_000) midnights.push(t)
  }
  // Thinned like the lanes' axis above them (a label every ~70 px), so the dates line up.
  const xTicks = (plot: number) => midnights.filter((_, i) => i % Math.max(1, Math.ceil(midnights.length / Math.max(1, Math.floor(plot / 70)))) === 0)
  const fmtX = (x: number) => new Date(x).toLocaleDateString(undefined, { timeZone: tz, month: 'short', day: 'numeric' })
  const camera = slot <= 15 ? 'upper' : 'lower'

  return (
    <>
      <PageHeader
        title={`Pod ${slot}${pod?.plant ? ` · ${pod.plant}` : ''}`}
        sub={pod?.plantedAt
          ? `Sown ${day(`${pod.plantedAt.slice(0, 10)}T12:00:00Z`)} · ${pod.status ?? ''} · ${camera} camera`
          : `${camera === 'upper' ? 'Upper' : 'Lower'} camera · nothing planted on record`}
        actions={o.data && <TimelapseButton key={slot} exp={exp} scope="pod" slot={slot} pods={o.data.pods} first={o.data.perDay[0]?.day} last={o.data.perDay.at(-1)?.day} />}
      />
      <PodPicker slot={slot} pods={o.data?.pods ?? []} />
      {q.isLoading && <Loading what="Reading this pod's stills" />}
      <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      {pod?.plantedAt && lanes.length > 0 && <Story slot={slot} pod={pod} lanes={lanes} labels={labels} flagged={flagged.map(f => f[0])} tz={tz} />}
      {q.data && (
        <>
          <Card
            title="Classifiers over time"
            sub="lit stills only · hover for every reader at that moment · click to open the still"
            actions={tl.isFetching ? <span className="text-xs text-fg-3">Running the local models over every still (first time only)…</span> : undefined}
          >
            {tl.isLoading && <Loading what="Reading every classifier" />}
            <ErrorBox error={tl.error} />
            {tl.data && lanes.length > 0 && (
              <div className="overflow-x-auto">
                <div className="min-w-[900px]">
                  <StateLegend seeded />
                  <Crosshair
                    domain={domain}
                    labelW={LABEL_W}
                    padRight={PAD_R}
                    snap={(t) => {
                      const i = nearest(t)
                      return i >= 0 ? ts[i] : null
                    }}
                    onMove={setCursor}
                    onPick={(t) => {
                      const i = ts.indexOf(t)
                      if (i >= 0) go('captures', { cid: ids[i], slot })
                    }}
                    tip={t => <MomentTip t={t} lanes={lanes} tl={tl.data!} point={byId.get(ids[ts.indexOf(t)])} sown={pod?.plantedAt} tz={tz} chance={chance} cover={cover} dayX={dayX.get(localDay(t, tz))} />}
                    pill={t => when(new Date(t).toISOString(), tz)}
                  >
                    <Swimlanes lanes={lanes} classes={tl.data.classes} formatT={x => when(new Date(x).toISOString(), tz)} labelW={LABEL_W} domain={domain} shared axis={false} />
                    <ChartRow title="Chance of a plant" sub="1 − P(empty) · daily median, band min–max" series={chance} note={bootSame ? `${boot!.label} = the unit's weights, matches within 5 pts` : undefined}>
                      <LineChart series={chance} height={150} yMin={0} yMax={1} gaps={gaps} breakAfter={DAY_BREAK} formatX={fmtX} formatY={y => pct(y, 0)} padLeft={LABEL_W} padRight={PAD_R} domain={domain} cursor={dayCursor} legend={false} axis={false} />
                    </ChartRow>
                    <ChartRow title="Leaf cover" sub="share of the pod crop · log · daily median, band min–max · the rules read each still" series={cover} note={sameCover ? 'green-threshold reads the same as exg-otsu on every still' : undefined}>
                      <LineChart series={cover} height={150} yMin={COVER_FLOOR} yMax={1} yScale="log" refs={COVER_RULES} gaps={gaps} breakAfter={DAY_BREAK} formatX={fmtX} formatY={y => (y <= COVER_FLOOR ? '≤0.1 %' : pct(y, y < 0.01 ? 1 : 0))} padLeft={LABEL_W} padRight={PAD_R} domain={domain} cursor={dayCursor} legend={false} xTicks={xTicks} />
                    </ChartRow>
                  </Crosshair>
                </div>
              </div>
            )}
            <p className="mt-2 text-xs text-fg-3">The unit's lane is what the unit stored; local lanes run each model here on the same crops. Leaf cover rules can't tell ready or unhealthy.</p>
          </Card>
          <DayByDay exp={exp} slot={slot} points={q.data} lanes={lanes} classes={tl.data?.classes ?? []} sown={pod?.plantedAt} tz={tz} current={cursor ?? (cid ? byId.get(cid)?.ts ?? null : null)} local={local} />
          <Card title="Labels on this pod" sub={`${labels.length} from the unit`}>
            {labels.length === 0
              ? <p className="text-[13px] text-fg-2">None in this window.</p>
              : (
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {labels.map((r) => {
                      const why = contradiction(r)
                      return (
                        <a
                          key={r.captureId}
                          href={href('captures', { cid: r.captureId, slot })}
                          className={cx('w-[120px] shrink-0 rounded-[8px] border p-1.5', why ? 'border-warn/50 bg-warnbg' : 'border-line')}
                        >
                          <img loading="lazy" src={img.crop(exp, r.captureId, slot, 160)} alt={`Pod ${slot}, ${r.label}`} className="aspect-square w-full rounded-[6px] bg-app object-cover" />
                          <div className="mt-1.5 flex flex-wrap items-center gap-1">
                            <StateChip state={r.label} sm />
                            {r.source && <Tag tone={r.source === 'corrected' ? 'ok' : undefined}>{r.source}</Tag>}
                          </div>
                          <div className="mt-1 text-[11px] text-fg-3">
                            {day(r.ts, tz)}
                            {r.daysSinceSowing !== null && ` · day ${r.daysSinceSowing}`}
                          </div>
                          {why && <div className="mt-1 text-[11px] leading-snug text-warn">⚑ {why}</div>}
                        </a>
                      )
                    })}
                  </div>
                )}
            {flagged.length > 0 && (
              <div className="mt-3">
                <Suggest title={`Flag ${flagged.length} label${flagged.length === 1 ? '' : 's'}`}>
                  <div className="flex flex-wrap items-center gap-3">
                    <p className="flex-1 text-xs text-fg-2">Labels are edited on the unit; this builds a list of the ones that contradict the sowing date, to fix there.</p>
                    <Button small icon={<Download />} onClick={() => exportFlagged(slot, flagged)}>Export flagged.csv</Button>
                  </div>
                </Suggest>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  )
}

const pctOf = (v: number | null | undefined) => (v === null || v === undefined ? 'no call' : `${Math.round(v * 100)}% sure`)

function exportFlagged(slot: number, rows: readonly (readonly [LabelRow, string])[]) {
  const esc = (v: unknown) => `"${String(v ?? '').replaceAll('"', '""')}"`
  const csv = [['captureId', 'slot', 'ts', 'label', 'source', 'daysSinceSowing', 'reason'].join(','),
    ...rows.map(([r, why]) => [r.captureId, r.slot, r.ts, r.label, r.source, r.daysSinceSowing, why].map(esc).join(','))].join('\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([`${csv}\n`], { type: 'text/csv' }))
  a.download = `pod-${slot}-flagged.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}

// A chart inside the crosshair block: its title and legend sit in the label column, left of the y-axis.
function ChartRow({ title, sub, note, series, children }: { title: string, sub: string, note?: string, series: Series[], children: React.ReactNode }) {
  return (
    <div className="relative mt-3 border-t border-line pt-3">
      <div className="pointer-events-none absolute top-3 left-0 w-[150px]">
        <div className="text-[13px] font-semibold">{title}</div>
        <div className="text-[11px] text-fg-3">{sub}</div>
        {note && <div className="mt-0.5 text-[11px] text-fg-2">{note}</div>}
        <div className="mt-1.5 space-y-0.5">
          {series.map(s => (
            <div key={s.label} className="flex items-center gap-1.5 text-[11px] text-fg-2">
              <LineSwatch color={s.color} dashed={s.dash} />
              <span className="truncate">{s.label}</span>
            </div>
          ))}
        </div>
      </div>
      {children}
    </div>
  )
}

// Every reader's call at the moment under the crosshair.
function MomentTip({ t, lanes, tl, point, sown, tz, chance, cover, dayX }: { t: number, lanes: Lane[], tl: Timeline, point?: SeriesPoint, sown?: string | null, tz?: string, chance: Series[], cover: Series[], dayX?: number }) {
  const i = lanes[0]?.ts.indexOf(t) ?? -1
  const n = daysSince(sown, new Date(t).toISOString(), tz)
  return (
    <>
      <div className="mb-1.5 text-fg-2">
        {when(new Date(t).toISOString(), tz)}
        {n !== null && n >= 0 && <span className="text-fg-3">{` · day ${n}`}</span>}
      </div>
      {lanes.map((l) => {
        const c = i >= 0 ? l.cells[i] : null
        const state = c ? (l.ringed?.[i] ? 'seeded' : tl.classes[c[0]]) : null
        return (
          <div key={l.key} className="flex items-center justify-between gap-3 py-0.5">
            <span className="inline-flex min-w-0 items-center gap-1.5 text-fg-2">
              {l.sparse ? <span className="size-2 shrink-0 rounded-full" style={{ background: l.color }} /> : <LineSwatch color={l.color ?? 'var(--t3)'} dashed={l.dashed} />}
              <span className="truncate">{l.label}</span>
            </span>
            {state ? <StateChip state={state} conf={c?.[1]} sm /> : <span className="text-fg-3">–</span>}
          </div>
        )
      })}
      {dayX !== undefined && chance.some(s => s.points.some(p => p.x === dayX)) && (
        <div className="mt-1.5 border-t border-line pt-1.5">
          <div className="text-fg-3">Chance of a plant that day · median (min–max)</div>
          {chance.map((s) => {
            const p = s.points.find(q => q.x === dayX)
            return (
              <div key={s.label} className="flex items-center justify-between gap-3 py-0.5">
                <span className="inline-flex min-w-0 items-center gap-1.5 text-fg-2">
                  <LineSwatch color={s.color} dashed={s.dash} />
                  <span className="truncate">{s.label}</span>
                </span>
                <span className="tabular text-fg">{p && p.y !== null ? <>{pct(p.y, 0)} <span className="text-fg-3">({pct(p.lo, 0)}–{pct(p.hi, 0)})</span></> : '–'}</span>
              </div>
            )
          })}
        </div>
      )}
      {point && (
        <div className="tabular mt-1.5 border-t border-line pt-1.5 text-fg-2">
          cover {pct(point.cover['exg-otsu'], 1)} <span className="text-fg-3">exg-otsu</span> · {pct(point.cover['green-threshold'], 1)} <span className="text-fg-3">thr</span>
          {(() => {
            const p = cover[0]?.points.find(q => q.x === dayX)
            return p && p.y !== null ? <div className="text-fg-3">that day: median {pct(p.y, 1)} ({pct(p.lo, 1)}–{pct(p.hi, 1)})</div> : null
          })()}
        </div>
      )}
      <div className="mt-1.5 text-fg-3">Click to open the still</div>
    </>
  )
}

// The pod's story in plain words: when you saw it come up, and when each reader stopped calling it empty.
function Story({ slot, pod, lanes, labels, flagged, tz }: { slot: number, pod: Pod, lanes: Lane[], labels: LabelRow[], flagged: LabelRow[], tz?: string }) {
  const human = labels.find(r => r.label !== 'empty' && r.label !== 'seeded' && !flagged.includes(r))
  const readers = lanes.filter(l => !l.sparse).map(l => ({ lane: l, at: leftEmpty(l, tz) }))
  if (!human && readers.every(r => r.at === null)) return null
  const last = lanes[0].ts.at(-1)!
  const lastDay = daysSince(pod.plantedAt, new Date(last).toISOString(), tz)
  const humanAt = human ? Date.parse(human.ts) : null
  const lag = (at: number) => (humanAt === null ? '' : (() => {
    const d = Math.round((Date.parse(localDay(at, tz)) - Date.parse(localDay(humanAt, tz))) / 86400_000)
    return d === 0 ? ' (same day)' : d > 0 ? ` (${d} day${d === 1 ? '' : 's'} later)` : ` (${-d} day${d === -1 ? '' : 's'} earlier)`
  })())
  const name = (l: Lane) => (l.key.startsWith('device:') ? `the unit's ${l.key.slice(7)}` : l.key === 'rules' ? 'the leaf cover rules' : l.label)
  // Red when the unit (what the app shows people) never caught up, or trailed your label by 3 days or more.
  const unit = readers.find(r => r.lane.key.startsWith('device:'))
  const late = !!human && !!unit && (unit.at === null || (unit.at - humanAt!) >= 3 * 86400_000)
  return (
    <div className={cx('rounded-card border px-4 py-3 text-[13px]', late ? 'border-danger/40 bg-badbg' : 'border-line bg-surface')}>
      <div className={cx('font-semibold', late ? 'text-danger' : 'text-fg')}>
        {human
          ? `Pod ${slot}${pod.plant ? ` (${pod.plant})` : ''} was ${human.label} by ${day(human.ts, tz)}, day ${human.daysSinceSowing}, by your label.`
          : `No label of yours says pod ${slot} has come up yet.`}
      </div>
      <ul className="mt-1 space-y-0.5 text-fg-2">
        {readers.map(({ lane, at }) => (
          <li key={lane.key} className="flex items-center gap-1.5">
            <LineSwatch color={lane.color ?? 'var(--t3)'} dashed={lane.dashed} />
            <span>
              {at === null
                ? <>{name(lane)} <span className={late && lane === unit?.lane ? 'font-semibold text-danger' : 'text-fg'}>never left empty</span>: still empty on {day(new Date(last).toISOString(), tz)}{lastDay !== null ? `, day ${lastDay}` : ''}.</>
                : <>{name(lane)} left empty on <span className="text-fg">{day(new Date(at).toISOString(), tz)}</span>{lag(at)}.</>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

// One frame a day: that day's brightest lit still, so the strip compares like with like. Days with none say so.
function DayByDay({ exp, slot, points, lanes, classes, sown, tz, current, local }: {
  exp: string
  slot: number
  points: SeriesPoint[]
  lanes: Lane[]
  classes: string[]
  sown?: string | null
  tz?: string
  current: number | string | null
  local?: Lane
}) {
  const days = useMemo(() => {
    const best = new Map<string, SeriesPoint>()
    for (const p of points) {
      if (!p.photo || (p.brightness ?? 0) < DARK) continue
      const k = localDay(p.ts, tz)
      const cur = best.get(k)
      if (!cur || (p.brightness ?? 0) > (cur.brightness ?? 0)) best.set(k, p)
    }
    if (!points.length) return []
    const out: { day: string, p: SeriesPoint | null }[] = []
    const end = localDay(points[points.length - 1].ts, tz)
    for (let d = localDay(points[0].ts, tz); d <= end; d = new Date(Date.parse(`${d}T12:00:00Z`) + 86400_000).toISOString().slice(0, 10)) {
      out.push({ day: d, p: best.get(d) ?? null })
    }
    return out
  }, [points, tz])
  const currentDay = current === null ? null : localDay(current, tz)
  const callOn = (lane: Lane | undefined, id: string) => {
    const i = lane ? lane.ids.indexOf(id) : -1
    return i >= 0 ? lane!.cells[i] : null
  }
  const unitLane = lanes.find(l => l.key.startsWith('device:'))
  const dayN = (d: string) => (sown ? Math.round((Date.parse(d) - Date.parse(sown.slice(0, 10))) / 86400_000) : null)
  const name = (d: string) => day(`${d}T12:00:00Z`, 'UTC')
  const label = (d: string) => {
    const n = dayN(d)
    return `${name(d)}${n !== null && n >= 0 ? ` · d${n}` : ''}`
  }
  // "Nov 27–30 · d18–21": a run of days as one caption.
  const span = (a: string, b: string) => {
    if (a === b) return label(a)
    const [ma, da] = name(a).split(' ')
    const [mb, db] = name(b).split(' ')
    const [na, nb] = [dayN(a), dayN(b)]
    return `${ma} ${da}–${ma === mb ? db : `${mb} ${db}`}${na !== null && nb !== null && na >= 0 ? ` · d${na}–${nb}` : ''}`
  }
  // Days before sowing fold into one tile (an empty cup has nothing to watch), and so does each run of days without
  // a lit still. Days after sowing stay one a tile: that's where a first sprout shows.
  type Tile = { day: string, p: SeriesPoint, caption: string } | { from: string, to: string, n: number }
  const tiles = useMemo(() => {
    const out: Tile[] = []
    const sownDay = sown?.slice(0, 10)
    const before = sownDay ? days.filter(d => d.day < sownDay) : []
    const shot = before.filter(d => d.p)
    if (shot.length) out.push({ day: shot.at(-1)!.day, p: shot.at(-1)!.p!, caption: before.length > 1 ? `${span(before[0].day, before.at(-1)!.day)} · before sowing` : label(shot[0].day) })
    for (const d of days.slice(before.length)) {
      const last = out.at(-1)
      if (d.p) out.push({ day: d.day, p: d.p, caption: label(d.day) })
      else if (last && 'from' in last) Object.assign(last, { to: d.day, n: last.n + 1 })
      else out.push({ from: d.day, to: d.day, n: 1 })
    }
    return out
  }, [days, sown])
  return (
    <Card title="Day by day" sub={`${days.filter(d => d.p).length} of ${days.length} days · brightest lit still each day`}>
      <div className="flex gap-2.5 overflow-x-auto p-1 pb-2">
        {tiles.map((t) => {
          if ('from' in t) return <FilmstripTile key={t.from} missing missingText={t.n > 1 ? `No lit stills · ${t.n} days` : undefined} title="" caption={span(t.from, t.to)} />
          const { day: d, p } = t
          const u = callOn(unitLane, p.id)
          const m = callOn(local, p.id)
          return (
            <FilmstripTile
              key={d}
              href={href('captures', { cid: p.id, slot })}
              src={img.crop(exp, p.id, slot, 208)}
              title={`Pod ${slot}, ${when(p.ts, tz)}`}
              caption={t.caption}
              current={currentDay === d}
              cover={`cover ${pct(p.cover['exg-otsu'], 1)}`}
              chips={(
                <>
                  <div className="flex items-center gap-1" title={`Unit: ${pctOf(u?.[1])}`}>
                    <LineSwatch color="var(--r-unit)" />
                    <StateChip state={u ? classes[u[0]] : null} sm />
                  </div>
                  {local && (
                    <div className="flex items-center gap-1" title={`${local.label}: ${pctOf(m?.[1])}`}>
                      <LineSwatch color={local.color ?? 'var(--r-new)'} dashed={local.dashed} />
                      <StateChip state={m ? classes[m[0]] : null} sm />
                    </div>
                  )}
                </>
              )}
            />
          )
        })}
      </div>
    </Card>
  )
}

// 2 rows × 15 slots, upper and lower camera: planted pods brighter, the current one in brand.
function PodPicker({ slot, pods }: { slot: number, pods: Pod[] }) {
  const plant = new Map(pods.map(p => [p.slot, p.plant]))
  return (
    <Card>
      <div className="space-y-1.5">
        {(['upper', 'lower'] as const).map((camera, row) => (
          <div key={camera} className="flex items-center gap-2">
            <div className="w-10 shrink-0 text-[11px] text-fg-3">{camera === 'upper' ? 'Upper' : 'Lower'}</div>
            <div className="grid min-w-0 flex-1 grid-cols-[repeat(15,minmax(0,1fr))] gap-1">
              {Array.from({ length: 15 }, (_, i) => i + 1 + row * 15).map((s) => {
                const name = plant.get(s)
                const on = s === slot
                return (
                  <a
                    key={s}
                    href={href('pod', { slot: s })}
                    aria-current={on ? 'page' : undefined}
                    title={name ? `Pod ${s} · ${name}` : `Pod ${s} · nothing planted on record`}
                    className={cx(
                      'flex h-9 min-w-0 flex-col items-center justify-center rounded-[6px] border px-0.5 lg:h-11',
                      on ? 'border-transparent bg-brand text-brandink' : name ? 'border-line-2 bg-active text-fg hover:border-fg-3' : 'border-line text-fg-3 hover:border-line-2',
                    )}
                  >
                    <span className="font-mono text-[11px] leading-4">{String(s).padStart(2, '0')}</span>
                    <span className={cx('hidden w-full truncate text-center text-[10px] leading-3 lg:block', on ? 'text-brandink' : name ? 'text-fg-2' : 'text-fg-3')}>{name ?? 'empty'}</span>
                  </a>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}
