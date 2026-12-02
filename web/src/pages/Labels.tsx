import { useQuery } from '@tanstack/react-query'
import { Download, Flag } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { api, CLASSES, img, paths, type LabelRowMore, type Overview } from '../api'
import { Button, Card, Check, cx, Empty, ErrorBox, Loading, PageHeader, Segmented, Select, StateChip, Suggest, Tag } from '../components/ui'
import { num, when } from '../lib/format'
import { href, useRoute } from '../lib/router'
import { NoExport } from './Overview'

type Sort = 'newest' | 'oldest' | 'pod' | 'age'

const SOURCES: [string, string][] = [
  ['corrected', 'the grower changed the unit\'s suggestion: the strongest signal'],
  ['picked', 'chosen by hand, no suggestion taken'],
  ['accepted', 'the suggestion as offered: may echo the model'],
]

const key = (r: { captureId: string, slot: number }) => `${r.captureId}:${r.slot}`

// Flags live in this browser only: labels are edited on the unit, so a flag just builds a list to take there.
function useFlags(exp: string | null): [Set<string>, (k: string) => void, () => void] {
  const store = `research.flags.${exp}`
  const [flags, setFlags] = useState<Set<string>>(new Set())
  useEffect(() => {
    try {
      setFlags(new Set(JSON.parse(localStorage.getItem(store) ?? '[]') as string[]))
    }
    catch {
      setFlags(new Set())
    }
  }, [store])
  const save = (next: Set<string>) => {
    setFlags(next)
    try {
      localStorage.setItem(store, JSON.stringify([...next]))
    }
    catch { /* private window: the list lasts this visit */ }
  }
  const toggle = (k: string) => {
    const next = new Set(flags)
    if (next.has(k)) next.delete(k)
    else next.add(k)
    save(next)
  }
  return [flags, toggle, () => save(new Set())]
}

const CSV_COLUMNS = ['captureId', 'ts', 'camera', 'slot', 'plant', 'label', 'source', 'suggested', 'suggestedBy', 'daysSinceSowing', 'sowingConflict'] as const

function downloadCsv(rows: LabelRowMore[], name: string) {
  const cell = (v: unknown) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))
  const text = [CSV_COLUMNS.join(','), ...rows.map(r => CSV_COLUMNS.map(c => cell(r[c])).join(','))].join('\n') + '\n'
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
  a.download = name
  a.click()
  URL.revokeObjectURL(a.href)
}

