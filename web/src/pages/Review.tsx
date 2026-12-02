import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { api, img } from '../api'
import { Button, Card, Empty, ErrorBox, Loading, PageHeader, Segmented, Select, StateChip, Tag, cx } from '../components/ui'
import { when } from '../lib/format'
import { href } from '../lib/router'
import { NoExport } from './Overview'

// Verify a labeller's proposals in bulk. Select tiles (click, shift-click for a run, or all on the page), then
// A accepts what was proposed, 1-6 sets a label, X says nobody can tell. Decisions are kept on this machine.

const LABELS = ['empty', 'seeded', 'sprouted', 'growing', 'ready', 'unhealthy'] as const
const PAGE = 96

type Labeller = { name: string, candidates: number, reviewed: number }
type Row = {
  captureId: string
  slot: number
  ts: string
  camera: string
  plant: string | null
  proposed: string
  confidence: number | null
  note: string | null
  other: { label: string, confidence: number | null } | null
  review: { decision: string, label: string | null } | null
  unit: string | null
}
type Queue = { total: number, counts: Record<string, number>, rows: Row[] }
type Decision = { captureId: string, slot: number, decision: 'accepted' | 'corrected' | 'unclear', label: string | null, labeller: string }

const key = (r: { captureId: string, slot: number }) => `${r.captureId}#${r.slot}`

