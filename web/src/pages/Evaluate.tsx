import { useQuery } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, CLASSES, img, paths, type EvalDoc, type EvalRow, type Overview, type Pod, type Scores } from '../api'
import { Confusion, dashArray, Legend, LineSwatch, type Dash } from '../components/charts'
import { readerLook, ReaderSwatch, type ReaderLook } from '../components/Readers'
import { Button, Card, Check, cx, Empty, ErrorBox, Loading, Segmented, StateChip, stateColor, Suggest } from '../components/ui'
import { pct, when } from '../lib/format'
import { href } from '../lib/router'
import { argmax, scores } from '../lib/scores'

type Truth = 'human' | 'verified' | 'both' | 'weak'
type Camera = 'all' | 'upper' | 'lower'

// Who reads a crop: the unit's pod-state analysers, each local model (newest first) and the rules' leaf cover (v2 as the
// unit stored it, and rules v3 from local photos when the run has it).
type Reader = {
  key: string
  look: ReaderLook
  read: (r: EvalRow) => string | null
  // How sure it was of its call (top probability), when the reader gives one.
  conf?: (r: EvalRow) => number | null
  // The newest still a local model learned from (older cards: the end of its window, held-out stills included).
  cutoff: string | null
}

function readersOf(doc: EvalDoc): Reader[] {
  const device = [...new Set(doc.rows.flatMap(r => Object.keys(r.device)))].sort()
  const models = Object.entries(doc.models).sort((a, b) => (b[1].trainedAt ?? '').localeCompare(a[1].trainedAt ?? ''))
  return [
    ...device.map(a => ({
      key: `device:${a}`,
      look: readerLook(`device:${a}`, doc.models),
      read: (r: EvalRow) => r.device[a] ?? null,
      conf: (r: EvalRow) => r.deviceConf?.[a] ?? null,
      cutoff: null,
    })),
    ...models.map(([id, m]) => ({
      key: `model:${id}`,
      look: readerLook(`model:${id}`, doc.models, undefined, Object.values(doc.deviceRevisions ?? {}).flat()),
      read: (r: EvalRow) => (r.models[id] ? doc.classes[argmax(r.models[id])] : null),
      conf: (r: EvalRow) => (r.models[id] ? Math.max(...r.models[id]) : null),
      cutoff: m.trainedThrough ?? m.window?.[1] ?? null,
    })),
    { key: 'rules', look: readerLook('rules', doc.models), read: (r: EvalRow) => r.rules, cutoff: null },
    ...(doc.rows.some(r => r.rulesV3 !== undefined)
      ? [{ key: 'rules-v3', look: readerLook('rules-v3', doc.models), read: (r: EvalRow) => r.rulesV3 ?? null, cutoff: null }]
      : []),
  ]
}

const truthOf = (t: Truth) => (r: EvalRow): string | null =>
  t === 'human' ? r.human : t === 'verified' ? r.verified ?? null : t === 'both' ? r.human ?? r.verified ?? null : r.weak

const dayMs = 86400_000
// Fewer labelled crops than this after a model's training say nothing about how much it dropped.
const FEW = 20
// Growing is the class a reader most needs and the one an all-empty reader never finds, so its recall leads.
const RECALLS = ['growing', ...CLASSES.filter(c => c !== 'growing')]

function ReaderCell({ look }: { look: ReaderLook }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <ReaderSwatch look={look} />
      <span className="min-w-0">
        <span className="block truncate font-medium text-fg">{look.name}</span>
        <span className="block truncate text-xs text-fg-3">{look.sub}</span>
      </span>
    </span>
  )
}

