import { useQuery } from '@tanstack/react-query'
import { api, paths, type Overview, type Telemetry } from '../api'
import { LineChart } from '../components/charts'
import { Card, ErrorBox, Loading, PageHeader } from '../components/ui'
import { num, when } from '../lib/format'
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

// One small chart per sensor: different units never share an axis.
export function TelemetryPage({ exp }: { exp: string | null }) {
  const q = useQuery({ queryKey: ['telemetry', exp], queryFn: () => api.get<Telemetry>(paths.telemetry(exp!)), enabled: !!exp })
  const o = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<Overview>(paths.exp(exp!)), enabled: !!exp })
  if (!exp) return <NoExport />
  const tz = o.data?.unit?.timezone
  return (
    <>
      <PageHeader title="Sensors" sub="Every reading in the export, averaged into equal time buckets. Hover for a bucket's mean, low and high." />
      {q.isLoading && <Loading what="Reading telemetry" />}
      <ErrorBox error={q.error} />
      <div className="grid gap-5 lg:grid-cols-2">
        {Object.entries(q.data ?? {}).map(([sensor, s]) => {
          const [name, unit] = NAMES[sensor] ?? [sensor, '']
          return (
            <Card key={sensor} title={<>{name} <span className="font-normal text-fg-3">({unit || 'raw'}, {num(s.n)} readings)</span></>}>
              <LineChart
                height={170}
                series={[{ label: name, color: 'var(--series-1)', points: s.points.map(([t, v]) => ({ x: t * 1000, y: v })) }]}
                formatX={x => when(new Date(x).toISOString(), tz)}
                formatY={y => `${Number(y.toFixed(2))}${unit ? ` ${unit}` : ''}`}
              />
            </Card>
          )
        })}
      </div>
    </>
  )
}