export function LabelsPage({ exp }: { exp: string | null }) {
  const q = useQuery({ queryKey: ['labels', exp], queryFn: () => api.get<LabelRowMore[]>(paths.labels(exp!)), enabled: !!exp })
  const overview = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<Overview>(paths.exp(exp!)), enabled: !!exp })
  const { params } = useRoute()
  const [cls, setCls] = useState(params.get('cls') ?? 'all')
  const [source, setSource] = useState(params.get('source') ?? 'all')
  const [differed, setDiffered] = useState(false)
  const [conflict, setConflict] = useState(params.get('conflict') === '1')
  const [sort, setSort] = useState<Sort>('newest')
  const [flags, toggleFlag, clearFlags] = useFlags(exp)
  const all = q.data ?? []
  const tz = overview.data?.unit?.timezone
  const differs = (r: LabelRowMore) => !!r.suggested && r.suggested !== r.label
  const rows = useMemo(() => {
    const out = all.filter(r => (cls === 'all' || r.label === cls) && (source === 'all' || (r.source ?? 'unknown') === source)
      && (!differed || differs(r)) && (!conflict || r.sowingConflict))
    const by: Record<Sort, (a: LabelRowMore, b: LabelRowMore) => number> = {
      newest: (a, b) => b.ts.localeCompare(a.ts),
      oldest: (a, b) => a.ts.localeCompare(b.ts),
      pod: (a, b) => a.slot - b.slot || a.ts.localeCompare(b.ts),
      age: (a, b) => (a.daysSinceSowing ?? -1) - (b.daysSinceSowing ?? -1) || a.ts.localeCompare(b.ts),
    }
    return out.sort(by[sort])
  }, [all, cls, source, differed, conflict, sort])
  if (!exp) return <NoExport />

  // Counts for each control are within the other filters, so a segment says what clicking it would show.
  const within = (r: LabelRowMore, skip: 'cls' | 'source') =>
    (skip === 'cls' || cls === 'all' || r.label === cls) && (skip === 'source' || source === 'all' || (r.source ?? 'unknown') === source)
  const present = new Set(all.map(r => r.label))
  const classes = ['empty', 'seeded', ...CLASSES.slice(1)].filter(c => present.has(c)).concat([...present].filter(c => c !== 'seeded' && !(CLASSES as readonly string[]).includes(c)))
  const sources = ['corrected', 'picked', 'accepted'].filter(s => all.some(r => r.source === s)).concat([...new Set(all.map(r => r.source ?? 'unknown'))].filter(s => !['corrected', 'picked', 'accepted'].includes(s)))
  const flagged = all.filter(r => flags.has(key(r)))
  const conflicts = all.filter(r => r.sowingConflict).length

  return (
    <>
      <PageHeader title="Labels" sub="Every pod a grower labelled on the unit, cropped exactly as training crops it." />
      <Card className="mb-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Segmented
            label="Class"
            value={cls}
            onChange={setCls}
            options={[{ value: 'all', label: 'All', count: all.filter(r => within(r, 'cls')).length },
              ...classes.map(c => ({ value: c, label: c, count: all.filter(r => r.label === c && within(r, 'cls')).length }))]}
          />
          <Segmented
            label="Source"
            value={source}
            onChange={setSource}
            options={[{ value: 'all', label: 'Any source', count: all.filter(r => within(r, 'source')).length },
              ...sources.map(s => ({ value: s, label: s, count: all.filter(r => (r.source ?? 'unknown') === s && within(r, 'source')).length }))]}
          />
          <Check checked={differed} onChange={setDiffered}>
            Only where the suggestion differed
            <Tag>{all.filter(differs).length}</Tag>
          </Check>
          {conflicts > 0 && (
            <Check checked={conflict} onChange={setConflict}>
              Contradicts sowing
              <Tag tone="warn">{conflicts}</Tag>
            </Check>
          )}
          <span className="flex-1" />
          <div className="w-48">
            <Select
              value={sort}
              onChange={v => setSort(v as Sort)}
              options={[{ value: 'newest', label: 'Newest first' }, { value: 'oldest', label: 'Oldest first' }, { value: 'pod', label: 'By pod, then time' }, { value: 'age', label: 'By days since sowing' }]}
            />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-3">
          {SOURCES.map(([s, what]) => (
            <span key={s} className="inline-flex items-center gap-1.5">
              <Tag tone={s === 'corrected' ? 'ok' : undefined}>{s}</Tag>
              {what}
            </span>
          ))}
        </div>
      </Card>
      <div className="mb-4">
        <Suggest title="Flag labels to fix">
          <div className="flex flex-wrap items-center gap-3 text-[13px]">
            <span>
              <span className="font-semibold">{flagged.length}</span>
              {' '}
              {flagged.length === 1 ? 'label' : 'labels'} flagged
              <span className="text-fg-2"> · labels are edited on the unit; flagging builds a list</span>
            </span>
            <span className="flex-1" />
            {flagged.length > 0 && <Button small variant="ghost" onClick={clearFlags}>Clear</Button>}
            <Button small icon={<Download />} disabled={!flagged.length} onClick={() => downloadCsv(flagged, `${exp}-flagged.csv`)}>Export flagged.csv</Button>
          </div>
        </Suggest>
      </div>
      {q.isLoading && <Loading what="Reading labels" tiles={8} />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.isSuccess && !all.length && <Empty>Nobody has labelled a pod in this export. Label pods on the unit's Analysis screen.</Empty>}
      {q.isSuccess && all.length > 0 && (
        <Card title={`${num(rows.length)} labelled pods`} sub={rows.length < all.length ? `of ${num(all.length)}` : undefined}>
          {!rows.length && <p className="text-[13px] text-fg-2">No labels match these filters.</p>}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(164px,1fr))] gap-3">
            {rows.map((r) => {
              const k = key(r)
              const on = flags.has(k)
              return (
                <div key={k} className={cx('relative rounded-ctl border bg-surface p-1.5', r.source === 'corrected' ? 'border-ok/60' : 'border-line', r.sowingConflict && 'bg-warnbg')}>
                  <a href={href('captures', { cid: r.captureId, slot: r.slot })} className="block hover:opacity-90">
                    <img loading="lazy" src={img.crop(exp, r.captureId, r.slot, 200)} alt={`Pod ${r.slot}, labelled ${r.label}`} className="aspect-square w-full rounded-[6px] bg-app object-contain" />
                  </a>
                  <button
                    type="button"
                    aria-pressed={on}
                    title={on ? 'Unflag' : 'Flag this label to fix on the unit'}
                    onClick={() => toggleFlag(k)}
                    className={cx('absolute top-3 right-3 grid size-7 place-items-center rounded-ctl border', on ? 'border-transparent bg-warn text-brandink' : 'border-line-2 bg-[rgba(17,16,12,.72)] text-[#efe8da] hover:bg-[rgba(17,16,12,.9)]')}
                  >
                    <Flag className="size-3.5" />
                  </button>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    <StateChip state={r.label} sm />
                    {r.source && <Tag tone={r.source === 'corrected' ? 'ok' : undefined}>{r.source}</Tag>}
                  </div>
                  <div className="mt-1 truncate text-xs">
                    <span className="font-mono">{String(r.slot).padStart(2, '0')}</span>
                    <span className="text-fg-2">{r.plant ? ` · ${r.plant}` : ' · not planted'}</span>
                  </div>
                  <div className="text-xs text-fg-3">
                    {r.daysSinceSowing !== null ? `day ${r.daysSinceSowing} · ` : ''}
                    {when(r.ts, tz)}
                  </div>
                  {differs(r) && <div className="text-xs text-fg-3">suggested {r.suggested}{r.suggestedBy ? ` (${r.suggestedBy})` : ''}</div>}
                  {r.sowingConflict && <div className="mt-0.5 text-xs text-warn">⚑ {r.sowingConflict}</div>}
                </div>
              )
            })}
          </div>
        </Card>
      )}
    </>
  )
}
