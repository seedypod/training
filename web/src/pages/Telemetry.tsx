import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { api, paths, type OverviewMore, type TelemetryBuckets } from '../api'
import { HatchSwatch, LineChart, type Gap, type Series } from '../components/charts'
import { inSpan, NightShade, NightSwatch, type Span } from '../components/NightShade'
import { Card, Empty, ErrorBox, Loading, PageHeader, Segmented } from '../components/ui'
import { num } from '../lib/format'
import { useRoute } from '../lib/router'
import { NoExport } from './Overview'

const NAMES: Record<string, [string, string]> = {
  air_temp: ['Air temperature', '°C'],
  humidity: ['Humidity', '%'],
  pcb_temp: ['Board temperature', '°C'],
  water_distance: ['Water distance', 'cm'],
  water_level_pct: ['Water level', '%'],
  pump_on: ['Pump duty cycle', '%'],
  pump_w: ['Pump peak power', 'W'],
}

// Shown inside another chart's card rather than on their own: the level is a straight map of the distance (hald's tank
// geometry, clamped to 0–100 %), and the pump's voltage and current read through its duty cycle and peak power.
const FOLDED = ['water_distance', 'pump_v', 'pump_a']

type Range = '30d' | '7d' | '24h'
const HOURS: Record<Range, number> = { '30d': 30 * 24, '7d': 7 * 24, '24h': 24 }
const HEIGHT = 170

type Bucket = [number, number, number, number, number]

const fmt = (v: number) => Number(v.toPrecision(4)).toString()
// The bucket of another sensor nearest to x (ms): each sensor is bucketed on its own, over nearly the same span.
const near = (points: Bucket[] | undefined, x: number) => points?.reduce<Bucket | undefined>((a, p) => (!a || Math.abs(p[0] * 1000 - x) < Math.abs(a[0] * 1000 - x) ? p : a), undefined)

// One small chart per sensor: different units never share an axis. Each bucket draws its mean as the line and its
// low–high as a band, except the pump's, which draw the share of time it ran and its peak power; hatched spans are
// where the unit took no stills, shaded ones where its lights were off.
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
  const night: Span[] = (o.data?.lightsOff ?? []).map(([a, b]) => [new Date(a).getTime(), new Date(b).getTime()] as Span).filter(s => s[1] > start)
  const axis = (x: number) => new Date(x).toLocaleString(undefined, range === '24h'
    ? { timeZone: tz, hour: '2-digit', minute: '2-digit' }
    : { timeZone: tz, month: 'short', day: 'numeric' })
  const stamp = (x: number) => new Date(x).toLocaleString(undefined, { timeZone: tz, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const data = q.data ?? {}
  const folded = (s: string) => FOLDED.includes(s) && (s === 'water_distance' ? !!data.water_level_pct : !!data.pump_on || !!data.pump_w)
  const sensors = Object.keys(data).filter(s => !folded(s))
    .sort((a, b) => (Object.keys(NAMES).indexOf(a) + 1 || 99) - (Object.keys(NAMES).indexOf(b) + 1 || 99))

  // A bucket's span and reading count, whether the lights were off, and any lines the sensor adds.
  const footer = (bucket: number, x: number, readings: number, more?: ReactNode) => (
    <div className="mt-1 text-fg-3">
      {more}
      {stamp(x - (bucket / 2) * 1000)}
      {' – '}
      {stamp(x + (bucket / 2) * 1000)}
      <br />
      {num(readings)} {readings === 1 ? 'reading' : 'readings'}
      {inSpan(night, x) && <> · lights off</>}
    </div>
  )

  return (
    <>
      <PageHeader
        title="Sensors"
        sub="Every reading in the export, in about 260 equal time buckets per chart. Hover for a bucket's span, values and reading count."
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
          mean, or the pump's duty and peak
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-3 rounded-[2px] bg-brand opacity-25" />
          low–high
        </span>
        {night.length > 0 && <NightSwatch />}
        <HatchSwatch />
      </div>
      {(q.isLoading || o.isLoading) && <Loading what="Reading telemetry" />}
      <ErrorBox error={q.error ?? o.error} onRetry={() => void q.refetch()} />
      {q.isSuccess && !sensors.length && <Empty>This export has no sensor readings.</Empty>}
      <div className={`grid grid-cols-[repeat(auto-fill,minmax(min(330px,100%),1fr))] gap-4 ${q.isPlaceholderData ? 'opacity-60' : ''}`}>
        {sensors.map((sensor) => {
          const s = data[sensor]
          const [name, unit] = NAMES[sensor] ?? [sensor, '']
          const byT = new Map(s.points.map(p => [p[0] * 1000, p]))
          let sub = unit || 'raw'
          let series: Series = { label: 'mean', color: 'var(--brand)', band: true, points: s.points.map(([t, v, lo, hi]) => ({ x: t * 1000, y: v, lo, hi })) }
          let yMin: number | undefined
          let more = (_: Bucket, __: number): ReactNode => null
          if (sensor === 'water_level_pct' && data.water_distance) {
            sub = '% full · distance on hover'
            more = (_, x) => {
              const d = near(data.water_distance.points, x)
              return d && <div className="tabular mb-1">distance {fmt(d[1])} cm <span className="text-fg-3">({fmt(d[2])}–{fmt(d[3])})</span></div>
            }
          }
          else if (sensor === 'pump_on') {
            sub = '% of readings on (over 0.1 A)'
            yMin = 0
            series = { label: 'duty cycle', color: 'var(--brand)', points: s.points.map(([t, v]) => ({ x: t * 1000, y: v * 100 })) }
            more = p => <div className="tabular mb-1">{num(Math.round(p[1] * p[4]))} of {num(p[4])} readings on</div>
          }
          else if (sensor === 'pump_w' && data.pump_on) {
            sub = 'W, highest per bucket'
            yMin = 0
            series = { label: 'peak power', color: 'var(--brand)', points: s.points.map(([t, , , hi]) => ({ x: t * 1000, y: hi })) }
            more = (_, x) => {
              const a = near(data.pump_a?.points, x)
              const v = near(data.pump_v?.points, x)
              return (a || v) && (
                <div className="tabular mb-1">
                  {a && <>peak current {fmt(a[3])} A</>}
                  {a && v && ' · '}
                  {v && <>supply {fmt(v[1])} V</>}
                </div>
              )
            }
          }
          const last = series.points[series.points.length - 1]
          const xs = series.points.map(p => p.x)
          const domain: [number, number] = [Math.min(...xs), Math.max(...xs)]
          return (
            <Card
              key={sensor}
              title={name}
              sub={sub}
              actions={last && last.y !== null && (
                <span className="tabular text-[13px]" title={`${series.label} of the newest bucket, ending ${stamp(last.x + (s.bucket / 2) * 1000)}`}>
                  <span className="font-semibold">{fmt(last.y)}</span>
                  {unit && <span className="text-fg-3"> {unit}</span>}
                </span>
              )}
            >
              <NightShade spans={night} domain={domain} height={HEIGHT}>
                <LineChart
                  height={HEIGHT}
                  gaps={gaps}
                  legend={false}
                  domain={domain}
                  yMin={yMin}
                  series={[series]}
                  formatX={axis}
                  formatY={y => `${fmt(y)}${unit ? ` ${unit}` : ''}`}
                  extra={(x) => {
                    const p = byT.get(x)
                    return p ? footer(s.bucket, x, p[4], more(p, x)) : null
                  }}
                />
              </NightShade>
              <div className="mt-1 text-xs text-fg-3">{num(s.n)} readings in range</div>
            </Card>
          )
        })}
      </div>
    </>
  )
}
