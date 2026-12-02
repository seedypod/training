import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { api, img, paths, type CaptureRow, type Overview, type Pod, type SeriesPoint } from '../api'
import { LineChart } from '../components/charts'
import { StateLegend, Swimlanes } from '../components/Swimlanes'
import { Card, ErrorBox, Loading, PageHeader, StateChip, cx } from '../components/ui'
import { day, pct, when } from '../lib/format'
import { go, href } from '../lib/router'
import { gapsOf, lanesFor, useTimeline } from '../lib/timeline'
import { NoExport } from './Overview'

const DARK = 0.12

export function PodPage({ exp, params }: { exp: string | null, params: URLSearchParams }) {
  const slot = Math.min(30, Math.max(1, Number(params.get('slot')) || 1))
  const q = useQuery({ queryKey: ['slot', exp, slot], queryFn: () => api.get<SeriesPoint[]>(paths.slot(exp!, slot)), enabled: !!exp })
  const o = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<Overview>(paths.exp(exp!)), enabled: !!exp })
  const tl = useTimeline(exp, [slot])
  const lanes = useMemo(() => (tl.data ? lanesFor(tl.data, slot) : []), [tl.data, slot])
  // Each reader's call on a given still, for the day-by-day strip.
  const callOn = (key: string, id: string) => {
    const lane = lanes.find(l => l.key === key)
    const i = lane ? lane.ids.indexOf(id) : -1
    return i >= 0 ? lane!.cells[i] : null
  }
  const local = lanes.find(l => l.key.startsWith('model:'))
  const gaps = useMemo(() => (tl.data ? gapsOf(tl.data, slot) : []), [tl.data, slot])
  const lit = useMemo(() => (q.data ?? []).filter(p => p.photo && (p.brightness ?? 0) >= DARK), [q.data])
  // One frame a day: that day's brightest still, so the strip compares like with like.
  const daily = useMemo(() => {
    const best = new Map<string, SeriesPoint>()
    for (const p of lit) {
      const k = p.ts.slice(0, 10)
      const cur = best.get(k)
      if (!cur || (p.brightness ?? 0) > (cur.brightness ?? 0)) best.set(k, p)
    }
    return [...best.values()]
  }, [lit])
  if (!exp) return <NoExport />
  const pod = o.data?.pods.find(p => p.slot === slot)
  const tz = o.data?.unit?.timezone
  const labelled = (q.data ?? []).filter(p => p.label)
  return (
    <>
      <PageHeader
        title={`Pod ${slot}${pod?.plant ? ` · ${pod.plant}` : ''}`}
        sub={pod?.plantedAt ? `Sown ${pod.plantedAt} · ${pod.status ?? ''} · ${slot <= 15 ? 'upper' : 'lower'} camera` : `${slot <= 15 ? 'Upper' : 'Lower'} camera · nothing planted on record`}
      />
      <PodPicker exp={exp} slot={slot} pods={o.data?.pods ?? []} />
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} />
      {q.data && (
        <div className="space-y-5">
          <Card
            title="Classifiers over time"
            actions={tl.isFetching ? <span className="text-xs text-fg-3">Running the local models over every still (first time only)…</span> : <span className="text-xs text-fg-3">Click to open that still</span>}
          >
            <StateLegend />
            {tl.data && (
              <Swimlanes
                lanes={lanes}
                classes={tl.data.classes}
                formatT={t => when(new Date(t).toISOString(), tz)}
                onPick={(lane, i) => go('captures', { cid: lane.ids[i], slot })}
              />
            )}
            {tl.isLoading && <Loading what="Reading every classifier" />}
            <ErrorBox error={tl.error} />
            <p className="mt-2 text-xs text-fg-3">Lit stills only. The unit's lane is what the unit stored; local lanes run each model here on the same crops. Leaf cover rules can't tell ready or unhealthy.</p>
          </Card>
          {lanes.some(l => l.cells.some(c => c?.[2] !== null && c?.[2] !== undefined)) && (
            <Card title="Chance of a plant (1 − P(empty))" actions={<span className="text-xs text-fg-3">Click to open that still</span>}>
              <LineChart
                series={lanes.filter(l => l.key.startsWith('device:') || l.key.startsWith('model:')).slice(0, 3).map((l, i) => ({
                  label: l.label,
                  color: `var(--reader-${i + 1})`,
                  points: l.ts.map((t, k) => ({ x: t, y: l.cells[k]?.[2] ?? null })),
                }))}
                yMin={0}
                yMax={1}
                gaps={gaps}
                formatX={x => when(new Date(x).toISOString(), tz)}
                formatY={y => pct(y, 0)}
                onPick={(x) => {
                  const l = lanes[0]
                  const i = l?.ts.indexOf(x) ?? -1
                  if (i >= 0) go('captures', { cid: l.ids[i], slot })
                }}
              />
            </Card>
          )}
          <Card title="Leaf cover, lit stills" actions={<span className="text-xs text-fg-3">Click to open that still</span>}>
            <LineChart
              series={[
                { label: 'exg-otsu', color: 'var(--series-1)', points: lit.map(p => ({ x: Date.parse(p.ts), y: p.cover['exg-otsu'] ?? null })) },
                { label: 'green-threshold', color: 'var(--series-2)', points: lit.map(p => ({ x: Date.parse(p.ts), y: p.cover['green-threshold'] ?? null })) },
              ]}
              yMin={0}
              gaps={gaps}
              formatX={x => when(new Date(x).toISOString(), tz)}
              formatY={y => pct(y, 1)}
              onPick={(x) => {
                const p = lit.find(v => Date.parse(v.ts) === x)
                if (p) go('captures', { cid: p.id, slot })
              }}
            />
          </Card>
          <Card title={`Day by day (${daily.length} days)`}>
            <div className="flex gap-2 overflow-x-auto pb-2">
              {daily.map(p => (
                <a key={p.id} href={href('captures', { cid: p.id, slot })} className="w-36 shrink-0">
                  <img loading="lazy" src={img.crop(exp, p.id, slot, 160)} alt={`Pod ${slot} on ${day(p.ts, tz)}`} className="aspect-square w-full rounded-[6px] bg-app object-contain" />
                  <div className="mt-1 text-xs text-fg-2">{day(p.ts, tz)}</div>
                  <div className="mt-0.5 space-y-0.5">
                    <div className="flex items-center gap-1 text-[10px] text-fg-3">
                      unit
                      <StateChip state={p.device['pod-state']?.state} conf={p.device['pod-state']?.confidence} title="The unit's pod-state reading" />
                    </div>
                    {local && (() => {
                      const c = callOn(local.key, p.id)
                      return (
                        <div className="flex items-center gap-1 text-[10px] text-fg-3" title={local.label}>
                          local
                          <StateChip state={c ? tl.data!.classes[c[0]] : null} conf={c?.[1]} title={local.label} />
                        </div>
                      )
                    })()}
                  </div>
                  <div className="tabular text-xs text-fg-3">cover {pct(p.cover['exg-otsu'], 1)}</div>
                </a>
              ))}
            </div>
          </Card>
          <Card title={`Labels on this pod (${labelled.length})`}>
            {labelled.length === 0
              ? <p className="text-sm text-fg-2">None in this window.</p>
              : (
                  <div className="flex flex-wrap gap-2">
                    {labelled.map(p => (
                      <a key={p.id} href={href('captures', { cid: p.id, slot })} className="w-24">
                        <img loading="lazy" src={img.crop(exp, p.id, slot, 120)} alt="" className="aspect-square w-full rounded-[6px] bg-app object-contain" />
                        <StateChip state={p.label} />
                        <div className="text-xs text-fg-3">{day(p.ts, tz)}</div>
                      </a>
                    ))}
                  </div>
                )}
          </Card>
        </div>
      )}
    </>
  )
}

