import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, type ExportSummary, type Job, type Model, type Trainer } from '../api'
import { Button, Card, Check, ErrorBox, Field, inputClass, Loading, PageHeader, Select } from '../components/ui'
import { go } from '../lib/router'
import { NoExport } from './Overview'

export function TrainPage({ exp }: { exp: string | null }) {
  const qc = useQueryClient()
  const trainers = useQuery({ queryKey: ['trainers'], queryFn: () => api.get<Trainer[]>('/api/trainers') })
  const exports = useQuery({ queryKey: ['exports'], queryFn: () => api.get<ExportSummary[]>('/api/exports') })
  const models = useQuery({ queryKey: ['models'], queryFn: () => api.get<Model[]>('/api/models') })
  const [trainerId, setTrainerId] = useState<string | null>(null)
  const [data, setData] = useState<string | null>(exp)
  const [values, setValues] = useState<Record<string, unknown>>({})
  const trainer = trainers.data?.find(t => t.id === trainerId) ?? trainers.data?.[0]

  const [seeded, setSeeded] = useState<string | null>(null)
  useEffect(() => {
    if (!trainer || !models.data || seeded === trainer.id) return
    setSeeded(trainer.id)
    // A new model needs a new version and its own revision name: suggest both.
    const next = Math.max(1, ...(models.data ?? []).filter(m => m.analyzer === trainer.id).map(m => m.version)) + 1
    const today = new Date().toISOString().slice(0, 10)
    setValues(Object.fromEntries(trainer.params.map(p => [p.name, p.name === 'version' ? next : p.name === 'revision' ? `research-${today}` : p.default])))
  }, [trainer, models.data, seeded])
  useEffect(() => setData(d => d ?? exp), [exp])

  const start = useMutation({
    mutationFn: () => api.post<Job>('/api/train', { trainer: trainer!.id, export: data, params: values }),
    onSuccess: (job) => {
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      go('jobs', { id: job.id })
    },
  })

  if (!exp) return <NoExport />
  if (trainers.isLoading) return <Loading />
  return (
    <>
      <PageHeader
        title="Train"
        sub="Runs a trainer on this machine, as its own process: it uses the export's human labels, weak labels for the rest, and synthetic plants for classes with too few real examples."
      />
      <ErrorBox error={trainers.error} />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card
          title="Run"
          actions={(trainers.data?.length ?? 0) > 1 && <Select value={trainer?.id ?? ''} onChange={setTrainerId} options={trainers.data!.map(t => ({ value: t.id, label: t.title }))} />}
        >
          {trainer && (
            <>
              <p className="mb-4 text-sm text-fg-2">{trainer.description}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Dataset">
                  <Select className="w-full" value={data ?? ''} onChange={setData} options={(exports.data ?? []).map(e => ({ value: e.name, label: `${e.name} (${e.photos} photos)` }))} />
                </Field>
                {trainer.params.map(p => (
                  <Field key={p.name} label={p.flag} help={p.help ?? undefined}>
                    {p.kind === 'bool'
                      ? <Check checked={Boolean(values[p.name])} onChange={v => setValues({ ...values, [p.name]: v })}>{p.name}</Check>
                      : (
                          <input
                            className={inputClass}
                            type={p.kind === 'str' ? 'text' : 'number'}
                            step={p.kind === 'float' ? 'any' : 1}
                            value={values[p.name] === null || values[p.name] === undefined ? '' : String(values[p.name])}
                            placeholder={p.default === null ? 'default' : String(p.default)}
                            onChange={e => setValues({ ...values, [p.name]: e.target.value === '' ? null : p.kind === 'str' ? e.target.value : Number(e.target.value) })}
                          />
                        )}
                  </Field>
                ))}
              </div>
              <div className="mt-5 flex items-center gap-3">
                <Button variant="primary" disabled={!data || start.isPending} onClick={() => start.mutate()}>{start.isPending ? 'Starting…' : 'Start training'}</Button>
                <span className="text-xs text-fg-3">About 30 s an epoch on a laptop CPU for a month of stills.</span>
              </div>
              <ErrorBox error={start.error} />
            </>
          )}
        </Card>
        <Card title="Before you train">
          <ul className="list-disc space-y-2 pl-4 text-sm text-fg-2">
            <li><strong className="text-fg">Use a new version.</strong> Core keeps every analyser version's results apart; reusing one mixes two models' readings.</li>
            <li><strong className="text-fg">Give it its own revision.</strong> An uploaded model runs on the unit as <code>pod-state-&lt;revision&gt;</code>.</li>
            <li><strong className="text-fg">Read the scores for what they are.</strong> The rules agree with weak labels by construction, and synthetic scores say nothing about real seedlings. Evaluate against human labels taken after the training window.</li>
            <li>Photos and runs stay in Research's data folder; only aggregate numbers go in the weights file.</li>
          </ul>
        </Card>
      </div>
    </>
  )
}
