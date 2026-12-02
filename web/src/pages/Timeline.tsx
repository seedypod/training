import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { type ReactNode, useMemo, useState } from 'react'
import { api, paths, type Model, type Overview } from '../api'
import { disagreement, PodLanes, type PodLane } from '../components/PodLanes'
import { readerLook, ReaderSwatch, type ModelMeta, type ReaderLook } from '../components/Readers'
import { StateLegend, type Cell } from '../components/Swimlanes'
import { Button, Card, ErrorBox, Loading, PageHeader, Segmented, Select, StateChip, Suggest } from '../components/ui'
import { day, when } from '../lib/format'
import { go, href } from '../lib/router'
import { gapsOf, useTimeline } from '../lib/timeline'
import { NoExport } from './Overview'

const SPARSE = new Set(['label', 'verified'])
const pad = (slot: number) => String(slot).padStart(2, '0')

function lastCall(cells: Cell[] | undefined): number {
  if (!cells) return -1
  for (let i = cells.length - 1; i >= 0; i--) if (cells[i]) return i
  return -1
}

// The whole tower through one reader's eyes: a lane per pod, human labels dotted on top. Optionally against a second
// reader, to see where two models (or a model and the unit) part ways.
export function TimelinePage({ exp }: { exp: string | null }) {
  const tl = useTimeline(exp)
  const o = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<Overview>(paths.exp(exp!)), enabled: !!exp })
  const models = useQuery({ queryKey: ['models'], queryFn: () => api.get<Model[]>('/api/models') })
  const [reader, setReader] = useState<string | null>(null)
  const [versus, setVersus] = useState('')
  const [which, setWhich] = useState<'planted' | 'all'>('planted')
  const [sortBy, setSort] = useState<'slot' | 'sown' | 'disagree' | null>(null)
  const [sheet, setSheet] = useState<PodLane | null>(null)

  const readers = tl.data?.readers ?? []
  const shown = new Set(readers.map(r => r.key))
  // Reader colours follow the models the timeline shows: the newest of them is cream.
  const meta: Record<string, ModelMeta> = Object.fromEntries((models.data ?? []).filter(m => shown.has(`model:${m.id}`)).map(m => [m.id, m]))
  const unit = readers.flatMap(r => r.revisions ?? [])
  const look = (key: string): ReaderLook => readerLook(key, meta, readers.find(r => r.key === key)?.label, unit)
  const newest = Object.keys(meta).sort((x, y) => (meta[y].trainedAt ?? '').localeCompare(meta[x].trainedAt ?? ''))[0]
  const key = reader ?? (newest ? `model:${newest}` : readers.find(r => !SPARSE.has(r.key))?.key) ?? 'rules'
  const vs = versus && versus !== key && !SPARSE.has(key) && shown.has(versus) ? versus : ''
  const pods = new Map((o.data?.pods ?? []).map(p => [p.slot, p]))
  const planted = (o.data?.pods ?? []).filter(p => p.plant).length

  // Slot unless comparing, where the pods the two readers disagree on most come first.
  const sort = sortBy === 'disagree' && !vs ? 'slot' : sortBy ?? (vs ? 'disagree' : 'slot')

  const lanes = useMemo<PodLane[]>(() => {
    if (!tl.data) return []
    const built = Array.from({ length: 30 }, (_, i) => i + 1)
      .filter(slot => which === 'all' || pods.get(slot)?.plant)
      .filter(slot => tl.data.slots[String(slot)])
      .map((slot) => {
        const camera = slot <= 15 ? 'upper' : 'lower'
        const cam = tl.data.cameras[camera]
        const rows = tl.data.slots[String(slot)]
        const rings = tl.data.seeded?.[String(slot)]?.label
        return {
          key: String(slot),
          slot,
          label: pad(slot),
          sub: pods.get(slot)?.plant ?? (which === 'all' ? 'empty pod' : undefined),
          camera,
          ts: cam.ts.map(Date.parse),
          ids: cam.ids,
          cells: rows[key],
          versus: vs ? rows[vs] : undefined,
          marks: SPARSE.has(key) ? undefined : rows.label,
          gaps: gapsOf(tl.data, slot),
          sparse: SPARSE.has(key),
          ringed: rings && (key === 'label' || !SPARSE.has(key)) ? cam.ids.map((_, i) => rings.includes(i)) : undefined,
        }
      })
    // Within each camera, so the dividers stay: unsown pods and pods with no shared calls last.
    const rank = (l: PodLane) => {
      if (sort === 'sown') return Date.parse(pods.get(l.slot)?.plantedAt ?? '') || Infinity
      if (sort !== 'disagree' || !l.versus) return 0
      const s = disagreement(l.cells, l.versus)
      return s.both ? -s.diff / s.both : Infinity
    }
    return built.sort((x, y) => (x.camera === y.camera ? rank(x) - rank(y) || x.slot - y.slot : x.slot - y.slot))
  }, [tl.data, key, vs, which, o.data, sort])

  const total = useMemo(() => lanes.reduce((acc, l) => {
    if (!l.versus) return acc
    const s = disagreement(l.cells, l.versus)
    return { both: acc.both + s.both, diff: acc.diff + s.diff }
  }, { both: 0, diff: 0 }), [lanes])

  if (!exp) return <NoExport />
  const tz = o.data?.unit?.timezone
  const a = look(key)
  const b = vs ? look(vs) : undefined
  const dense = readers.filter(r => !SPARSE.has(r.key) && r.key !== key)
  const sentence = b && total.both
    ? `${a.short[0].toUpperCase()}${a.short.slice(1)} and ${b.short} disagree on ${Math.round((total.diff / total.both) * 100)}% of ${which === 'planted' ? 'planted-pod' : 'all-pod'} stills`
    : null

  return (
    <>
      <PageHeader
        title="Timeline"
        sub="Every pod over the export, as one classifier saw it. Where a lane changes colour is where the reader thinks the pod moved on. Dots are human labels."
        actions={tl.data && (
          <>
            <span className="inline-flex items-center gap-2">
              <ReaderSwatch look={a} />
              <Select value={key} onChange={setReader} options={readers.map(r => ({ value: r.key, label: look(r.key).name }))} />
            </span>
            <Segmented
              label="Pods"
              value={which}
              onChange={setWhich}
              options={[{ value: 'planted', label: 'Planted', count: planted }, { value: 'all', label: 'All', count: 30 }]}
            />
            <span className="inline-flex items-center gap-2 text-xs text-fg-3">
              Sort
              <Segmented
                label="Sort"
                value={sort}
                onChange={setSort}
                options={[
                  { value: 'slot', label: 'Slot' },
                  { value: 'sown', label: 'Sowing date' },
                  ...(vs ? [{ value: 'disagree' as const, label: 'Disagreement' }] : []),
                ]}
              />
            </span>
          </>
        )}
      />
      {tl.isLoading && <Loading what="Running the local models over every still (first time only, about 10 s)" />}
      <ErrorBox error={tl.error} />
      {tl.data && (
        <div className="space-y-4">
          {!SPARSE.has(key) && dense.length > 0 && (
            <Suggest title="Compare two readers">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <span className="inline-flex flex-wrap items-center gap-2 text-[13px] whitespace-nowrap text-fg-2">
                  Compare
                  <span className="inline-flex items-center gap-1.5 text-fg">
                    <ReaderSwatch look={a} />
                    {a.name}
                  </span>
                  with
                  <span className="inline-flex items-center gap-1.5">
                    {b && <ReaderSwatch look={b} />}
                    <Select value={vs} onChange={setVersus} options={[{ value: '', label: 'No comparison' }, ...dense.map(r => ({ value: r.key, label: look(r.key).name }))]} />
                  </span>
                </span>
                {sentence && <span className="text-[13px] font-medium">{sentence}.</span>}
              </div>
              {b && <p className="mt-2 text-xs text-fg-3">The bar is {a.name}'s call, hatched where it was less sure; the thin strip under each lane is {b.name}'s. A tick above the lane marks every stretch where the two disagree.</p>}
            </Suggest>
          )}
          <Card>
            <StateLegend sparse={!SPARSE.has(key)} seeded={!!tl.data.seeded && (key === 'label' || !SPARSE.has(key))} />
            <PodLanes
              lanes={lanes}
              classes={tl.data.classes}
              a={a}
              b={b}
              formatT={t => when(new Date(t).toISOString(), tz)}
              onPick={(lane, i) => go('captures', { cid: lane.ids[i], slot: lane.key })}
              onLane={setSheet}
            />
          </Card>
        </div>
      )}
      {sheet && <PodSheet lane={sheet} a={a} b={b} classes={tl.data?.classes ?? []} plantedAt={pods.get(sheet.slot)?.plantedAt ?? null} tz={tz} onClose={() => setSheet(null)} />}
    </>
  )
}

