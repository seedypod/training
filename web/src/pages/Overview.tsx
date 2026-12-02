import { useQuery } from '@tanstack/react-query'
import { api, CLASSES, paths, type Attention, type Job, type OverviewMore, type PodStatus } from '../api'
import { StackedBars } from '../components/charts'
import { Card, ErrorBox, Loading, NoDataset, PageHeader, PhotosMissing, StatTile, StateChip, stateColor, Suggest, Tag } from '../components/ui'
import { day, duration, num, when } from '../lib/format'
import { href } from '../lib/router'

// Pages keep importing NoExport; it is the shared No dataset state.
export const NoExport = NoDataset

// The unit's local calendar day of a timestamp, as YYYY-MM-DD (the server buckets stills per day the same way).
const localDay = (ts: string, tz?: string) => new Date(ts).toLocaleDateString('en-CA', { timeZone: tz })
const short = (d: string) => day(`${d}T12:00:00`)

const PAGE_NAMES: Record<string, string> = { evaluate: 'Evaluation', labels: 'Labels', captures: 'Stills', telemetry: 'Sensors' }

export function OverviewPage({ exp }: { exp: string | null }) {
  const q = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<OverviewMore>(paths.exp(exp!)), enabled: !!exp })
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api.get<Job[]>('/api/jobs'), enabled: !!exp })
  if (!exp) return <NoExport />
  if (q.isLoading) return <Loading what="Reading the export" tiles={4} />
  if (q.error) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
  const o = q.data!
  const tz = o.unit?.timezone
  const labelled = Object.values(o.labels).reduce((a, b) => a + b, 0)
  const analyzers = o.manifest.analyzers ?? []
  // Evaluation lives in an evaluate run; open the newest one on this export, else Models, where one starts.
  const evalJob = (jobs.data ?? []).filter(j => j.kind === 'evaluate' && j.status === 'done' && j.params.export === exp)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  const link = (a: Attention) => a.page === 'evaluate'
    ? (evalJob ? href('jobs', { id: evalJob.id }) : href('models'))
    : href(a.page, a.params)

  // Each day's bar says what's odd about it: a gap in the stills, or one camera falling behind the other.
  const lastDay = o.perDay[o.perDay.length - 1]?.day
  const partial = lastDay !== undefined && localDay(o.window.to, tz) === lastDay
  const notes: Record<string, string[]> = {}
  for (const [a, b] of o.gaps ?? []) {
    for (const d of o.perDay.map(p => p.day).filter(d => d >= localDay(a, tz) && d <= localDay(b, tz))) {
      (notes[d] ??= []).push(`No stills for ${duration(a, b)} from ${when(a, tz)}`)
    }
  }
  for (const p of o.perDay) {
    const diff = (p.upper ?? 0) - (p.lower ?? 0)
    if (Math.abs(diff) >= 3) (notes[p.day] ??= []).push(`${diff > 0 ? 'Lower' : 'Upper'} camera took ${Math.abs(diff)} fewer`)
  }

  return (
    <>
      <PageHeader
        title={o.unit?.name ?? 'Dataset'}
        sub={<>Export {o.name} · {when(o.window.from, tz)} to {when(o.window.to, tz)} · exported {when(o.exportedAt, tz)} by core {o.core}</>}
      />
      <div className="mb-4">
        <Suggest title="Needs attention">
          {o.attention?.length
            ? (
                <ol className="divide-y divide-line">
                  {o.attention.map((a, i) => (
                    <li key={a.kind} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0">
                      <span className="w-4 font-mono text-xs text-fg-3">{i + 1}</span>
                      <Tag tone={a.tone}>{a.tone === 'bad' ? 'high' : 'check'}</Tag>
                      <div className="min-w-0 flex-1 basis-60">
                        <div className="text-[13px] font-medium">{a.title}</div>
                        <div className="text-xs text-fg-2">{a.detail}</div>
                      </div>
                      <a className="text-xs whitespace-nowrap text-link" href={link(a)}>
                        Open {a.page === 'evaluate' && !evalJob ? 'Models to evaluate' : PAGE_NAMES[a.page] ?? a.page} →
                      </a>
                    </li>
                  ))}
                </ol>
              )
            : <p className="text-[13px] text-fg-2">Nothing stands out in this export.</p>}
        </Suggest>
      </div>
      <PhotosMissing missing={o.captures - o.photos} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Stills" value={num(o.captures)} sub={`${num(o.photos)} with a photo here`} open={href('captures')} />
        <StatTile
          label="Labelled pods"
          value={num(labelled)}
          sub={['picked', 'accepted', 'corrected'].filter(k => o.labelSources[k]).map(k => `${o.labelSources[k]} ${k}`).join(' · ') || 'none yet'}
          open={href('labels')}
        />
        <StatTile label="Analyses" value={num(o.counts.analyses)} sub={`${analyzers.length} analyser versions · ${o.deviceAnalyzers.length} pod-state`} />
        <StatTile label="Sensor readings" value={num(o.counts.telemetry)} sub={`${day(o.window.from, tz)} to ${day(o.window.to, tz)}`} open={href('telemetry')} />
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Stills per day" sub="upper and lower camera" className="xl:col-span-2">
          <StackedBars
            data={o.perDay.map((d, i) => ({
              label: short(d.day),
              values: { upper: d.upper ?? 0, lower: d.lower ?? 0 },
              partial: partial && i === o.perDay.length - 1,
              note: notes[d.day]?.join(' · '),
            }))}
            keys={[{ key: 'upper', label: 'Upper camera', color: 'var(--brand)' }, { key: 'lower', label: 'Lower camera', color: 'var(--brand2)' }]}
          />
        </Card>
        <Card title="Human labels by class" actions={<a className="text-xs text-link" href={href('labels')}>Browse →</a>}>
          <LabelBars labels={o.labels} />
        </Card>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {(['upper', 'lower'] as const).map(camera => (
          <PodTable key={camera} camera={camera} pods={o.pods.filter(p => (camera === 'upper' ? p.slot <= 15 : p.slot > 15))} tz={tz} />
        ))}
      </div>
      <Card title="Analysers on the unit" sub="every version in this export, with its rows" className="mt-4" flush>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="text-left text-xs text-fg-3">
              <tr>
                <th className="px-4 py-2 font-normal">Analyser</th>
                <th className="py-2 pr-3 font-normal">Version</th>
                <th className="py-2 pr-3 text-right font-normal">Rows</th>
                <th className="py-2 pr-3 text-right font-normal">Stills</th>
                <th className="py-2 pr-4 font-normal" />
              </tr>
            </thead>
            <tbody>
              {analyzers.map((a) => {
                const old = analyzers.some(b => b.id === a.id && b.version > a.version)
                return (
                  <tr key={`${a.id}@${a.version}`} className="border-t border-line">
                    <td className="px-4 py-1.5">
                      <span className="font-mono text-xs whitespace-nowrap">{a.id}</span>
                      <span className="block text-xs text-fg-3 sm:ml-2 sm:inline">{a.label}</span>
                    </td>
                    <td className="py-1.5 pr-3 font-mono text-xs text-fg-2">v{a.version}</td>
                    <td className="tabular py-1.5 pr-3 text-right">{num(a.rows)}</td>
                    <td className="tabular py-1.5 pr-3 text-right text-fg-2">{num((a as { captures?: number }).captures)}</td>
                    <td className="py-1.5 pr-4">
                      <span className="flex flex-wrap justify-end gap-1">
                        {a.primary && <Tag tone="ok">primary</Tag>}
                        {old ? <Tag>old</Tag> : <Tag solid>on unit</Tag>}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  )
}

function LabelBars({ labels }: { labels: Record<string, number> }) {
  const known = [...CLASSES, 'seeded']
  const order = ['empty', 'seeded', ...CLASSES.slice(1)].filter(c => labels[c]).concat(Object.keys(labels).filter(c => !known.includes(c)))
  const max = Math.max(1, ...Object.values(labels))
  if (!order.length) return <p className="text-[13px] text-fg-2">Nobody has labelled a pod in this window. Label pods on the unit's Analysis screen.</p>
  return (
    <>
      <div className="space-y-2">
        {order.map(c => (
          <div key={c} className="grid grid-cols-[92px_1fr_36px] items-center gap-2">
            <StateChip state={c} sm />
            <div className="h-3.5 rounded-r-[4px] bg-app">
              <div
                className="h-full rounded-r-[4px]"
                title={`${labels[c]} ${c}`}
                style={c === 'seeded'
                  ? { width: `${(labels[c] / max) * 100}%`, boxShadow: `inset 0 0 0 1.5px ${stateColor(c)}` }
                  : { width: `${(labels[c] / max) * 100}%`, background: stateColor(c) }}
              />
            </div>
            <span className="tabular text-right text-[13px]">{labels[c]}</span>
          </div>
        ))}
      </div>
      {labels.seeded
        ? (
            <p className="mt-3 text-xs text-fg-3">
              seeded trains as empty: the model has no class for it, so training sees {(labels.empty ?? 0) + labels.seeded} empty crops.
            </p>
          )
        : null}
    </>
  )
}

function PodStatusTag({ p }: { p: PodStatus }) {
  const share = p.cover === null ? '' : `${p.cover > 0 && p.cover < 0.01 ? '<1' : Math.round(p.cover * 100)}%`
  if (!p.plant) {
    return <span className="text-xs text-fg-3">empty slot{p.cover !== null && p.cover >= 0.08 ? ` · ${share} cover` : ''}</span>
  }
  if (p.cover === null) return <Tag>no reading</Tag>
  if (p.coverState === 'growing' || p.coverState === 'ready') return <Tag tone="ok">{p.coverState} · {share} cover</Tag>
  if (p.coverState === 'sprouted') return <Tag>sprouted · {share}</Tag>
  return <Tag tone="warn">no sign yet</Tag>
}

function PodTable({ camera, pods, tz }: { camera: 'upper' | 'lower', pods: PodStatus[], tz?: string }) {
  const at = pods.find(p => p.coverAt)?.coverAt
  return (
    <Card
      title={`${camera === 'upper' ? 'Upper' : 'Lower'} camera · pods ${camera === 'upper' ? '1–15' : '16–30'}`}
      sub={at ? `status from leaf cover at ${when(at, tz)}` : 'no lit still yet'}
      flush
    >
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="text-left text-xs text-fg-3">
            <tr>
              <th className="px-4 py-2 font-normal">Pod</th>
              <th className="py-2 pr-3 font-normal">Plant</th>
              <th className="py-2 pr-3 font-normal">Sown</th>
              <th className="py-2 pr-4 font-normal">Status</th>
            </tr>
          </thead>
          <tbody>
            {pods.map(p => (
              <tr key={p.slot} className="border-t border-line">
                <td className="px-4 py-1.5">
                  <a className="font-mono text-xs text-link" href={href('pod', { slot: p.slot })}>{String(p.slot).padStart(2, '0')}</a>
                </td>
                <td className={p.plant ? 'py-1.5 pr-3' : 'py-1.5 pr-3 text-fg-3'}>{p.plant ?? '—'}</td>
                <td className="tabular py-1.5 pr-3 whitespace-nowrap text-fg-2">{p.plantedAt ? short(p.plantedAt) : '–'}</td>
                <td className="py-1.5 pr-4">
                  {p.coverStill
                    ? <a href={href('captures', { cid: p.coverStill, slot: p.slot })} className="hover:opacity-80"><PodStatusTag p={p} /></a>
                    : <PodStatusTag p={p} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}
