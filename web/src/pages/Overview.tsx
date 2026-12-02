import { useQuery } from '@tanstack/react-query'
import { api, CLASSES, paths, type Overview } from '../api'
import { StackedBars } from '../components/charts'
import { Card, Empty, ErrorBox, Loading, PageHeader, Stat, StateChip, Tag } from '../components/ui'
import { day, num, when } from '../lib/format'
import { href } from '../lib/router'

export function NoExport() {
  return <Empty>No dataset yet. <a className="text-link" href={href('sync')}>Sync from the unit</a> to pull its photos and an export.</Empty>
}

export function OverviewPage({ exp }: { exp: string | null }) {
  const q = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<Overview>(paths.exp(exp!)), enabled: !!exp })
  if (!exp) return <NoExport />
  if (q.isLoading) return <Loading what="Reading the export" />
  if (q.error) return <ErrorBox error={q.error} />
  const o = q.data!
  const tz = o.unit?.timezone
  const labelled = Object.values(o.labels).reduce((a, b) => a + b, 0)
  const labelOrder = [...CLASSES, 'seeded'].filter(c => o.labels[c]).concat(Object.keys(o.labels).filter(c => ![...CLASSES, 'seeded'].includes(c)))
  return (
    <>
      <PageHeader
        title={o.unit?.name ?? 'Dataset'}
        sub={<>Export {o.name} · {when(o.window.from, tz)} to {when(o.window.to, tz)} · exported {when(o.exportedAt, tz)} by core {o.core}</>}
      />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Stills" value={num(o.captures)} sub={`${num(o.photos)} with a photo here`} />
        <Stat label="Labelled pods" value={num(labelled)} sub={Object.entries(o.labelSources).map(([k, v]) => `${v} ${k}`).join(' · ')} />
        <Stat label="Analyses" value={num(o.counts.analyses)} sub={`${o.deviceAnalyzers.length} pod-state analysers`} />
        <Stat label="Sensor readings" value={num(o.counts.telemetry)} />
      </div>
      {o.photos < o.captures && (
        <div className="mb-5 rounded-ctl border border-warn/40 px-3 py-2 text-sm text-warn">
          {o.captures - o.photos} stills have no photo here. <a className="underline" href={href('sync')}>Sync</a> copies them off the unit.
        </div>
      )}
      <div className="grid gap-5 xl:grid-cols-3">
        <Card title="Stills per day" className="xl:col-span-2">
          <StackedBars
            data={o.perDay.map(d => ({ label: day(`${d.day}T12:00:00`), values: { upper: d.upper ?? 0, lower: d.lower ?? 0 } }))}
            keys={[{ key: 'upper', label: 'Upper camera', color: 'var(--series-1)' }, { key: 'lower', label: 'Lower camera', color: 'var(--series-2)' }]}
          />
        </Card>
        <Card title="Human labels" actions={<a className="text-xs text-link" href={href('labels')}>Browse →</a>}>
          {labelled === 0
            ? <p className="text-sm text-fg-2">Nobody has labelled a pod in this window. Label pods on the unit's Analysis screen.</p>
            : (
                <table className="w-full text-sm">
                  <tbody>
                    {labelOrder.map(c => (
                      <tr key={c} className="border-b border-line last:border-0">
                        <td className="py-1.5"><StateChip state={c} /></td>
                        <td className="tabular py-1.5 text-right">{o.labels[c]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
          {o.labels.seeded ? <p className="mt-2 text-xs text-fg-3">seeded trains as empty: the model has no class for it.</p> : null}
        </Card>
        <Card title="Pods" className="xl:col-span-2">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-fg-3">
                <tr>
                  <th className="py-1 pr-3 font-normal">Pod</th>
                  <th className="py-1 pr-3 font-normal">Plant</th>
                  <th className="py-1 pr-3 font-normal">Sown</th>
                  <th className="py-1 pr-3 font-normal">Status</th>
                </tr>
              </thead>
              <tbody>
                {o.pods.filter(p => p.plant).map(p => (
                  <tr key={p.slot} className="border-t border-line">
                    <td className="py-1.5 pr-3"><a className="text-link" href={href('pod', { slot: p.slot })}>{p.slot}</a></td>
                    <td className="py-1.5 pr-3">{p.plant}</td>
                    <td className="tabular py-1.5 pr-3 text-fg-2">{p.plantedAt ?? '–'}</td>
                    <td className="py-1.5 pr-3"><Tag>{p.status ?? '–'}</Tag></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <Card title="Analysers on the unit">
          <ul className="space-y-2 text-sm">
            {(o.manifest.analyzers ?? []).map(a => (
              <li key={`${a.id}@${a.version}`} className="flex items-center justify-between gap-2">
                <span>
                  {a.id}
                  <span className="text-fg-3">@{a.version}</span>
                  {a.primary && <Tag tone="ok">primary</Tag>}
                </span>
                <span className="tabular text-fg-2">{num(a.rows)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  )
}
