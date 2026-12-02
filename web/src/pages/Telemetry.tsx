import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api, paths, type OverviewMore, type TelemetryBuckets } from '../api'
import { HatchSwatch, LineChart, type Gap } from '../components/charts'
import { Card, Empty, ErrorBox, Loading, PageHeader, Segmented } from '../components/ui'
import { num } from '../lib/format'
import { useRoute } from '../lib/router'
import { NoExport } from './Overview'

const NAMES: Record<string, [string, string]> = {
  air_temp: ['Air temperature', '°C'],
  humidity: ['Humidity', '%'],
  pcb_temp: ['Board temperature', '°C'],
  water_distance: ['Water distance', 'mm'],
  water_level_pct: ['Water level', '%'],
  pump_v: ['Pump voltage', 'V'],
  pump_a: ['Pump current', 'A'],
  pump_w: ['Pump power', 'W'],
}

type Range = '30d' | '7d' | '24h'
const HOURS: Record<Range, number> = { '30d': 30 * 24, '7d': 7 * 24, '24h': 24 }

const fmt = (v: number) => Number(v.toPrecision(4)).toString()

// One small chart per sensor: different units never share an axis. Each bucket draws its mean as the line and its
// low–high as a band; hatched spans are where the unit took no stills.
export function TelemetryPage({ exp }: { exp: string | null }) {
  const { params } = useRoute()
  const [range, setRange] = useState<Range>(() => (['30d', '7d', '24h'].includes(params.get('range') ?? '') ? params.get('range') as Range : '30d'))
  const o = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<OverviewMore>(paths.exp(exp!)), enabled: !!exp })
  // The range ends where the export does; the server re-buckets just that span so 24 hours keeps its detail.
  const end = o.data ? new Date(o.data.window.to).getTime() : null
  const since = end !== null && range !== '30d' ? new Date(end - HOURS[range] * 3600e3).toISOString() : undefined
  const q = useQuery({
    queryKey: ['telemetry', exp, since ?? 'all'],
    queryFn: () => api.get<TelemetryBuckets>(paths.telemetry(exp!, since)),
    enabled: !!exp && end !== null,
    placeholderData: prev => prev,
  })
  if (!exp) return <NoExport />
  const tz = o.data?.unit?.timezone
  const start = since ? new Date(since).getTime() : -Infinity
  const gaps: Gap[] = (o.data?.gaps ?? []).map(([a, b]) => [new Date(a).getTime(), new Date(b).getTime()] as Gap).filter(g => g[1] > start)
  const axis = (x: number) => new Date(x).toLocaleString(undefined, range === '24h'
    ? { timeZone: tz, hour: '2-digit', minute: '2-digit' }
    : { timeZone: tz, month: 'short', day: 'numeric' })
  const stamp = (x: number) => new Date(x).toLocaleString(undefined, { timeZone: tz, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const sensors = Object.keys(q.data ?? {}).sort((a, b) => (Object.keys(NAMES).indexOf(a) + 1 || 99) - (Object.keys(NAMES).indexOf(b) + 1 || 99))
  return (
    <>
      <PageHeader
        title="Sensors"
        sub="Every reading in the export, in about 260 equal time buckets per chart. Hover for a bucket's span, mean, low, high and reading count."
        actions={(
          <Segmented
            label="Range"
            value={range}
            onChange={setRange}
            options={[{ value: '30d', label: '30 days' }, { value: '7d', label: '7 days' }, { value: '24h', label: '24 hours' }]}
          />
        )}
      />
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-2">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-3 rounded bg-brand" />
          mean
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-3 rounded-[2px] bg-brand opacity-25" />
          low–high
        </span>
        <HatchSwatch />
      </div>
      {(q.isLoading || o.isLoading) && <Loading what="Reading telemetry" />}
      <ErrorBox error={q.error ?? o.error} onRetry={() => void q.refetch()} />
      {q.isSuccess && !sensors.length && <Empty>This export has no sensor readings.</Empty>}
      <div className={`grid grid-cols-[repeat(auto-fill,minmax(min(330px,100%),1fr))] gap-4 ${q.isPlaceholderData ? 'opacity-60' : ''}`}>
        {sensors.map((sensor) => {
          const s = q.data![sensor]
          const [name, unit] = NAMES[sensor] ?? [sensor, '']
          const last = s.points[s.points.length - 1]
          const byT = new Map(s.points.map(p => [p[0] * 1000, p]))
          return (
            <Card
              key={sensor}
              title={name}
              sub={unit || 'raw'}
              actions={last && (
                <span className="tabular text-[13px]" title={`mean of the newest bucket, ending ${stamp((last[0] + s.bucket / 2) * 1000)}`}>
                  <span className="font-semibold">{fmt(last[1])}</span>
                  {unit && <span className="text-fg-3"> {unit}</span>}
                </span>
              )}
            >
              <LineChart
                height={170}
                gaps={gaps}
                legend={false}
                series={[{ label: 'mean', color: 'var(--brand)', band: true, points: s.points.map(([t, v, lo, hi]) => ({ x: t * 1000, y: v, lo, hi })) }]}
                formatX={axis}
                formatY={y => `${fmt(y)}${unit ? ` ${unit}` : ''}`}
                extra={(x) => {
                  const p = byT.get(x)
                  if (!p) return null
                  const half = (s.bucket / 2) * 1000
                  return (
                    <div className="mt-1 text-fg-3">
                      {stamp(x - half)}
                      {' – '}
                      {stamp(x + half)}
                      <br />
                      {num(p[4])} {p[4] === 1 ? 'reading' : 'readings'}
                    </div>
                  )
                }}
              />
              <div className="mt-1 text-xs text-fg-3">{num(s.n)} readings in range</div>
            </Card>
          )
        })}
      </div>
    </>
  )
}
