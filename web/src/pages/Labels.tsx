import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { api, img, paths, type LabelRow } from '../api'
import { Card, ErrorBox, Loading, PageHeader, Segmented, StateChip, Tag } from '../components/ui'
import { when } from '../lib/format'
import { href } from '../lib/router'
import { NoExport } from './Overview'

export function LabelsPage({ exp }: { exp: string | null }) {
  const q = useQuery({ queryKey: ['labels', exp], queryFn: () => api.get<LabelRow[]>(paths.labels(exp!)), enabled: !!exp })
  const [cls, setCls] = useState('all')
  const [source, setSource] = useState('all')
  const rows = useMemo(() => (q.data ?? []).filter(r => (cls === 'all' || r.label === cls) && (source === 'all' || r.source === source)).reverse(), [q.data, cls, source])
  if (!exp) return <NoExport />
  const classes = [...new Set(q.data?.map(r => r.label) ?? [])]
  const sources = [...new Set(q.data?.map(r => r.source ?? 'unknown') ?? [])]
  return (
    <>
      <PageHeader
        title="Labels"
        sub="Every pod a grower labelled on the unit, cropped exactly as training crops it. Corrected labels are the strongest signal; accepted ones may echo the model."
        actions={(
          <>
            <Segmented value={cls} onChange={setCls} options={[{ value: 'all', label: 'All' }, ...classes.map(c => ({ value: c, label: c }))]} />
            <Segmented value={source} onChange={setSource} options={[{ value: 'all', label: 'Any source' }, ...sources.map(s => ({ value: s, label: s }))]} />
          </>
        )}
      />
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} />
      <Card title={`${rows.length} labelled pods`}>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
          {rows.map(r => (
            <a key={`${r.captureId}-${r.slot}`} href={href('captures', { cid: r.captureId, slot: r.slot })} className="group rounded-ctl border border-line p-1.5 hover:border-fg-3">
              <img loading="lazy" src={img.crop(exp, r.captureId, r.slot, 200)} alt={`Pod ${r.slot}, labelled ${r.label}`} className="aspect-square w-full rounded-[6px] bg-app object-contain" />
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                <StateChip state={r.label} />
                {r.source && <Tag tone={r.source === 'corrected' ? 'ok' : undefined}>{r.source}</Tag>}
              </div>
              <div className="mt-1 text-xs text-fg-2">
                Pod {r.slot}{r.plant ? ` · ${r.plant}` : ''}{r.daysSinceSowing !== null ? ` · day ${r.daysSinceSowing}` : ''}
              </div>
              <div className="text-xs text-fg-3">{when(r.ts)}</div>
              {r.suggested && r.suggested !== r.label && <div className="text-xs text-fg-3">suggested {r.suggested} ({r.suggestedBy})</div>}
            </a>
          ))}
        </div>
      </Card>
    </>
  )
}
