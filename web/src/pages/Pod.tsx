import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { api, img, paths, type Overview, type SeriesPoint } from '../api'
import { LineChart } from '../components/charts'
import { Card, ErrorBox, Loading, PageHeader, StateChip, cx } from '../components/ui'
import { day, pct, when } from '../lib/format'
import { go, href } from '../lib/router'
import { NoExport } from './Overview'

const DARK = 0.12

export function PodPage({ exp, params }: { exp: string | null, params: URLSearchParams }) {
  const slot = Math.min(30, Math.max(1, Number(params.get('slot')) || 1))
  const q = useQuery({ queryKey: ['slot', exp, slot], queryFn: () => api.get<SeriesPoint[]>(paths.slot(exp!, slot)), enabled: !!exp })
  const o = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<Overview>(paths.exp(exp!)), enabled: !!exp })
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
      <div className="mb-5 grid gap-1" style={{ gridTemplateColumns: 'repeat(15, minmax(0, 1fr))' }}>
        {Array.from({ length: 30 }, (_, i) => i + 1).map((s) => {
          const p = o.data?.pods.find(x => x.slot === s)
          return (
            <a
              key={s}
              href={href('pod', { slot: s })}
              title={p?.plant ?? 'empty'}
              className={cx('tabular rounded-[6px] border py-1 text-center text-xs', s === slot ? 'border-fg bg-active' : 'border-line hover:border-fg-3', p?.plant ? 'text-fg' : 'text-fg-3')}
            >
              {s}
            </a>
          )
        })}
      </div>
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} />
      {q.data && (
        <div className="space-y-5">
          <Card title="Leaf cover, lit stills" actions={<span className="text-xs text-fg-3">Click to open that still</span>}>
            <LineChart
              series={[
                { label: 'exg-otsu', color: 'var(--series-1)', points: lit.map(p => ({ x: Date.parse(p.ts), y: p.cover['exg-otsu'] ?? null })) },
                { label: 'green-threshold', color: 'var(--series-2)', points: lit.map(p => ({ x: Date.parse(p.ts), y: p.cover['green-threshold'] ?? null })) },
              ]}
              yMin={0}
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
                <a key={p.id} href={href('captures', { cid: p.id, slot })} className="w-28 shrink-0">
                  <img loading="lazy" src={img.crop(exp, p.id, slot, 160)} alt={`Pod ${slot} on ${day(p.ts, tz)}`} className="aspect-square w-full rounded-[6px] bg-app object-contain" />
                  <div className="mt-1 text-xs text-fg-2">{day(p.ts, tz)}</div>
                  <div className="mt-0.5"><StateChip state={p.device['pod-state']?.state} conf={p.device['pod-state']?.confidence} title="The unit's pod-state reading" /></div>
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
