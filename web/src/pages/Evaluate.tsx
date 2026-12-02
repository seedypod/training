import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { api, CLASSES, img, paths, type EvalDoc, type EvalRow } from '../api'
import { Confusion } from '../components/charts'
import { Card, Check, ErrorBox, Loading, Segmented, Select, StateChip } from '../components/ui'
import { pct, when } from '../lib/format'
import { href } from '../lib/router'
import { argmax, scores } from '../lib/scores'

type Truth = 'human' | 'verified' | 'both' | 'weak'

// Who reads a crop: each local model, each pod-state analyser on the unit, and the rules' leaf cover.
function predictors(doc: EvalDoc): { key: string, label: string, read: (r: EvalRow) => string | null }[] {
  const device = [...new Set(doc.rows.flatMap(r => Object.keys(r.device)))].sort()
  return [
    ...Object.entries(doc.models).map(([id, m]) => ({
      key: `model:${id}`,
      label: `${m.revision} v${m.version} (local)`,
      read: (r: EvalRow) => (r.models[id] ? doc.classes[argmax(r.models[id])] : null),
    })),
    ...device.map(a => ({ key: `device:${a}`, label: `${a} (unit)`, read: (r: EvalRow) => r.device[a] ?? null })),
    { key: 'rules', label: 'leaf cover rules', read: (r: EvalRow) => r.rules },
  ]
}

export function EvalView({ jobId }: { jobId: string }) {
  const q = useQuery({ queryKey: ['eval', jobId], queryFn: () => api.get<EvalDoc>(paths.jobFile(jobId, 'eval.json')), staleTime: Infinity })
  const [truth, setTruth] = useState<Truth>('human')
  const [pick, setPick] = useState<string | null>(null)
  const [afterTraining, setAfterTraining] = useState(false)
  const [camera, setCamera] = useState<'all' | 'upper' | 'lower'>('all')
  const [cell, setCell] = useState<[string, string] | null>(null)
  const doc = q.data
  const preds = useMemo(() => (doc ? predictors(doc) : []), [doc])
  const chosen = preds.find(p => p.key === pick) ?? preds[0]
  // A model scored on stills it trained on flatters itself: optionally keep only stills after its training window.
  const cutoff = chosen?.key.startsWith('model:') ? doc?.models[chosen.key.slice(6)]?.window?.[1] ?? null : null
  const truthOf = (r: EvalRow) => (truth === 'human' ? r.human : truth === 'verified' ? r.verified ?? null : truth === 'both' ? r.human ?? r.verified ?? null : r.weak)
  const rows = useMemo(() => (doc?.rows ?? []).filter(r =>
    truthOf(r)
    && (camera === 'all' || r.camera === camera)
    && (!afterTraining || !cutoff || r.ts > cutoff),
  ), [doc, truth, camera, afterTraining, cutoff])
  const table = useMemo(() => preds.map(p => ({ p, s: scores(rows.map(r => truthOf(r)!), rows.map(p.read)) })), [preds, rows, truth])
  const current = table.find(t => t.p.key === chosen?.key)
  const examples = useMemo(() => (cell && chosen ? rows.filter(r => truthOf(r) === cell[0] && chosen.read(r) === cell[1]).slice(-60).reverse() : []), [cell, chosen, rows])

  if (q.isLoading) return <Loading what="Loading readings" />
  if (q.error) return <ErrorBox error={q.error} />
  if (!doc || !chosen) return null

  return (
    <div className="space-y-5">
      <Card
        title={`Compared on ${rows.length} crops`}
        actions={(
          <>
            <Segmented value={truth} onChange={(v) => { setTruth(v); setCell(null) }} options={[{ value: 'human', label: 'vs the unit\'s labels' }, { value: 'verified', label: 'vs verified here' }, { value: 'both', label: 'vs both' }, { value: 'weak', label: 'vs weak labels' }]} />
            <Segmented value={camera} onChange={setCamera} options={[{ value: 'all', label: 'Both cameras' }, { value: 'upper', label: 'Upper' }, { value: 'lower', label: 'Lower' }]} />
          </>
        )}
      >
        {truth === 'weak' && <p className="mb-3 text-xs text-warn">Weak labels come from the rules' leaf cover and planting dates, so the rules agree with them by construction.</p>}
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-fg-3">
            <tr>
              <th className="py-1 pr-3 font-normal">Reader</th>
              <th className="py-1 pr-3 text-right font-normal">Accuracy</th>
              <th className="py-1 pr-3 text-right font-normal">Macro F1</th>
              <th className="py-1 pr-3 text-right font-normal">Crops</th>
              {CLASSES.map(c => <th key={c} className="py-1 pr-3 text-right font-normal">recall {c}</th>)}
            </tr>
          </thead>
          <tbody>
            {table.map(({ p, s }) => (
              <tr
                key={p.key}
                onClick={() => { setPick(p.key); setCell(null) }}
                className={`cursor-pointer border-t border-line ${p.key === chosen.key ? 'bg-active' : 'hover:bg-active/50'}`}
              >
                <td className="py-1.5 pr-3">{p.label}</td>
                <td className="tabular py-1.5 pr-3 text-right">{pct(s.accuracy)}</td>
                <td className="tabular py-1.5 pr-3 text-right">{s.macroF1?.toFixed(3) ?? '–'}</td>
                <td className="tabular py-1.5 pr-3 text-right text-fg-2">{s.n}</td>
                {CLASSES.map(c => <td key={c} className="tabular py-1.5 pr-3 text-right text-fg-2">{c in s.recall ? pct(s.recall[c], 0) : ''}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-fg-3">Click a reader to see its confusion matrix. {doc.dark} crops from stills taken with the light off are left out.</p>
      </Card>
      {current && (
        <Card
          title={chosen.label}
          actions={(
            <>
              <Select value={chosen.key} onChange={(v) => { setPick(v); setCell(null) }} options={preds.map(p => ({ value: p.key, label: p.label }))} />
              {cutoff && <Check checked={afterTraining} onChange={setAfterTraining}>Only stills after its training ({when(cutoff)})</Check>}
            </>
          )}
        >
          <div className="grid gap-6 xl:grid-cols-[auto_minmax(0,1fr)]">
            <div>
              <Confusion matrix={current.s.confusion} classes={CLASSES} onPick={(t, p) => setCell([t, p])} picked={cell} />
              <p className="mt-2 text-xs text-fg-3">Shade is the share of each true class. Click a cell for its crops.</p>
            </div>
            <div>
              {cell
                ? (
                    <>
                      <div className="mb-2 flex items-center gap-2 text-sm">
                        <StateChip state={cell[0]} /> called <StateChip state={cell[1]} />
                        <span className="text-fg-3">· newest {examples.length}</span>
                      </div>
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-2">
                        {examples.map(r => (
                          <a key={`${r.id}-${r.slot}`} href={href('captures', { cid: r.id, slot: r.slot })} className="rounded-ctl border border-line p-1 hover:border-fg-3">
                            <img loading="lazy" src={img.crop(doc.export, r.id, r.slot, 140)} alt="" className="aspect-square w-full rounded-[4px] bg-app object-contain" />
                            <div className="mt-1 text-xs text-fg-2">Pod {r.slot} · {when(r.ts)}</div>
                            {r.cover !== null && <div className="tabular text-xs text-fg-3">cover {pct(r.cover, 1)}</div>}
                          </a>
                        ))}
                      </div>
                    </>
                  )
                : <p className="text-sm text-fg-2">Pick a cell off the diagonal to see where this reader goes wrong.</p>}
            </div>
          </div>
        </Card>
      )}
    </div>
  )
}