export function EvalView({ jobId }: { jobId: string }) {
  const q = useQuery({ queryKey: ['eval', jobId], queryFn: () => api.get<EvalDoc>(paths.jobFile(jobId, 'eval.json')), staleTime: Infinity })
  const doc = q.data
  const o = useQuery({ queryKey: ['overview', doc?.export], queryFn: () => api.get<Overview>(paths.exp(doc!.export)), enabled: !!doc, retry: false })
  const [truth, setTruth] = useState<Truth>('human')
  const [pick, setPick] = useState<string | null>(null)
  const [afterTraining, setAfterTraining] = useState(false)
  const [camera, setCamera] = useState<Camera>('all')
  const [cell, setCell] = useState<[string, string] | null>(null)
  const [more, setMore] = useState(false)

  const readers = useMemo(() => (doc ? readersOf(doc) : []), [doc])
  const scope = useMemo(() => (doc?.rows ?? []).filter(r => camera === 'all' || r.camera === camera), [doc, camera])
  const counts = useMemo(() => Object.fromEntries((['human', 'verified', 'both', 'weak'] as const).map(t => [t, scope.filter(truthOf(t)).length])), [scope])
  const rows = useMemo(() => scope.filter(truthOf(truth)), [scope, truth])
  // A model scored on stills it trained on flatters itself; with the box ticked each model keeps only later stills.
  const ownRows = (p: Reader) => (afterTraining && p.cutoff ? rows.filter(r => r.ts > p.cutoff!) : rows)
  const table = useMemo(() => readers
    .map((p) => {
      const own = ownRows(p)
      const t = truthOf(truth)
      return { p, own, s: scores(own.map(r => t(r)!), own.map(p.read)) }
    })
    .sort((a, b) => (b.s.macroF1 ?? -1) - (a.s.macroF1 ?? -1)), [readers, rows, afterTraining, truth])
  const drops = useMemo(() => readers.filter(p => p.cutoff).map((p) => {
    const t = truthOf(truth)
    const later = rows.filter(r => r.ts > p.cutoff!)
    return {
      p,
      all: scores(rows.map(r => t(r)!), rows.map(p.read)).accuracy,
      after: later.length ? scores(later.map(r => t(r)!), later.map(p.read)).accuracy : null,
      n: later.length,
    }
  }), [readers, rows, truth])
  const misses = table.flatMap(({ p, s }) => Object.entries(s.recall)
    .filter(([, v]) => v <= 0.1)
    .map(([c]) => ({ p, c, ...missOf(s, c) })))

  const chosen = table.find(t => t.p.key === pick) ?? table[0]
  const pods = new Map((o.data?.pods ?? []).map(p => [p.slot, p]))
  const tz = o.data?.unit?.timezone

  if (q.isLoading) return <Loading what="Loading readings" />
  if (q.error) return <ErrorBox error={q.error} />
  if (!doc || !chosen) return null

  const t = truthOf(truth)
  const examples = cell ? chosen.own.filter(r => t(r) === cell[0] && chosen.p.read(r) === cell[1]).sort((a, b) => b.ts.localeCompare(a.ts)) : []
  const shown = more ? examples : examples.slice(0, 24)
  const choose = (key: string, c: [string, string] | null = null) => {
    setPick(key)
    setCell(c)
    setMore(false)
  }

  return (
    <div className="space-y-4">
      <Card title="Evaluation" sub={`${doc.export} · ${scope.length.toLocaleString()} lit crops · ${doc.dark.toLocaleString()} from lights-off stills left out`}>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <div>
            <div className="sp-overline mb-1">Score against</div>
            <Segmented
              label="Score against"
              value={truth}
              onChange={(v) => { setTruth(v); setCell(null) }}
              options={[
                { value: 'human', label: 'The unit\'s labels', count: counts.human },
                { value: 'verified', label: 'Verified here', count: counts.verified },
                { value: 'both', label: 'Both', count: counts.both },
                { value: 'weak', label: 'Weak labels', count: counts.weak },
              ]}
            />
          </div>
          <div>
            <div className="sp-overline mb-1">Camera</div>
            <Segmented label="Camera" value={camera} onChange={(v) => { setCamera(v); setCell(null) }} options={[{ value: 'all', label: 'Both' }, { value: 'upper', label: 'Upper' }, { value: 'lower', label: 'Lower' }]} />
          </div>
          {drops.length > 0 && <Check checked={afterTraining} onChange={(v) => { setAfterTraining(v); setCell(null) }}>Only stills after its training</Check>}
        </div>
        {drops.length > 0 && (
          <p className="mt-3 text-xs text-fg-2">
            {'On stills after its training: '}
            {drops.map(({ p, all, after, n }, i) => (
              <span key={p.key}>
                {i > 0 && ' · '}
                <span className="text-fg">{p.look.name}</span>
                {' '}
                {after === null
                  ? <span className="text-fg-3">no labelled stills after {when(p.cutoff, tz)}</span>
                  : (
                      <>
                        {pct(all, 0)} → {pct(after, 0)}
                        {all !== null && (
                          <span className={cx(n >= FEW && after < all - 0.05 ? 'text-danger' : 'text-fg-3')}>
                            {` (${after >= all ? '+' : '−'}${Math.abs(Math.round((after - all) * 100))} pts on ${n} crops${n < FEW ? ', too few to tell' : ''})`}
                          </span>
                        )}
                      </>
                    )}
              </span>
            ))}
          </p>
        )}
        {truth === 'weak' && <p className="mt-2 text-xs text-warn">Weak labels come from the rules' leaf cover and planting dates, so the rules agree with them by construction.</p>}
      </Card>

      {misses.length > 0 && (
        <div role="alert" className="rounded-card border border-danger/40 bg-badbg px-4 py-3">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-danger">
            <AlertTriangle className="size-4" />
            {misses.length === 1 ? 'A reader misses a whole class' : 'Readers miss whole classes'}
          </div>
          <ul className="mt-1.5 space-y-1 text-[13px] text-fg">
            {misses.map(m => (
              <li key={`${m.p.key}-${m.c}`}>
                <button type="button" className="inline-flex flex-wrap items-center gap-1.5 text-left hover:underline" onClick={() => choose(m.p.key, m.top ? [m.c, m.top] : null)}>
                  <ReaderSwatch look={m.p.look} />
                  <span className="font-medium">{m.p.look.name}</span>
                  finds {m.tp} of {m.actual}
                  <StateChip state={m.c} sm />
                  crops ({pct(m.tp / m.actual, 0)})
                  {m.top && <span className="text-fg-2">{`· mostly calls them ${m.top}`}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Card title="Leaderboard" sub={`${rows.length.toLocaleString()} labelled crops · ranked by macro F1 · click a reader for its confusion matrix and recall by week`} flush>
        {rows.length === 0
          ? <div className="p-4"><Empty>{truth === 'verified' || truth === 'both' ? <>No verified labels in these crops yet. <a className="text-link" href={href('review')}>Review a labeller's proposals</a> first.</> : 'No labelled crops here.'}</Empty></div>
          : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-[13px]">
                  <thead className="text-left text-xs text-fg-3">
                    <tr>
                      <th className="px-4 py-2 font-normal">Reader</th>
                      <th className="px-2 py-2 text-right font-normal">Macro F1</th>
                      {RECALLS.map(c => <th key={c} className="px-2 py-2 text-right font-normal">{c}</th>)}
                      <th className="px-2 py-2 text-right font-normal">Crops</th>
                      <th className="px-2 py-2 text-right font-normal">Accuracy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {table.map(({ p, s }) => (
                      <tr
                        key={p.key}
                        onClick={() => choose(p.key)}
                        aria-selected={p.key === chosen.p.key}
                        className={cx('cursor-pointer border-t border-line', p.key === chosen.p.key ? 'bg-active' : 'hover:bg-active/50')}
                      >
                        <td className="max-w-72 px-4 py-2"><ReaderCell look={p.look} /></td>
                        <td className="tabular px-2 py-2 text-right font-semibold">{s.macroF1?.toFixed(3) ?? '–'}</td>
                        {RECALLS.map(c => (
                          <td key={c} className={cx('tabular px-2 py-2 text-right', c in s.recall && s.recall[c] <= 0.1 ? 'font-semibold text-danger' : 'text-fg-2')}>
                            {c in s.recall ? pct(s.recall[c], 0) : ''}
                          </td>
                        ))}
                        <td className="tabular px-2 py-2 text-right text-fg-2">{s.n.toLocaleString()}</td>
                        <td className="tabular px-2 py-2 text-right text-fg-2">{pct(s.accuracy)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="border-t border-line px-4 py-2 text-xs text-fg-3">
                  Ranked by macro F1, the mean of each class's F1: most labelled crops are empty, so accuracy rewards a reader that calls nearly everything empty.
                  {' '}
                  Class columns are recall: the share of each labelled class the reader called right. ≤ 10 % is in red.
                </p>
              </div>
            )}
      </Card>

      {rows.length > 0 && (
        <Card title={<span className="inline-flex items-center gap-2"><ReaderSwatch look={chosen.p.look} />{chosen.p.look.name}</span>} sub={`${chosen.s.n} crops · macro F1 ${chosen.s.macroF1?.toFixed(3) ?? '–'} · accuracy ${pct(chosen.s.accuracy)}`}>
          <div className="grid gap-6 xl:grid-cols-[auto_minmax(0,1fr)]">
            <div className="min-w-0">
              <Confusion matrix={chosen.s.confusion} classes={CLASSES} onPick={(a, b) => { setCell([a, b]); setMore(false) }} picked={cell} rowLabel="label" colLabel={chosen.p.look.short} />
            </div>
            <div className="min-w-0">
              {cell
                ? (
                    <>
                      <div className="mb-2 flex flex-wrap items-center gap-2 text-[13px]">
                        <StateChip state={cell[0]} />
                        called
                        <StateChip state={cell[1]} />
                        <span className="text-fg-3">· {examples.length} crops{examples.length > shown.length ? ` · newest ${shown.length}` : ''}</span>
                      </div>
                      <Gallery exp={doc.export} rows={shown} pods={pods} tz={tz} />
                      {examples.length > shown.length && <Button small className="mt-3" onClick={() => setMore(true)}>Show all {examples.length}</Button>}
                    </>
                  )
                : <p className="text-[13px] text-fg-2">Pick a cell, especially one off the diagonal, to see those crops and open their stills.</p>}
            </div>
          </div>
        </Card>
      )}

      <Agreement exp={doc.export} readers={readers} rows={scope} pods={pods} tz={tz} />
      <div className="grid gap-4 xl:grid-cols-2">
        {/* min-w-0: a chart measures its box, so the grid cell must be free to shrink below the chart's width. */}
        <div className="min-w-0"><Reliability readers={readers} ownRows={ownRows} truth={t} onWeak={truth === 'weak' ? undefined : () => { setTruth('weak'); setCell(null) }} /></div>
        <div className="min-w-0"><BySowing reader={chosen.p} ownRows={ownRows} truth={t} pods={pods} loading={o.isLoading} /></div>
      </div>
    </div>
  )
}

function missOf(s: Scores, c: string) {
  const row = s.confusion[c] ?? {}
  const actual = Object.values(row).reduce((a, b) => a + b, 0)
  const top = Object.entries(row).filter(([k]) => k !== c).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  return { tp: row[c] ?? 0, actual, top }
}

function plantDay(r: EvalRow, pod: Pod | undefined): number | null {
  if (!pod?.plantedAt) return null
  return Math.floor((Date.parse(r.ts) - Date.parse(pod.plantedAt)) / dayMs)
}

function Gallery({ exp, rows, pods, tz, calls }: {
  exp: string
  rows: EvalRow[]
  pods: Map<number, Pod>
  tz?: string
  calls?: (r: EvalRow) => ReactNode
}) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(118px,1fr))] gap-2">
      {rows.map((r) => {
        const pod = pods.get(r.slot)
        const d = plantDay(r, pod)
        return (
          <a key={`${r.id}-${r.slot}`} href={href('captures', { cid: r.id, slot: r.slot })} className="min-w-0 rounded-ctl border border-line p-1 hover:border-fg-3" title="Open the still">
            <img loading="lazy" src={img.crop(exp, r.id, r.slot, 160)} alt="" className="aspect-square w-full rounded-[4px] bg-app object-cover" />
            <div className="mt-1 truncate text-xs text-fg-2">
              <span className="font-mono">{String(r.slot).padStart(2, '0')}</span>
              {' '}
              {pod?.plant ?? 'empty pod'}
            </div>
            <div className="truncate text-xs text-fg-3">{when(r.ts, tz)}{d !== null && d >= 0 ? ` · d${d}` : ''}</div>
            {calls?.(r)}
          </a>
        )
      })}
    </div>
  )
}

// How often two readers make the same call on the same crop, labelled or not. Opens the crops where they part.
function Agreement({ exp, readers, rows, pods, tz }: { exp: string, readers: Reader[], rows: EvalRow[], pods: Map<number, Pod>, tz?: string }) {
  const [pair, setPair] = useState<[number, number] | null>(null)
  const [more, setMore] = useState(false)
  const calls = useMemo(() => readers.map(p => rows.map(p.read)), [readers, rows])
  const share = useMemo(() => readers.map((_, i) => readers.map((_, j) => {
    let both = 0
    let same = 0
    calls[i].forEach((c, k) => {
      const d = calls[j][k]
      if (c === null || d === null) return
      both++
      if (c === d) same++
    })
    return { both, same, share: both ? same / both : null }
  })), [readers, calls])
  const apart = pair
    ? rows.map((r, k) => ({ r, k })).filter(({ k }) => calls[pair[0]][k] !== null && calls[pair[1]][k] !== null && calls[pair[0]][k] !== calls[pair[1]][k]).sort((a, b) => b.r.ts.localeCompare(a.r.ts))
    : []
  const shown = more ? apart : apart.slice(0, 24)
  const byRow = new Map(apart.map(a => [a.r, a.k]))
  return (
    <Suggest title="Where readers agree">
      <p className="mb-3 text-xs text-fg-3">Share of every lit crop in view (labelled or not) where both readers made the same call. Click a cell for the crops where they disagree.</p>
      <div className="grid gap-6 xl:grid-cols-[auto_minmax(0,1fr)]">
        <div className="overflow-x-auto">
          <table className="text-xs">
            <thead>
              <tr>
                <th />
                {readers.map(p => (
                  <th key={p.key} className="px-1 py-1 font-normal text-fg-2">
                    <span className="inline-flex items-center gap-1"><ReaderSwatch look={p.look} size={8} />{p.look.short}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {readers.map((p, i) => (
                <tr key={p.key}>
                  <th className="px-1.5 py-1 text-left font-normal whitespace-nowrap text-fg-2">
                    <span className="inline-flex items-center gap-1"><ReaderSwatch look={p.look} size={8} />{p.look.short}</span>
                  </th>
                  {readers.map((q, j) => {
                    const c = share[i][j]
                    const on = pair && ((pair[0] === i && pair[1] === j) || (pair[0] === j && pair[1] === i))
                    if (i === j) return <td key={q.key} className="p-0.5"><div className="grid h-9 w-16 place-items-center text-fg-3">—</div></td>
                    return (
                      <td key={q.key} className="p-0.5">
                        <button
                          type="button"
                          disabled={!c.both || c.same === c.both}
                          onClick={() => { setPair([i, j]); setMore(false) }}
                          title={`${p.look.name} and ${q.look.name} agree on ${c.same} of ${c.both} crops`}
                          className="tabular h-9 w-16 rounded-[5px] text-xs enabled:cursor-pointer enabled:hover:brightness-110"
                          style={{
                            background: `rgba(var(--heat), ${(0.06 + (c.share ?? 0) * 0.94).toFixed(3)})`,
                            color: (c.share ?? 0) > 0.55 ? 'var(--brandink)' : 'var(--t1)',
                            boxShadow: on ? '0 0 0 2px var(--bad)' : undefined,
                          }}
                        >
                          {c.share === null ? '·' : pct(c.share, 0)}
                        </button>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="min-w-0">
          {pair
            ? (
                <>
                  <div className="mb-2 flex flex-wrap items-center gap-2 text-[13px]">
                    <ReaderSwatch look={readers[pair[0]].look} />
                    {readers[pair[0]].look.name}
                    <span className="text-fg-3">vs</span>
                    <ReaderSwatch look={readers[pair[1]].look} />
                    {readers[pair[1]].look.name}
                    <span className="text-fg-3">· disagree on {apart.length.toLocaleString()} crops{apart.length > shown.length ? ` · newest ${shown.length}` : ''}</span>
                  </div>
                  <Gallery
                    exp={exp}
                    rows={shown.map(a => a.r)}
                    pods={pods}
                    tz={tz}
                    calls={(r) => {
                      const k = byRow.get(r)!
                      return (
                        <div className="mt-1 space-y-0.5">
                          {pair.map(i => (
                            <div key={i} className="flex items-center gap-1">
                              <ReaderSwatch look={readers[i].look} size={8} />
                              <StateChip state={calls[i][k]} sm />
                            </div>
                          ))}
                        </div>
                      )
                    }}
                  />
                  {apart.length > shown.length && <Button small className="mt-3" onClick={() => setMore(true)}>Show all {apart.length.toLocaleString()}</Button>}
                </>
              )
            : <p className="text-[13px] text-fg-2">Two readers that agree on almost everything are probably making the same mistakes too.</p>}
        </div>
      </div>
    </Suggest>
  )
}

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [w, setW] = useState(600)
  useLayoutEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.floor(e.contentRect.width))))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

// A rate per bin, n crops behind it. Bins under `min` crops are a hollow marker off the line: a share of three crops
// is a guess, not a point to draw a trend through.
type BinSeries = { label: string, color: string, dash?: Dash, points: { y: number | null, n: number }[] }

function HollowSwatch({ min }: { min: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-fg-3">
      <svg width={10} height={10} aria-hidden><circle cx={5} cy={5} r={3.5} fill="none" stroke="var(--t3)" strokeWidth={1.5} /></svg>
      {`under ${min} crops: hollow, off the line`}
    </span>
  )
}

function BinChart({ bins, series, min, reference, counts, hist, height = 200 }: {
  bins: { label: string, title: string }[]
  series: BinSeries[]
  min: number
  // A dashed guide value per bin (the diagonal), not data.
  reference?: { label: string, y: number[] }
  // A total under each x label.
  counts?: number[]
  // Bars of each series' crops per bin under the chart, on the same x.
  hist?: boolean
  height?: number
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const histH = hist ? 44 : 0
  const pad = { l: 48, r: 12, t: 8, b: (counts ? 34 : 22) + (hist ? histH + 10 : 0) }
  const plotB = height - pad.b
  const band = (width - pad.l - pad.r) / bins.length
  const sx = (i: number) => pad.l + band * (i + 0.5)
  const sy = (y: number) => pad.t + (1 - y) * (plotB - pad.t)
  const solid = (p: BinSeries['points'][number]) => p.y !== null && p.n >= min
  const nMax = Math.max(1, ...series.flatMap(s => s.points.map(p => p.n)))
  const histTop = height - histH - 4
  const bw = Math.max(2, Math.min(10, (band * 0.7) / Math.max(1, series.length) - 1))
  const lines = series.map(s => s.points.map((p, i) => (i && solid(p) && solid(s.points[i - 1]) ? `M${sx(i - 1)},${sy(s.points[i - 1].y!)}L${sx(i)},${sy(p.y!)}` : '')).join(''))
  const thin = series.some(s => s.points.some(p => p.n > 0 && !solid(p)))
  return (
    <div ref={ref} className="relative">
      {series.length + (reference ? 1 : 0) > 1 || thin
        ? (
            <Legend items={[...series, ...(reference ? [{ label: reference.label, color: 'var(--t3)', dash: true }] : [])]}>
              {thin && <HollowSwatch min={min} />}
            </Legend>
          )
        : null}
      <svg width={width} height={height} onMouseLeave={() => setHover(null)} role="img">
        {[0, 0.25, 0.5, 0.75, 1].map(t => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={sy(t)} y2={sy(t)} stroke="var(--line)" />
            <text x={pad.l - 6} y={sy(t)} dy="0.32em" textAnchor="end" fontSize={10} fill="var(--t3)" className="tabular">{pct(t, 0)}</text>
          </g>
        ))}
        {hover !== null && <line x1={sx(hover)} x2={sx(hover)} y1={pad.t} y2={plotB} stroke="var(--t3)" strokeDasharray="2 3" />}
        {bins.map((b, i) => (
          <g key={b.label}>
            <text x={sx(i)} y={plotB + 14} textAnchor="middle" fontSize={10} fill="var(--t3)">{b.label}</text>
            {counts && <text x={sx(i)} y={plotB + 27} textAnchor="middle" fontSize={10} fill="var(--t3)" className="tabular" opacity={0.8}>{`n ${counts[i]}`}</text>}
          </g>
        ))}
        {reference && (
          <path d={reference.y.map((y, i) => `${i ? 'L' : 'M'}${sx(i)},${sy(y)}`).join('')} fill="none" stroke="var(--t3)" strokeWidth={1.5} strokeDasharray={dashArray(true)} />
        )}
        {/* The first series draws last, so it stays on top where lines overlap. */}
        {series.map((s, k) => ({ s, d: lines[k] })).reverse().map(({ s, d }) => (
          <g key={s.label}>
            <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinecap={s.dash ? 'butt' : 'round'} strokeDasharray={dashArray(s.dash)} />
            {s.points.map((p, i) => p.y === null || p.n === 0
              ? null
              : solid(p)
                ? <circle key={i} cx={sx(i)} cy={sy(p.y)} r={hover === i ? 4.5 : 3} fill={s.color} stroke="var(--card)" strokeWidth={1.5} />
                : <circle key={i} cx={sx(i)} cy={sy(p.y)} r={3.5} fill="var(--card)" stroke={s.color} strokeWidth={1.5} opacity={0.6} />)}
          </g>
        ))}
        {hist && (
          <g>
            <text x={pad.l - 6} y={histTop + 4} dy="0.32em" textAnchor="end" fontSize={10} fill="var(--t3)" className="tabular">{nMax}</text>
            <text x={pad.l - 6} y={height - 4} textAnchor="end" fontSize={10} fill="var(--t3)">crops</text>
            <line x1={pad.l} x2={width - pad.r} y1={height - 4} y2={height - 4} stroke="var(--line)" />
            {bins.map((b, i) => series.map((s, k) => {
              const n = s.points[i].n
              const h = (n / nMax) * (histH - 4)
              const x = sx(i) - (series.length * (bw + 1)) / 2 + k * (bw + 1)
              return n ? <rect key={`${b.label}-${s.label}`} x={x} y={height - 4 - h} width={bw} height={h} rx={1.5} fill={s.color} opacity={n >= min ? 0.75 : 0.3} /> : null
            }))}
          </g>
        )}
        {bins.map((b, i) => <rect key={b.label} x={sx(i) - band / 2} y={0} width={band} height={height} fill="transparent" onMouseEnter={() => setHover(i)} />)}
      </svg>
      {hover !== null && (
        <div className="pointer-events-none absolute z-10 min-w-36 rounded-ctl border border-line-2 bg-surface px-2.5 py-1.5 text-xs shadow-lg" style={{ left: sx(hover) > width - 210 ? sx(hover) - 210 : sx(hover) + 12, top: pad.t }}>
          <div className="mb-1 text-fg-2">{bins[hover].title}</div>
          {series.map((s) => {
            const p = s.points[hover]
            return (
              <div key={s.label} className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 text-fg-2">
                  <LineSwatch color={s.color} dashed={s.dash} />
                  {s.label}
                </span>
                <span className="tabular">
                  <span className={p.n >= min ? 'text-fg' : 'text-fg-3'}>{p.y === null ? '–' : pct(p.y, 0)}</span>
                  <span className="text-fg-3">{` · ${p.n} crop${p.n === 1 ? '' : 's'}${p.n > 0 && p.n < min ? ', too few' : ''}`}</span>
                </span>
              </div>
            )
          })}
          {reference && <div className="mt-1 text-fg-3">{reference.label}: {pct(reference.y[hover], 0)}</div>}
          {counts && <div className="mt-1 text-fg-3">{counts[hover]} labelled crops in all</div>}
        </div>
      )}
    </div>
  )
}

const BINS = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]
// A bin's hit rate moves 25 points on one crop under 4; fifteen keeps a bin's wobble to a few points per crop.
const MIN_BIN = 15

// Confidence against the share it got right: a calibrated reader sits on the diagonal.
function Reliability({ readers, ownRows, truth, onWeak }: {
  readers: Reader[]
  ownRows: (p: Reader) => EvalRow[]
  truth: (r: EvalRow) => string | null
  // Set while scoring against something other than weak labels: switches to them.
  onWeak?: () => void
}) {
  const series: BinSeries[] = readers.filter(p => p.conf).map((p) => {
    const hits = BINS.map(() => [0, 0])
    for (const r of ownRows(p)) {
      const c = p.conf!(r)
      const call = p.read(r)
      if (c === null || call === null) continue
      const b = Math.min(BINS.length - 1, Math.max(0, Math.floor((c - 0.2) * 10 + 1e-9)))
      hits[b][0]++
      if (call === truth(r)) hits[b][1]++
    }
    return { label: p.look.name, color: p.look.color, dash: p.look.dashed, points: BINS.map((_, i) => ({ y: hits[i][0] ? hits[i][1] / hits[i][0] : null, n: hits[i][0] })) }
  }).filter(s => s.points.some(p => p.n > 0))
  const missing = readers.filter(p => p.key.startsWith('device:') && !series.some(s => s.label === p.look.name))
  const thin = series.some(s => s.points.some(p => p.n > 0 && p.n < MIN_BIN))
  return (
    <Suggest title="Reliability">
      <p className="mb-2 text-xs text-fg-3">How sure each reader was against how often it was right. Bins with fewer than {MIN_BIN} labelled crops are hollow and off the line; the bars below count each bin's crops.{missing.length ? ' This run predates the unit\'s confidence: evaluate again to add it.' : ''}</p>
      {onWeak && thin && (
        <p className="mb-2 text-xs text-fg-2">
          Too few hand labels per bin to trust this curve.
          {' '}
          <button type="button" className="text-link hover:underline" onClick={onWeak}>Score against weak labels</button>
          {' '}
          for calibration: every lit crop on a planted pod has one.
        </p>
      )}
      {series.length
        ? (
            <BinChart
              height={260}
              min={MIN_BIN}
              bins={BINS.map(lo => ({ label: `${Math.round(lo * 100)}–${Math.round(lo * 100) + 10}`, title: `${Math.round(lo * 100)}–${Math.round(lo * 100) + 10} % sure` }))}
              series={series}
              reference={{ label: 'perfectly calibrated', y: BINS.map(lo => lo + 0.05) }}
              hist
            />
          )
        : <p className="text-[13px] text-fg-2">No reader here gives a confidence on these crops.</p>}
    </Suggest>
  )
}

// Weekly bins from sowing, the last one open-ended: few pods are labelled past their third week.
const WEEKS = 4
// A class's recall in a week under this many crops is a hollow marker, off the line.
const MIN_WEEK = 5

// Each class's recall against the pod's age, for one reader: most misses are early, when a sprout is a few pixels.
function BySowing({ reader, ownRows, truth, pods, loading }: {
  reader: Reader
  ownRows: (p: Reader) => EvalRow[]
  truth: (r: EvalRow) => string | null
  pods: Map<number, Pod>
  loading: boolean
}) {
  const hits = new Map<string, [number, number][]>()
  const counts = Array.from({ length: WEEKS }, () => 0)
  for (const r of ownRows(reader)) {
    const d = plantDay(r, pods.get(r.slot))
    const call = reader.read(r)
    const c = truth(r)
    if (d === null || d < 0 || call === null || c === null) continue
    const w = Math.min(WEEKS - 1, Math.floor(d / 7))
    const h = hits.get(c) ?? Array.from({ length: WEEKS }, (): [number, number] => [0, 0])
    h[w][0]++
    if (call === c) h[w][1]++
    hits.set(c, h)
    counts[w]++
  }
  const series: BinSeries[] = CLASSES.filter(c => hits.has(c)).map((c) => {
    const h = hits.get(c)!
    return { label: c, color: stateColor(c), points: h.map(([n, hit]) => ({ y: n ? hit / n : null, n })) }
  })
  const last = `${WEEKS - 1}+`
  return (
    <Suggest title="Recall by weeks since sowing">
      <p className="mb-2 text-xs text-fg-3">
        <span className="inline-flex items-center gap-1.5 align-middle text-fg-2"><ReaderSwatch look={reader.look} size={8} />{reader.look.name}</span>
        {` (pick another in the leaderboard): the share of each labelled class it called right, by week from the pod's sowing. Planted pods only. Under ${MIN_WEEK} crops a point is hollow.`}
      </p>
      {loading
        ? <Loading what="Reading sowing dates" />
        : series.length
          ? (
              <BinChart
                height={240}
                min={MIN_WEEK}
                bins={counts.map((_, w) => ({
                  label: `week ${w < WEEKS - 1 ? w : last}`,
                  title: w < WEEKS - 1 ? `Week ${w} since sowing (days ${w * 7}–${w * 7 + 6})` : `Week ${last} since sowing (day ${w * 7} on)`,
                }))}
                series={series}
                counts={counts}
              />
            )
          : <p className="text-[13px] text-fg-2">No labelled crops on pods with a sowing date.</p>}
    </Suggest>
  )
}