// A phone has no hover: a tapped lane opens the pod's latest calls and the ways out.
function PodSheet({ lane, a, b, classes, plantedAt, tz, onClose }: {
  lane: PodLane
  a: ReaderLook
  b?: ReaderLook
  classes: string[]
  plantedAt: string | null
  tz?: string
  onClose: () => void
}) {
  const ia = lastCall(lane.cells)
  const ib = lastCall(lane.versus)
  const im = lastCall(lane.marks)
  const s = lane.versus ? disagreement(lane.cells, lane.versus) : null
  const age = plantedAt ? Math.floor((Date.now() - Date.parse(plantedAt)) / 86400_000) : null
  const row = (label: ReactNode, cell: Cell | undefined, i: number) => (
    <div className="flex items-center justify-between gap-3 border-t border-line py-2">
      <span className="inline-flex items-center gap-2 text-fg-2">{label}</span>
      <span className="flex items-center gap-2">
        {cell ? <StateChip state={classes[cell[0]]} conf={cell[1]} /> : <span className="text-fg-3">no call</span>}
        {i >= 0 && <span className="text-xs text-fg-3">{when(new Date(lane.ts[i]).toISOString(), tz)}</span>}
      </span>
    </div>
  )
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={`Pod ${lane.slot}`}>
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="absolute inset-x-0 bottom-0 max-h-[85vh] overflow-y-auto rounded-t-[14px] border-t border-line bg-surface px-4 pt-3 pb-6 text-[13px]">
        <div className="mb-2 flex items-center justify-between">
          <div>
            <div className="font-semibold"><span className="font-mono">{lane.label}</span> {lane.sub ?? 'empty pod'}</div>
            <div className="text-xs text-fg-3">{lane.camera} camera{plantedAt ? ` · sown ${day(plantedAt, plantedAt.length === 10 ? 'UTC' : tz)} · day ${age}` : ' · not planted'}</div>
          </div>
          <button type="button" aria-label="Close" onClick={onClose}><X className="size-5 text-fg-2" /></button>
        </div>
        {row(<><ReaderSwatch look={a} />{a.name}</>, ia >= 0 ? lane.cells[ia] : null, ia)}
        {b && row(<><ReaderSwatch look={b} />{b.name}</>, ib >= 0 ? lane.versus![ib] : null, ib)}
        {lane.marks && row('Last human label', im >= 0 ? lane.marks[im] : null, im)}
        {s && (
          <div className="flex items-center justify-between gap-3 border-t border-line py-2">
            <span className="text-fg-2">Disagree</span>
            <span className="tabular font-semibold">{s.both ? `${Math.round((s.diff / s.both) * 100)}% of ${s.both} stills` : '–'}</span>
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          {ia >= 0 && <a href={href('captures', { cid: lane.ids[ia], slot: lane.slot })}><Button small>Open the latest still</Button></a>}
          <a href={href('pod', { slot: lane.slot })}><Button small variant="pri">Open pod {lane.slot} over time →</Button></a>
        </div>
      </div>
    </div>
  )
}
