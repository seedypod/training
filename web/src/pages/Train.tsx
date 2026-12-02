import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ChevronRight, Play } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { api, CLASSES, img, type ExportSummary, type LearnFrom, type ModelRow, type Param, type Run, type TrainerForm } from '../api'
import { Hatch, usePatternId } from '../components/charts'
import { Button, Card, cx, ErrorBox, inputClass, Loading, PageHeader, Select, stateColor, StateChip, Suggest, Tag } from '../components/ui'
import { day, duration, num, when } from '../lib/format'
import { go, href } from '../lib/router'

// The form comes from the trainer's declared options (research/trainers.py), so a new trainer needs no code here.

// Local date: a run started late in the evening is named for that evening, not tomorrow in UTC.
const today = () => new Date().toLocaleDateString('sv')
const shown = (v: unknown) => (v === null || v === undefined ? '' : String(v))

export function TrainPage({ exp }: { exp: string | null }) {
  const qc = useQueryClient()
  const trainers = useQuery({ queryKey: ['trainers'], queryFn: () => api.get<TrainerForm[]>('/api/trainers') })
  const exports = useQuery({ queryKey: ['exports'], queryFn: () => api.get<ExportSummary[]>('/api/exports') })
  const models = useQuery({ queryKey: ['models'], queryFn: () => api.get<ModelRow[]>('/api/models') })
  const runs = useQuery({ queryKey: ['jobs'], queryFn: () => api.get<Run[]>('/api/jobs') })
  const [trainerId, setTrainerId] = useState<string | null>(null)
  const [data, setData] = useState<string | null>(exp)
  const [values, setValues] = useState<Record<string, unknown>>({})
  const runnable = trainers.data?.filter(t => !t.later) ?? []
  const trainer = runnable.find(t => t.id === trainerId) ?? runnable[0]

  // Versions and revisions already used by this trainer's models, or by runs still going.
  const mine = (models.data ?? []).filter(m => m.analyzer === trainer?.id)
  const busy = (runs.data ?? []).filter(j => j.kind === 'train' && j.status === 'running' && j.params.trainer === trainer?.id)
  const versions = new Set([...mine.map(m => m.version), ...busy.map(j => Number(j.params.version))])
  const revisions = new Set([...mine.map(m => m.revision), ...busy.map(j => String(j.params.revision))])

  const [seeded, setSeeded] = useState<string | null>(null)
  useEffect(() => {
    if (!trainer || !models.data || !runs.data || seeded === trainer.id) return
    setSeeded(trainer.id)
    // A new model needs a new version and its own revision name: suggest the next free of both.
    let next = 1
    while (versions.has(next)) next++
    let rev = `research-${today()}`
    for (let i = 2; revisions.has(rev); i++) rev = `research-${today()}-${i}`
    setValues(Object.fromEntries(trainer.params.map(p => [p.name, p.name === 'version' ? next : p.name === 'revision' ? rev : p.default])))
  }, [trainer, models.data, runs.data, seeded])
  useEffect(() => setData(d => d ?? exp), [exp])

  const body = { trainer: trainer?.id, export: data, params: values }
  const command = useQuery({
    queryKey: ['train-command', body],
    queryFn: () => api.post<{ argv: string[] }>('/api/train/command', body),
    enabled: !!trainer && !!data && seeded === trainer.id,
    placeholderData: prev => prev,
  })
  const start = useMutation({
    mutationFn: () => api.post<Run>('/api/train', body),
    onSuccess: (job) => {
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      go('jobs', { id: job.id })
    },
  })

  if (!exp) return null
  if (trainers.isLoading) return <Loading what="Reading the trainers" />
  const set = (name: string, v: unknown) => setValues(vs => ({ ...vs, [name]: v }))
  const essentials = trainer?.params.filter(p => p.essential) ?? []
  const advanced = trainer?.params.filter(p => !p.essential) ?? []

  // Time per epoch from this machine's last finished run, else the rule of thumb.
  const last = (runs.data ?? []).find(j => j.kind === 'train' && j.status === 'done' && j.epochs?.length)?.epochs?.at(-1)
  const perEpoch = last ? Math.round(last.seconds / last.epoch) : 30
  const epochs = Number(values.epochs ?? 0)

  return (
    <>
      <PageHeader
        title="Train"
        sub="Runs a trainer on this machine, as its own process: it uses the export's human labels, the labels reviewed here, weak labels for the rest, and synthetic plants for classes with too few real examples."
      />
      <ErrorBox error={trainers.error ?? models.error} />
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(300px,380px)]">
        <div className="grid min-w-0 gap-4">
          <Card title="Trainer">
            <div role="radiogroup" aria-label="Trainer" className="grid gap-3 sm:grid-cols-2">
              {trainers.data?.map(t => (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={trainer?.id === t.id}
                  disabled={t.later}
                  onClick={() => setTrainerId(t.id)}
                  className={cx(
                    'rounded-card border p-3 text-left',
                    t.later ? 'cursor-not-allowed border-dashed border-line-2 opacity-60' : 'hover:bg-active',
                    trainer?.id === t.id ? 'border-brand bg-active ring-1 ring-brand' : !t.later && 'border-line-2',
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span className={cx('grid size-4 shrink-0 place-items-center rounded-full border', trainer?.id === t.id ? 'border-brand' : 'border-line-2')}>
                      {trainer?.id === t.id && <span className="size-2 rounded-full bg-brand" />}
                    </span>
                    <span className="text-[13px] font-semibold">{t.title}</span>
                    {t.later && <Tag>later</Tag>}
                  </div>
                  <p className="mt-1.5 text-xs text-fg-2">{t.description}</p>
                </button>
              ))}
            </div>
          </Card>

          <Card title="Data" sub="crops are labelled when the run starts">
            <Select
              className="w-full font-mono text-xs sm:w-auto"
              value={data ?? ''}
              onChange={setData}
              options={(exports.data ?? []).map(e => ({ value: e.name, label: e.name }))}
            />
            {(() => {
              const s = exports.data?.find(e => e.name === data)
              return s && (
                <p className="mt-2 text-xs text-fg-3">
                  {num(s.captures)} stills · {num(s.photos)} photos here · {day(s.window.from)} – {day(s.window.to)}
                  {s.photos < s.captures && <> · <a className="text-link" href={href('sync')}>{num(s.captures - s.photos)} photos missing</a></>}
                </p>
              )
            })()}
          </Card>

          {trainer && (
            <Card title="Essentials">
              <div className="grid gap-4 sm:grid-cols-2">
                {essentials.map(p => (
                  <ParamField
                    key={p.name}
                    p={p}
                    value={values[p.name]}
                    onChange={v => set(p.name, v)}
                    note={p.name === 'version' && versions.size
                      ? versions.has(Number(values.version))
                        ? <span className="text-warn">version {shown(values.version)} is taken here: its results would mix with another model's on the unit</span>
                        : `taken here: ${[...versions].sort((a, b) => a - b).join(', ')}`
                      : p.name === 'revision' && revisions.has(String(values.revision))
                        ? <span className="text-warn">another model here already has this revision</span>
                        : undefined}
                  />
                ))}
              </div>
              {advanced.length > 0 && (
                <details className="group mt-4 rounded-ctl border border-line">
                  <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2 text-[13px] font-medium select-none">
                    <ChevronRight className="size-4 text-fg-3 transition-transform group-open:rotate-90" />
                    Advanced
                    <span className="truncate font-mono text-xs font-normal text-fg-3">
                      {advanced.map(p => `${p.flag.replace(/^--/, '')} ${shown(values[p.name])}`).join(' · ')}
                    </span>
                  </summary>
                  <div className="grid gap-4 border-t border-line p-3 sm:grid-cols-2">
                    {advanced.map(p => <ParamField key={p.name} p={p} value={values[p.name]} onChange={v => set(p.name, v)} />)}
                  </div>
                </details>
              )}
            </Card>
          )}

          <Card title="Command" sub="what Start training runs; read-only">
            <pre className="overflow-x-auto rounded-ctl border border-line bg-app p-3 font-mono text-[11.5px] leading-[1.6] whitespace-pre-wrap break-all text-fg-2">
              {command.data ? formatArgv(command.data.argv) : command.isFetching ? '…' : '–'}
            </pre>
            <ErrorBox error={command.error} />
          </Card>

          <div className="flex flex-wrap items-center gap-3">
            <Button variant="pri" icon={<Play />} disabled={!data || !trainer || start.isPending} onClick={() => start.mutate()}>
              {start.isPending ? 'Starting…' : 'Start training'}
            </Button>
            <span className="text-xs text-fg-3">
              ~{perEpoch} s an epoch {last ? 'here, from the last run' : 'on a laptop CPU'}
              {epochs > 0 && <> · ~{Math.max(1, Math.round((perEpoch * epochs) / 60))} min</>}
            </span>
          </div>
          <ErrorBox error={start.error} />
        </div>

        <div className="grid min-w-0 gap-4">
          <Card title="Before you train">
            <ol className="space-y-3 text-[13px] text-fg-2">
              {[
                [<>Use a new version.</>, <>Core keeps every analyser version's results apart; reusing one mixes two models' readings.</>],
                [<>Give it its own revision.</>, <>An uploaded model runs on the unit as <code className="font-mono text-xs">pod-state-&lt;revision&gt;</code>.</>],
                [<>Read the scores for what they are.</>, <>The rules agree with weak labels by construction, and synthetic scores say nothing about real seedlings. Evaluate against human labels taken after the training window.</>],
                [<>Nothing leaves this machine.</>, <>Photos and runs stay in Research's data folder; only aggregate numbers go in the weights file.</>],
              ].map(([head, text], i) => (
                <li key={i} className="flex gap-2.5">
                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-active text-[11px] font-semibold text-fg">{i + 1}</span>
                  <span><strong className="font-semibold text-fg">{head}</strong> {text}</span>
                </li>
              ))}
            </ol>
          </Card>
          {data && trainer?.id === 'pod-state' && (
            <LearnFromCard exp={data} holdout={Number(values.holdout ?? 0.2)} synthetic={values.synthetic !== false} />
          )}
        </div>
      </div>
    </>
  )
}

function formatArgv(argv: string[]): string {
  const lines: string[] = []
  for (const a of argv.map(a => a.replace('{out}', 'data/jobs/<this run>'))) {
    if (a.startsWith('--') || !lines.length) lines.push(a)
    else lines[lines.length - 1] += ` ${/\s/.test(a) ? `'${a}'` : a}`
  }
  return lines.join(' \\\n  ')
}

function ParamField({ p, value, onChange, note }: { p: Param, value: unknown, onChange: (v: unknown) => void, note?: ReactNode }) {
  const def = p.kind === 'bool' ? 'off' : p.default === null ? 'none' : String(p.default)
  const head = (
    <span className="flex items-center gap-2">
      <span className="font-mono text-xs text-fg">{p.flag}</span>
      <span className="flex-1" />
      <Tag>default {def}</Tag>
    </span>
  )
  if (p.kind === 'bool') {
    // The switch is the flag: on means it's passed, whichever way the option reads.
    const on = Boolean(value) !== Boolean(p.default)
    return (
      <div>
        {head}
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={p.flag}
          onClick={() => onChange(on ? p.default : !p.default)}
          className="mt-1.5 inline-flex items-center gap-2 text-[13px] text-fg-2"
        >
          <span className={cx('relative h-5 w-9 rounded-full border transition-colors', on ? 'border-brand bg-brand' : 'border-line-2 bg-app')}>
            <span className={cx('absolute top-0.5 size-3.5 rounded-full transition-all', on ? 'left-[18px] bg-brandink' : 'left-0.5 bg-fg-3')} />
          </span>
          {on ? 'on' : 'off'}
        </button>
        {p.help && <span className="mt-1 block text-xs text-fg-3">{p.help}</span>}
      </div>
    )
  }
  return (
    <label className="block">
      {head}
      <input
        className={cx(inputClass, 'mt-1.5', p.kind !== 'str' && 'tabular')}
        type={p.kind === 'str' ? 'text' : 'number'}
        step={p.kind === 'float' ? 'any' : 1}
        value={shown(value)}
        placeholder={p.default === null ? 'none' : String(p.default)}
        onChange={e => onChange(e.target.value === '' ? null : p.kind === 'str' ? e.target.value : Number(e.target.value))}
      />
      {p.help && <span className="mt-1 block text-xs text-fg-3">{p.help}</span>}
      {note && <span className="mt-0.5 block text-xs text-fg-3">{note}</span>}
    </label>
  )
}

// Below this many real crops a class's recall is shaky, whatever the synthetic plants do.
const THIN = 200

function LearnFromCard({ exp, holdout, synthetic }: { exp: string, holdout: number, synthetic: boolean }) {
  const q = useQuery({
    queryKey: ['train-learn', exp, holdout, synthetic],
    queryFn: () => api.get<{ data: LearnFrom | null }>(`/api/train/learn?export=${encodeURIComponent(exp)}&holdout=${holdout || 0.2}&synthetic=${synthetic}`),
    placeholderData: prev => prev,
  })
  const hatch = usePatternId()
  const d = q.data?.data
  const total = d ? Object.values(d.crops).reduce((a, b) => a + b, 0) : 0
  const max = d ? Math.max(...Object.values(d.crops), d.synthetic.length ? d.crops.empty ?? 0 : 0) : 1
  const log = (v: number) => (v > 0 ? Math.log10(v + 1) / Math.log10(max + 1) : 0)
  const thin = d ? CLASSES.filter(c => (d.crops[c] ?? 0) > 0 && d.crops[c] < THIN && !d.synthetic.includes(c)) : []
  return (
    <Suggest title="What it will learn from">
      <svg width={0} height={0} className="absolute" aria-hidden><Hatch id={hatch} /></svg>
      {q.isLoading && <Loading what="Counting crops" />}
      <ErrorBox error={q.error} />
      {q.data && !d && (
        <p className="text-xs text-fg-2">
          Counts come from an evaluate run on this dataset, which already labels every crop the same way.
          {' '}<a className="text-link" href={href('models')}>Evaluate it once →</a>
        </p>
      )}
      {d && (
        <div className="space-y-3 text-xs">
          <div>
            <span className="tabular text-[20px] font-bold text-fg">{num(total)}</span>
            <span className="text-fg-2"> real crops</span>
            {d.synthetic.length > 0 && <span className="text-fg-2"> + synthetic {d.synthetic.join(', ')} on every empty one</span>}
          </div>
          <div className="flex h-2 overflow-hidden rounded-full bg-app" role="img" aria-label="Real crops by class">
            {CLASSES.filter(c => d.crops[c]).map(c => (
              <span key={c} title={`${c} ${num(d.crops[c])}`} style={{ width: `${(d.crops[c] / total) * 100}%`, background: stateColor(c) }} />
            ))}
          </div>
          <div className="space-y-1.5">
            {CLASSES.map((c) => {
              const real = d.crops[c] ?? 0
              const synth = d.synthetic.includes(c)
              return (
                <div key={c} className="grid grid-cols-[86px_minmax(0,1fr)_auto] items-center gap-2">
                  <StateChip state={c} sm />
                  <svg className="h-2.5 w-full" aria-hidden>

                    <rect width="100%" height="100%" rx={2} fill="var(--app)" />
                    {real > 0 && <rect width={`${log(real) * 100}%`} height="100%" rx={2} fill={stateColor(c)} />}
                    {synth && <rect width={`${log(d.crops.empty ?? 0) * 100}%`} height="100%" rx={2} fill={`url(#${hatch})`} stroke={stateColor(c)} strokeWidth={1} />}
                  </svg>
                  <span className="tabular text-right text-fg-2">
                    {synth ? 'synthetic' : num(real)}
                    {!synth && real > 0 && real < THIN && <span className="ml-1 text-warn">⚑</span>}
                  </span>
                </div>
              )
            })}
            <div className="text-[11px] text-fg-3">log scale · hatched = synthetic plants painted on real empties</div>
          </div>
          {thin.length > 0 && (
            <div className="flex gap-2 rounded-ctl border border-warn/40 bg-warnbg px-2.5 py-2 text-warn">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>{thin.map(c => `${c} has ${num(d.crops[c])}`).join(', ')} real crops, under {THIN}: expect its recall to be shaky. Review more labels for it first.</span>
            </div>
          )}
          <div className="grid grid-cols-4 gap-1.5">
            {CLASSES.flatMap(c => (d.samples[c] ?? []).slice(0, c === 'empty' ? 2 : 4).map(s => ({ c, s }))).slice(0, 8).map(({ c, s }) => (
              <a key={`${s.captureId}-${s.slot}`} href={href('captures', { cid: s.captureId, slot: s.slot })} title={`${c} · pod ${s.slot} · ${when(s.ts)}`} className="relative block">
                <img src={img.crop(exp, s.captureId, s.slot, 96)} alt={`${c}, pod ${s.slot}`} loading="lazy" className="aspect-square w-full rounded-[5px] bg-active object-cover" />
                <span className="absolute bottom-0.5 left-0.5 size-2 rounded-full ring-2 ring-black/40" style={{ background: stateColor(c) }} />
              </a>
            ))}
          </div>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
            <dt className="text-fg-3">Window</dt>
            <dd className="text-fg-2">{d.window ? `${when(d.window[0])} – ${when(d.window[1])}` : '–'} · {num(d.stills)} stills</dd>
            <dt className="text-fg-3">Held out</dt>
            <dd className="text-fg-2">newest {num(d.heldOut)} stills ({Math.round(holdout * 100)} %), scored, never trained on</dd>
            {d.offUnit > 0 && (
              <>
                <dt className="text-fg-3">Reviewed here</dt>
                <dd className="text-fg-2">{num(d.offUnit)} labels</dd>
              </>
            )}
            <dt className="text-fg-3">Skipped</dt>
            <dd className="text-fg-2">
              {Object.entries(d.skipped).filter(([, n]) => n > 0).map(([r, n]) => <div key={r}>{r} <span className="tabular text-fg">{num(n)}</span></div>)}
            </dd>
          </dl>
          <p className="text-[11px] text-fg-3">
            From <a className="text-link" href={href('jobs', { id: d.run })}>the evaluate run</a> of {when(d.at)} ({duration(d.at, null)} ago), with labels as they are now.
          </p>
        </div>
      )}
    </Suggest>
  )
}