// Every pod as it looks in the newest lit still of its camera, numbered and named, so you pick by sight.
function PodPicker({ exp, slot, pods }: { exp: string, slot: number, pods: Pod[] }) {
  const caps = useQuery({ queryKey: ['captures', exp], queryFn: () => api.get<CaptureRow[]>(paths.captures(exp)) })
  const latest = useMemo(() => {
    const out: Record<string, string> = {}
    for (const c of caps.data ?? []) {
      if (c.photo && (c.brightness ?? 0) >= DARK) out[c.camera] = c.id
    }
    return out
  }, [caps.data])
  const plant = new Map(pods.map(p => [p.slot, p.plant]))
  return (
    <div className="mb-5 space-y-3">
      {(['upper', 'lower'] as const).map((camera, row) => (
        <div key={camera}>
          <div className="mb-1 text-xs text-fg-3">{camera === 'upper' ? 'Upper camera' : 'Lower camera'}</div>
          <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-8 xl:grid-cols-[repeat(15,minmax(0,1fr))]">
            {Array.from({ length: 15 }, (_, i) => i + 1 + row * 15).map((s) => {
              const name = plant.get(s)
              const cid = latest[camera]
              return (
                <a
                  key={s}
                  href={href('pod', { slot: s })}
                  aria-current={s === slot ? 'page' : undefined}
                  title={name ?? 'Nothing planted on record'}
                  className={cx('group block rounded-[6px] border p-0.5', s === slot ? 'border-fg bg-active' : 'border-line hover:border-fg-3')}
                >
                  <div className="relative aspect-square overflow-hidden rounded-[4px] bg-app">
                    {cid && <img loading="lazy" src={img.crop(exp, cid, s, 120)} alt="" className={cx('size-full object-cover', !name && 'opacity-40')} />}
                    <span className="tabular absolute top-0.5 left-0.5 rounded-[3px] bg-black/70 px-1 font-mono text-[10px] leading-4 text-white">{s}</span>
                  </div>
                  <div className={cx('mt-0.5 truncate px-0.5 text-[10px] leading-4', name ? 'text-fg-2' : 'text-fg-3')}>{name ?? 'empty'}</div>
                </a>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}
