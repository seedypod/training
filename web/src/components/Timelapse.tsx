import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Clapperboard, Download, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, paths, type Job, type Pod, type TimelapseDoc, type TimelapseScope } from '../api'
import { day, mb, num } from '../lib/format'
import { go } from '../lib/router'
import { Button, Card, Check, cx, ErrorBox, Field, inputClass, Loading, Segmented, Select, Suggest } from './ui'

// Timelapse videos (research/timelapse.py): a form that starts a `timelapse` run, and the run page's player.

type Props = {
  exp: string
  /** Where the form opens: a pod (with `slot`), one camera, or both stacked. */
  scope: TimelapseScope
  slot?: number
  pods?: Pod[]
  /** The export's first and last local day, YYYY-MM-DD. */
  first?: string
  last?: string
  /** A range to open with (the Stills page's picked day); a pod otherwise opens from sowing. */
  from?: string
  to?: string
  small?: boolean
}

export function TimelapseButton(props: Props) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button small={props.small} icon={<Clapperboard />} onClick={() => setOpen(true)}>Make timelapse</Button>
      {open && <TimelapseForm {...props} onClose={() => setOpen(false)} />}
    </>
  )
}

const clampDay = (d: string | null | undefined, first?: string, last?: string) =>
  !d ? '' : first && d < first ? first : last && d > last ? last : d

function TimelapseForm({ exp, scope: initial, slot: initialSlot, pods = [], first, last, from, to, onClose }: Props & { onClose: () => void }) {
  const qc = useQueryClient()
  const [scope, setScope] = useState<TimelapseScope>(initial)
  const [slot, setSlot] = useState(initialSlot ?? 22)
  const sown = pods.find(p => p.slot === slot)?.plantedAt?.slice(0, 10) ?? null
  const [start, setStart] = useState(from ?? (initial === 'pod' ? clampDay(sown, first, last) : ''))
  const [end, setEnd] = useState(to ?? '')
  const [sample, setSample] = useState<'all' | 'hour' | 'day'>('hour')
  const [fps, setFps] = useState<'6' | '12' | '24'>('12')
  const [normalise, setNormalise] = useState<'off' | 'exposure' | 'colour'>('off')
  const [mp4, setMp4] = useState(true)
  const [gif, setGif] = useState(true)
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])
  const run = useMutation({
    mutationFn: () => api.post<Job>('/api/timelapse', {
      export: exp,
      slot: scope === 'pod' ? slot : null,
      camera: scope === 'pod' ? null : scope,
      from: start || null,
      to: end || null,
      sample,
      fps: Number(fps),
      normalise,
      formats: [mp4 && 'mp4', gif && 'gif'].filter(Boolean),
    }),
    onSuccess: (job) => {
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      onClose()
      go('jobs', { id: job.id })
    },
  })
  const pickPod = (s: number) => {
    setSlot(s)
    const sownAt = pods.find(p => p.slot === s)?.plantedAt?.slice(0, 10)
    if (sownAt) setStart(clampDay(sownAt, first, last))
  }
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label="Make a timelapse">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/50" onClick={onClose} />
      <Card
        className="relative max-h-[90vh] w-full max-w-lg overflow-y-auto"
        title="Make a timelapse"
        sub="lit stills only · made here with ffmpeg"
        actions={<button type="button" aria-label="Close" onClick={onClose}><X className="size-4 text-fg-2" /></button>}
      >
        <div className="space-y-4">
          <div>
            <div className="mb-1 text-xs font-medium text-fg-2">What</div>
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                label="What"
                value={scope}
                onChange={setScope}
                options={[
                  { value: 'pod', label: 'Pod' },
                  { value: 'upper', label: 'Upper camera' },
                  { value: 'lower', label: 'Lower camera' },
                  { value: 'both', label: 'Both cameras' },
                ]}
              />
              {scope === 'pod' && (
                <Select
                  value={String(slot)}
                  onChange={v => pickPod(Number(v))}
                  options={Array.from({ length: 30 }, (_, i) => {
                    const p = pods.find(x => x.slot === i + 1)
                    return { value: String(i + 1), label: `Pod ${i + 1}${p?.plant ? ` · ${p.plant}` : ''}` }
                  })}
                />
              )}
            </div>
            <p className="mt-1 text-xs text-fg-3">
              {scope === 'pod'
                ? `The crop the models read, 480 px square, captioned with the day since sowing${sown ? ` (${day(`${sown}T12:00:00Z`)})` : ''}.`
                : scope === 'both' ? 'Upper above lower, one frame per capture round; a round with either camera dark or missing is left out.' : 'The whole frame, 960 px wide.'}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="From" help={scope === 'pod' && sown ? <button type="button" className="text-link" onClick={() => setStart(clampDay(sown, first, last))}>sowing</button> : 'empty: the first still'}>
              <input type="date" className={inputClass} value={start} min={first} max={last} onChange={e => setStart(e.target.value)} />
            </Field>
            <Field label="To" help="empty: the last still">
              <input type="date" className={inputClass} value={end} min={first} max={last} onChange={e => setEnd(e.target.value)} />
            </Field>
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-fg-2">Frames</div>
            <Segmented
              label="Frames"
              value={sample}
              onChange={setSample}
              options={[{ value: 'all', label: 'Every lit still' }, { value: 'hour', label: 'One an hour' }, { value: 'day', label: 'Brightest of each day' }]}
            />
          </div>
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
            <div>
              <div className="mb-1 text-xs font-medium text-fg-2">Frames a second</div>
              <Segmented label="Frames a second" value={fps} onChange={setFps} options={[{ value: '6', label: '6' }, { value: '12', label: '12' }, { value: '24', label: '24' }]} />
            </div>
            <div className="flex gap-4 pb-0.5">
              <Check checked={mp4} onChange={setMp4}>MP4</Check>
              <Check checked={gif} onChange={setGif}>GIF (480 px)</Check>
            </div>
          </div>
          <Suggest title="Even out the light">
            <Segmented
              label="Even out the light"
              value={normalise}
              onChange={setNormalise}
              options={[{ value: 'off', label: 'Off' }, { value: 'exposure', label: 'Exposure' }, { value: 'colour', label: 'Exposure + white balance' }]}
            />
            <p className="mt-1.5 text-xs text-fg-3">Scales each frame to the run's typical one, measured on the whole still (mostly white tower), so dimmed hours and auto-exposure don't flicker.</p>
          </Suggest>
          <ErrorBox error={run.error} title="Couldn't start it" />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="pri" icon={<Clapperboard />} disabled={run.isPending || (!mp4 && !gif)} onClick={() => run.mutate()}>Make timelapse</Button>
          </div>
        </div>
      </Card>
    </div>
  )
}