export function ReviewPage({ exp }: { exp: string | null }) {
  const qc = useQueryClient()
  const sets = useQuery({ queryKey: ['labellers'], queryFn: () => api.get<Labeller[]>('/api/labels/labellers') })
  const [labeller, setLabeller] = useState<string | null>(null)
  const [status, setStatus] = useState<'pending' | 'reviewed' | 'all'>('pending')
  const [proposed, setProposed] = useState('')
  const [offset, setOffset] = useState(0)
  // A second labeller (a stronger model that rechecked the unsure crops) to review against.
  const [against, setAgainst] = useState('')
  const [agreement, setAgreement] = useState<'all' | 'disagree' | 'agree' | 'single'>('all')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<number | null>(null)
  const name = labeller ?? sets.data?.[0]?.name ?? null
  const params = new URLSearchParams({ labeller: name ?? '', status, label: proposed, offset: String(offset), limit: String(PAGE), against, agreement: against ? agreement : 'all' })
  const q = useQuery({
    queryKey: ['review', exp, name, status, proposed, offset, against, agreement],
    queryFn: () => api.get<Queue>(`/api/exports/${encodeURIComponent(exp!)}/review?${params}`),
    enabled: !!exp && !!name,
  })
  useEffect(() => {
    setOffset(0)
    setPicked(new Set())
  }, [name, status, proposed, against, agreement])
  const rows = useMemo(() => q.data?.rows ?? [], [q.data])
  const save = useMutation({
    mutationFn: (items: Decision[]) => api.post<{ saved: number }>('/api/labels/reviews', { items }),
    onSuccess: () => {
      setPicked(new Set())
      void qc.invalidateQueries({ queryKey: ['review'] })
      void qc.invalidateQueries({ queryKey: ['labellers'] })
      void qc.invalidateQueries({ queryKey: ['timeline'] })
    },
  })

  const chosen = rows.filter(r => picked.has(key(r)))
  // Every pending crop both labellers called the same, across all pages: accept them in one go.
  const acceptAgreed = useMutation({
    mutationFn: async () => {
      const all = new URLSearchParams({ labeller: name!, status: 'pending', label: proposed, limit: '5000', against, agreement: 'agree' })
      const agreed = await api.get<Queue>(`/api/exports/${encodeURIComponent(exp!)}/review?${all}`)
      return api.post<{ saved: number }>('/api/labels/reviews', {
        items: agreed.rows.map(r => r.proposed === 'unclear'
          ? { captureId: r.captureId, slot: r.slot, decision: 'unclear', label: null, labeller: `${name}+${against}` }
          : { captureId: r.captureId, slot: r.slot, decision: 'accepted', label: r.proposed, labeller: `${name}+${against}` }),
      })
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['review'] })
      void qc.invalidateQueries({ queryKey: ['labellers'] })
    },
  })
  const decide = (label: string | null, accept = false, second = false) => {
    if (!chosen.length || !name) return
    save.mutate(chosen.map((r) => {
      if (second && r.other) {
        return r.other.label === 'unclear'
          ? { captureId: r.captureId, slot: r.slot, decision: 'unclear', label: null, labeller: against }
          : { captureId: r.captureId, slot: r.slot, decision: r.other.label === r.proposed ? 'accepted' : 'corrected', label: r.other.label, labeller: against }
      }
      if (accept) {
        return r.proposed === 'unclear'
          ? { captureId: r.captureId, slot: r.slot, decision: 'unclear', label: null, labeller: name }
          : { captureId: r.captureId, slot: r.slot, decision: 'accepted', label: r.proposed, labeller: name }
      }
      if (label === null) return { captureId: r.captureId, slot: r.slot, decision: 'unclear', label: null, labeller: name }
      return { captureId: r.captureId, slot: r.slot, decision: label === r.proposed ? 'accepted' : 'corrected', label, labeller: name }
    }))
  }

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.metaKey || e.ctrlKey) return
      const k = e.key.toLowerCase()
      if (k === 'a') decide(null, true)
      else if (k === 'b' && against) decide(null, false, true)
      else if (k === 'x') decide(null)
      else if (k >= '1' && k <= '6') decide(LABELS[Number(k) - 1])
      else if (k === 'escape') setPicked(new Set())
      else if (k === 's' && e.shiftKey === false) setPicked(new Set(rows.map(key)))
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  })

  const click = (i: number, shift: boolean) => {
    const next = new Set(picked)
    if (shift && anchor !== null) {
      const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)]
      rows.slice(a, b + 1).forEach(r => next.add(key(r)))
    }
    else {
      const k = key(rows[i])
      if (next.has(k)) next.delete(k)
      else next.add(k)
      setAnchor(i)
    }
    setPicked(next)
  }

  if (!exp) return <NoExport />
  const set = sets.data?.find(s => s.name === name)
  return (
    <>
      <PageHeader
        title="Review labels"
        sub="Check a labeller's proposals in bulk before they train anything. Verified labels stay on this machine and train like the unit's own; the unit only ever gets the model."
        actions={sets.data?.length
          ? (
              <>
                <Select value={name ?? ''} onChange={setLabeller} options={sets.data.map(s => ({ value: s.name, label: `${s.name} (${s.reviewed}/${s.candidates})` }))} />
                <Segmented value={status} onChange={setStatus} options={[{ value: 'pending', label: 'To review' }, { value: 'reviewed', label: 'Reviewed' }, { value: 'all', label: 'All' }]} />
                <Select
                  value={against}
                  onChange={setAgainst}
                  options={[{ value: '', label: 'No second opinion' }, ...sets.data.filter(s => s.name !== name).map(s => ({ value: s.name, label: `vs ${s.name}` }))]}
                />
                {against && (
                  <Segmented
                    value={agreement}
                    onChange={setAgreement}
                    options={[{ value: 'disagree', label: 'Disagree' }, { value: 'agree', label: 'Agree' }, { value: 'single', label: 'Only first' }, { value: 'all', label: 'All' }]}
                  />
                )}
              </>
            )
          : null}
      />
      <ErrorBox error={sets.error ?? q.error ?? save.error ?? acceptAgreed.error} />
      {against && agreement === 'agree' && status === 'pending' && !!q.data?.total && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-ctl border border-line-2 px-3 py-2 text-sm">
          <span className="text-fg-2">Both labellers agree on {q.data.total}. Look through a page or two first; agreement isn't proof.</span>
          <Button
            small
            variant="primary"
            disabled={acceptAgreed.isPending}
            onClick={() => window.confirm(`Accept all ${q.data!.total} crops where ${name} and ${against} agree?`) && acceptAgreed.mutate()}
          >
            {acceptAgreed.isPending ? 'Accepting…' : `Accept all ${q.data.total} agreed`}
          </Button>
        </div>
      )}
      {sets.data?.length === 0 && (
        <Empty>
          No labeller has proposed anything yet. Make contact sheets with
          {' '}
          <code>python -m research.sheets --export {exp} --out data/sheets/pilot</code>
          , have a model (or a person) label them per the sheets' INSTRUCTIONS.md, then
          {' '}
          <code>python -m research.labels import --labeller NAME --sheets data/sheets/pilot answers.jsonl</code>
          .
        </Empty>
      )}
      {set && (
        <div className="mb-4">
          <div className="mb-1 flex justify-between text-xs text-fg-2">
            <span>{set.reviewed} of {set.candidates} reviewed</span>
            <span className="tabular">{Math.round((set.reviewed / Math.max(1, set.candidates)) * 100)} %</span>
          </div>
          <div className="h-1.5 rounded-full bg-active"><div className="h-1.5 rounded-full bg-ok" style={{ width: `${(set.reviewed / Math.max(1, set.candidates)) * 100}%` }} /></div>
        </div>
      )}
      {q.data && (
        <Card
          title={`${q.data.total} ${status === 'pending' ? 'to review' : status === 'reviewed' ? 'reviewed' : 'proposals'}`}
          actions={(
            <Segmented
              value={proposed}
              onChange={setProposed}
              options={[{ value: '', label: 'Any' }, ...Object.entries(q.data.counts).map(([c, n]) => ({ value: c, label: `${c} ${n}` }))]}
            />
          )}
        >
          <div className="sticky top-0 z-20 -mx-4 -mt-4 mb-3 flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2.5">
            <span className="mr-1 text-sm text-fg-2">{chosen.length ? `${chosen.length} selected` : 'Select tiles'}</span>
            <Button small onClick={() => setPicked(new Set(rows.map(key)))}>Select page (S)</Button>
            <Button small variant="primary" disabled={!chosen.length || save.isPending} onClick={() => decide(null, true)}>Accept proposed (A)</Button>
            {against && <Button small disabled={!chosen.length || save.isPending} onClick={() => decide(null, false, true)}>Take second opinion (B)</Button>}
            {LABELS.map((l, i) => (
              <Button key={l} small disabled={!chosen.length || save.isPending} onClick={() => decide(l)}>
                <span className="text-fg-3">{i + 1}</span>
                {' '}
                {l}
              </Button>
            ))}
            <Button small variant="danger" disabled={!chosen.length || save.isPending} onClick={() => decide(null)}>Can't tell (X)</Button>
          </div>
          {q.isFetching && !rows.length && <Loading />}
          {!rows.length && !q.isFetching && <p className="text-sm text-fg-2">Nothing here.</p>}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-2">
            {rows.map((r, i) => {
              const on = picked.has(key(r))
              const final = r.review ? (r.review.label ?? 'unclear') : null
              const disagrees = r.unit && r.unit !== r.proposed
              return (
                <button
                  type="button"
                  key={key(r)}
                  onClick={e => click(i, e.shiftKey)}
                  className={cx('rounded-ctl border p-1 text-left', on ? 'border-fg ring-2 ring-fg' : 'border-line hover:border-fg-3')}
                >
                  <div className="relative">
                    <img loading="lazy" src={img.crop(exp, r.captureId, r.slot, 180)} alt={`Pod ${r.slot}`} className="aspect-square w-full rounded-[4px] bg-app object-contain" />
                    <span className="absolute top-1 left-1 rounded-[3px] bg-black/70 px-1 font-mono text-[10px] text-white">{r.slot}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {r.proposed !== 'unclear' && <StateChip state={r.proposed} conf={r.confidence} />}
                    {r.proposed === 'unclear' && <Tag>unclear</Tag>}
                    {final && final !== r.proposed && <span className="text-xs text-fg-3">→ {final}</span>}
                    {final && final === r.proposed && <Tag tone="ok">✓</Tag>}
                  </div>
                  {r.other && (
                    <div className={cx('mt-0.5 flex items-center gap-1 text-[11px]', r.other.label === r.proposed ? 'text-fg-3' : 'text-warn')}>
                      {against.split('-').slice(1, 2).join('') || 'second'}:
                      {' '}
                      {r.other.label}
                      {r.other.confidence !== null && ` ${Math.round(r.other.confidence * 100)}%`}
                    </div>
                  )}
                  <div className="mt-0.5 truncate text-[11px] text-fg-3">{r.plant ?? 'empty pod'} · {when(r.ts)}</div>
                  {disagrees && <div className="text-[11px] text-warn">unit label: {r.unit}</div>}
                </button>
              )
            })}
          </div>
          {q.data.total > PAGE && (
            <div className="mt-4 flex items-center justify-center gap-3 text-sm">
              <Button small disabled={offset === 0} onClick={() => setOffset(o => Math.max(0, o - PAGE))}>← Previous</Button>
              <span className="text-fg-2">{offset + 1}–{Math.min(offset + PAGE, q.data.total)} of {q.data.total}</span>
              <Button small disabled={offset + PAGE >= q.data.total} onClick={() => setOffset(o => o + PAGE)}>Next →</Button>
            </div>
          )}
          <p className="mt-3 text-xs text-fg-3">
            Sorted by pod, then time, so a run that flips back and forth stands out. Shift-click selects a run of tiles.
            {' '}
            <a className="text-link" href={href('timeline')}>Verified labels show on the Timeline.</a>
          </p>
        </Card>
      )}
    </>
  )
}
