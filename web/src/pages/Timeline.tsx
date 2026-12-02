import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { api, paths, type Overview } from '../api'
import { StateLegend, Swimlanes, type Lane } from '../components/Swimlanes'
import { Card, ErrorBox, Loading, PageHeader, Segmented, Select } from '../components/ui'
import { when } from '../lib/format'
import { go } from '../lib/router'
import { gapsOf, useTimeline } from '../lib/timeline'
import { NoExport } from './Overview'

// The whole tower through one reader's eyes: a lane per pod, human labels dotted on top.
export function TimelinePage({ exp }: { exp: string | null }) {
  const tl = useTimeline(exp)
  const o = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<Overview>(paths.exp(exp!)), enabled: !!exp })
  const [reader, setReader] = useState<string | null>(null)
  const [which, setWhich] = useState<'planted' | 'all'>('planted')
  const key = reader ?? tl.data?.readers.find(r => r.key.startsWith('model:'))?.key ?? tl.data?.readers[1]?.key ?? 'rules'
  const plants = new Map((o.data?.pods ?? []).map(p => [p.slot, p.plant]))
  const lanes = useMemo<Lane[]>(() => {
    if (!tl.data) return []
    return Array.from({ length: 30 }, (_, i) => i + 1)
      .filter(slot => which === 'all' || plants.get(slot))
      .map((slot) => {
        const cam = tl.data.cameras[slot <= 15 ? 'upper' : 'lower']
        const rows = tl.data.slots[String(slot)]
        return {
          key: String(slot),
          label: String(slot),
          sub: plants.get(slot) ?? undefined,
          ts: cam.ts.map(Date.parse),
          ids: cam.ids,
          cells: rows[key],
          marks: key === 'label' || key === 'verified' ? undefined : rows.label,
          gaps: gapsOf(tl.data, slot),
          sparse: key === 'label' || key === 'verified',
        }
      })
  }, [tl.data, key, which, o.data])
  if (!exp) return <NoExport />
  const tz = o.data?.unit?.timezone
  return (
    <>
      <PageHeader
        title="Timeline"
        sub="Every pod over the export, as one classifier saw it. Switch the reader to compare: where lanes change colour is where it thinks a pod moved on. Dots are human labels."
        actions={tl.data && (
          <>
            <Select value={key} onChange={setReader} options={tl.data.readers.map(r => ({ value: r.key, label: r.label }))} />
            <Segmented value={which} onChange={setWhich} options={[{ value: 'planted', label: 'Planted pods' }, { value: 'all', label: 'All 30' }]} />
          </>
        )}
      />
      {tl.isLoading && <Loading what="Running the local models over every still (first time only, about 10 s)" />}
      <ErrorBox error={tl.error} />
      {tl.data && (
        <Card>
          <StateLegend />
          <Swimlanes
            lanes={lanes}
            classes={tl.data.classes}
            tooltip="lane"
            formatT={t => when(new Date(t).toISOString(), tz)}
            onPick={(lane, i) => go('captures', { cid: lane.ids[i], slot: lane.key })}
          />
        </Card>
      )}
    </>
  )
}