const fileUrl = (id: string, name: string, download = false) => `${paths.jobFile(id, name)}${download ? '?download=1' : ''}`

/** A finished timelapse run: the video and the GIF inline, each with its download. */
export function TimelapseView({ jobId }: { jobId: string }) {
  const doc = useQuery({ queryKey: ['timelapse', jobId], queryFn: () => api.get<TimelapseDoc>(paths.jobFile(jobId, 'timelapse.json')) })
  if (doc.isLoading) return <Loading what="Reading the timelapse" />
  if (doc.error) return <ErrorBox error={doc.error} />
  const d = doc.data!
  const skipped = Object.entries(d.skipped).sort((a, b) => b[1] - a[1])
  return (
    <Card
      title="Timelapse"
      sub={`${num(d.frames)} frames · ${d.fps} fps · ${d.seconds} s · ${d.size[0]} × ${d.size[1]}`}
      actions={(
        <>
          {d.files.mp4 !== undefined && <a href={fileUrl(jobId, 'timelapse.mp4', true)}><Button small icon={<Download />}>MP4 · {mb(d.files.mp4)}</Button></a>}
          {d.files.gif !== undefined && <a href={fileUrl(jobId, 'timelapse.gif', true)}><Button small icon={<Download />}>GIF · {mb(d.files.gif)}</Button></a>}
        </>
      )}
    >
      <div className={cx('grid items-start gap-4', d.files.mp4 !== undefined && d.files.gif !== undefined && 'lg:grid-cols-2')}>
        {d.files.mp4 !== undefined && (
          <figure>
            <video controls loop muted playsInline autoPlay src={fileUrl(jobId, 'timelapse.mp4')} className="max-h-[70vh] w-full rounded-ctl border border-line bg-app object-contain" />
            <figcaption className="mt-1 text-xs text-fg-3">MP4 · H.264</figcaption>
          </figure>
        )}
        {d.files.gif !== undefined && (
          <figure>
            <img src={fileUrl(jobId, 'timelapse.gif')} alt="The timelapse as a GIF" className="max-h-[70vh] w-full rounded-ctl border border-line bg-app object-contain" />
            <figcaption className="mt-1 text-xs text-fg-3">GIF · at most 480 px wide</figcaption>
          </figure>
        )}
      </div>
      <p className="mt-3 text-xs text-fg-2">
        {num(d.frames)} of {num(d.stills)} {d.of === 'rounds' ? 'capture rounds' : 'stills'} kept
        {skipped.length > 0 && <> · left out: {skipped.map(([why, n]) => `${num(n)} ${why}`).join(', ')}</>}
        {d.normalise !== 'off' && <> · evened out ({d.normalise === 'colour' ? 'exposure and white balance' : 'exposure'})</>}
      </p>
    </Card>
  )
}
