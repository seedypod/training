import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type MouseEvent } from 'react'
import { api, CLASSES, img, paths, type CaptureDetail, type Model, type Overview, type Predictions, type Reading, type SlotDetail } from '../api'
import { BottomSheet, daysSince, PodBox, ProbTable, ProbTooltip, useIsPhone, type ProbReader } from '../components/pod'
import { Button, Card, cx, ErrorBox, Loading, PageHeader, Segmented, Select, StateChip, Tag } from '../components/ui'
import { day, pct } from '../lib/format'
import { go, href } from '../lib/router'

const DARK = 0.12

type Overlay = 'label' | 'device' | 'model' | 'cover'

const SOURCE_TONE: Record<string, 'ok' | undefined> = { corrected: 'ok' }

function longWhen(ts: string, tz?: string): string {
  return new Date(ts).toLocaleString(undefined, { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

// One still: every pod's box coloured by the reader you pick, and a table of what each reader said.
export function StillViewer({ exp, cid, focus }: { exp: string, cid: string, focus: number | null }) {
  const detail = useQuery({ queryKey: ['capture', exp, cid], queryFn: () => api.get<CaptureDetail>(paths.capture(exp, cid)) })
  const overview = useQuery({ queryKey: ['overview', exp], queryFn: () => api.get<Overview>(paths.exp(exp)) })
  const models = useQuery({ queryKey: ['models'], queryFn: () => api.get<Model[]>('/api/models') })
  const [picked, setPicked] = useState<string | null>(null)
  const model = models.data?.find(m => m.id === picked) ?? models.data?.[0] ?? null
  const preds = useQuery({
    queryKey: ['predict', exp, cid, model ? [model.id] : []],
    queryFn: () => api.get<Predictions>(paths.predict(exp, cid, [model!.id])),
    enabled: !!model && !!detail.data?.photo,
  })
  const [overlay, setOverlay] = useState<Overlay>('label')
  const [hover, setHover] = useState<number | null>(null)
  const [selected, setSelected] = useState<number | null>(focus)
  const [sheet, setSheet] = useState<number | null>(null)
  const phone = useIsPhone()
  // Where the pointer is while it's over a pod (box or row); the tooltip follows it.
  const [pointer, setPointer] = useState<{ x: number, y: number } | null>(null)
  const enter = (slot: number) => (e: MouseEvent) => {
    setHover(slot)
    setPointer({ x: e.clientX, y: e.clientY })
  }
  const move = (e: MouseEvent) => setPointer({ x: e.clientX, y: e.clientY })
  const leave = () => {
    setHover(null)
    setPointer(null)
  }
  const pick = (slot: number) => {
    if (phone) setSheet(slot)
    else setSelected(s => (s === slot ? null : slot))
  }
  useEffect(() => setSelected(focus), [cid, focus])

  const d = detail.data
  const tz = overview.data?.unit?.timezone
  const local = (slot: number): Reading | null => {
    const p = model ? preds.data?.[model.id] : undefined
    return p && 'slots' in p ? p.slots[String(slot)] ?? null : null
  }
  const skipped = !!(model && preds.data?.[model.id] && 'dark' in preds.data[model.id])

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
      if (e.key === 'ArrowLeft' && d?.prev) go('captures', { cid: d.prev }, true)
      if (e.key === 'ArrowRight' && d?.next) go('captures', { cid: d.next }, true)
      if (e.key === 'Escape' && sheet === null) go('captures')
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [d?.prev, d?.next, sheet])

  if (detail.isLoading) return <Loading what="Reading the still" />
  if (detail.error) return <ErrorBox error={detail.error} onRetry={() => detail.refetch()} />
  if (!d) return null

  const analyzer = overview.data?.deviceAnalyzers.includes('pod-state') ? 'pod-state' : overview.data?.deviceAnalyzers[0] ?? 'pod-state'
  const unitVersion = d.slots.map(s => s.device[analyzer]?.version).find(v => v !== undefined)
  const unitName = `${analyzer}${unitVersion !== undefined ? `@${unitVersion}` : ''}`
  const unit = (s: SlotDetail): Reading | null => s.device[analyzer] ?? null
  const labelled = d.slots.filter(s => s.label).length
  const lit = (d.brightness ?? 1) >= DARK
  const camera = d.capture.camera === 'upper' ? 'Upper camera' : 'Lower camera'

  // What the box and tab show for the chosen reader: the state colour, the words and how sure it was.
  const call = (s: SlotDetail): { state: string | null, text: string, conf: number | null } => {
    if (overlay === 'label') return { state: s.label?.label ?? null, text: s.label?.label ?? '', conf: null }
    if (overlay === 'device') {
      const r = unit(s)
      return { state: r?.state ?? null, text: r?.state ?? '', conf: r?.confidence ?? null }
    }
    if (overlay === 'model') {
      const r = local(s.slot)
      return { state: r?.state ?? null, text: r?.state ?? '', conf: r?.confidence ?? null }
    }
    const c = s.cover['exg-otsu'] ?? null
    return { state: s.rules ?? null, text: c === null ? '' : pct(c, c < 0.1 ? 1 : 0).replace(' ', ''), conf: null }
  }
  const readersOf = (s: SlotDetail): ProbReader[] => [
    { name: `Unit · ${unitName}`, reading: unit(s) },
    ...(model ? [{ name: `Local · ${model.revision}`, reading: local(s.slot) }] : []),
  ]
  const slotOf = (n: number | null) => (n === null ? null : d.slots.find(s => s.slot === n) ?? null)
  const tipSlot = slotOf(hover)
  const sheetSlot = slotOf(sheet)

  const overlays: { value: Overlay, label: string }[] = [
    { value: 'label', label: 'Labels' },
    { value: 'device', label: `Unit · ${unitName}` },
    { value: 'model', label: model ? `Local · ${model.revision}` : 'Local model' },
    { value: 'cover', label: 'Leaf cover' },
  ]

  return (
    <>
      <nav aria-label="Breadcrumb" className="-mb-2 flex flex-wrap items-center gap-1.5 text-xs text-fg-3">
        <a className="text-link" href={href('captures')}>Stills</a>
        <span>/</span>
        <span>{camera}</span>
        <span>/</span>
        <span className="text-fg-2">{day(d.capture.ts, tz)}</span>
      </nav>
      <PageHeader
        title={`${camera} · ${longWhen(d.capture.ts, tz)}`}
        sub={(
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-mono text-xs break-all text-fg-2">{d.capture.id}</span>
            {d.file && <span className="font-mono text-xs break-all text-fg-3">{d.file}</span>}
            <span className="text-xs text-fg-3">brightness {d.brightness ?? '–'}</span>
            {d.photo && (lit ? <Tag tone="ok">light on</Tag> : <Tag title="Training and the models skip dark stills">light off</Tag>)}
            {labelled > 0 && <Tag>{labelled} labelled</Tag>}
          </span>
        )}
        actions={(
          <>
            <Button small kbd="←" disabled={!d.prev} onClick={() => d.prev && go('captures', { cid: d.prev }, true)}>Earlier</Button>
            <Button small kbd="→" disabled={!d.next} onClick={() => d.next && go('captures', { cid: d.next }, true)}>Later</Button>
            <Button small onClick={() => go('captures')}>All stills</Button>
          </>
        )}
      />
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <Card
          title="Colour by"
          actions={(
            // On a phone the segmented scrolls sideways rather than wrapping under the title.
            <div className="max-w-full overflow-x-auto [&>div]:max-w-none [&>div]:flex-nowrap">
              <Segmented value={overlay} onChange={setOverlay} label="Colour the boxes by" options={overlays} />
            </div>
          )}
          className="[&>header>div]:max-w-full [&>header>div]:min-w-0"
        >
          {d.photo
            ? (
                <div className="relative -mx-4 sm:mx-0">
                  <img src={img.still(exp, cid, 0)} alt={`${camera}, ${longWhen(d.capture.ts, tz)}`} className="block w-full sm:rounded-[6px]" />
                  {d.slots.map((s) => {
                    const c = call(s)
                    return (
                      <PodBox
                        key={s.slot}
                        box={s.box}
                        slot={s.slot}
                        state={c.state}
                        text={c.text}
                        conf={c.conf}
                        compact={phone}
                        on={hover === s.slot || selected === s.slot}
                        onEnter={phone ? undefined : enter(s.slot)}
                        onMove={phone ? undefined : move}
                        onLeave={phone ? undefined : leave}
                        onClick={() => pick(s.slot)}
                      />
                    )
                  })}
                </div>
              )
            : <p className="text-sm text-fg-2">No photo for this still here. Sync copies it off the unit.</p>}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
            {overlay === 'label' && <StateChip state="seeded" sm />}
            {CLASSES.map(c => <StateChip key={c} state={c} sm />)}
            <span className="text-fg-3">
              {overlay === 'cover' ? 'colour = what leaf cover alone says · tab = exg-otsu cover · white = no cover' : 'outlined tab = less sure · white = no call'}
            </span>
          </div>
          {overlay === 'model' && skipped && <p className="mt-2 text-xs text-fg-2">{model?.revision} skips this still: darker than its minimum brightness.</p>}
          {overlay === 'model' && !model && <p className="mt-2 text-xs text-fg-2">No local model yet. <a className="text-link" href={href('models')}>Add one →</a></p>}
          <ErrorBox error={preds.error} />
        </Card>
        <Card
          title="Each pod"
          sub={phone ? 'tap a pod for its probabilities' : 'hover · click to select'}
          flush
          actions={models.data?.length
            ? <Select value={model?.id ?? ''} onChange={setPicked} options={models.data.map(m => ({ value: m.id, label: `${m.revision} v${m.version}` }))} />
            : <a className="text-xs text-link" href={href('models')}>Add a model →</a>}
        >
          {phone
            ? (
                <ul>
                  {d.slots.map(s => (
                    <li key={s.slot} className="border-t border-line first:border-t-0">
                      <button type="button" className="w-full px-4 py-2.5 text-left" onClick={() => setSheet(s.slot)}>
                        <div className="flex items-baseline gap-2">
                          <span className="font-mono text-xs text-fg-2">{String(s.slot).padStart(2, '0')}</span>
                          <span className={cx('truncate text-[13px]', s.pod?.plant ? 'text-fg' : 'text-fg-3')}>{s.pod?.plant ?? 'empty pod'}</span>
                          <span className="flex-1" />
                          <span className="tabular text-xs text-fg-3">{pct(s.cover['exg-otsu'], 1)}</span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-fg-3">
                          <span className="inline-flex items-center gap-1">label <StateChip state={s.label?.label} sm /></span>
                          <span className="inline-flex items-center gap-1">unit <StateChip state={unit(s)?.state} conf={unit(s)?.confidence} sm /></span>
                          {model && <span className="inline-flex items-center gap-1">local <StateChip state={local(s.slot)?.state} conf={local(s.slot)?.confidence} sm /></span>}
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )
            : (
                <div className="overflow-x-auto">
                  <table className="w-full text-[13px]">
                    <thead className="text-left text-xs text-fg-3">
                      <tr>
                        <th className="py-2 pr-2 pl-4 font-normal">Pod</th>
                        <th className="py-2 pr-2 font-normal">Label</th>
                        <th className="py-2 pr-2 text-right font-normal" title="Leaf cover, exg-otsu">exg</th>
                        <th className="py-2 pr-2 text-right font-normal" title="Leaf cover, green-threshold">thr</th>
                        <th className="py-2 pr-2 font-normal">Unit</th>
                        {model && <th className="py-2 pr-4 font-normal">Local</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {d.slots.map(s => (
                        <tr
                          key={s.slot}
                          aria-selected={selected === s.slot}
                          className={cx(
                            'cursor-pointer border-t border-line',
                            selected === s.slot ? 'bg-active shadow-[inset_3px_0_0_var(--brand)]' : hover === s.slot && 'bg-active/60',
                          )}
                          onMouseEnter={enter(s.slot)}
                          onMouseMove={move}
                          onMouseLeave={leave}
                          onClick={() => pick(s.slot)}
                        >
                          <td className="py-1.5 pr-2 pl-4">
                            <a className="font-mono text-xs text-link" href={href('pod', { slot: s.slot, cid })} onClick={e => e.stopPropagation()}>{String(s.slot).padStart(2, '0')}</a>
                            <div className={cx('max-w-32 truncate text-xs', s.pod?.plant ? 'text-fg-2' : 'text-fg-3')}>{s.pod?.plant ?? 'empty pod'}</div>
                          </td>
                          <td className="py-1.5 pr-2"><StateChip state={s.label?.label} sm title={s.label?.source ?? undefined} /></td>
                          <td className="tabular py-1.5 pr-2 text-right text-xs whitespace-nowrap text-fg-2">{pct(s.cover['exg-otsu'], 1)}</td>
                          <td className="tabular py-1.5 pr-2 text-right text-xs whitespace-nowrap text-fg-3">{pct(s.cover['green-threshold'], 1)}</td>
                          <td className="py-1.5 pr-2"><StateChip state={unit(s)?.state} conf={unit(s)?.confidence} sm /></td>
                          {model && (
                            <td className="py-1.5 pr-4">
                              {preds.isLoading ? <span className="text-fg-3">…</span> : <StateChip state={local(s.slot)?.state} conf={local(s.slot)?.confidence} sm />}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
        </Card>
      </div>
      {!phone && tipSlot && pointer && (
        <ProbTooltip at={pointer}>
          <PodSummary exp={exp} cid={cid} slot={tipSlot} ts={d.capture.ts} tz={tz} />
          <div className="mt-3"><ProbTable readers={readersOf(tipSlot)} /></div>
        </ProbTooltip>
      )}
      {phone && sheetSlot && (
        <BottomSheet label={`Pod ${sheetSlot.slot}`} onClose={() => setSheet(null)}>
          <img src={img.crop(exp, cid, sheetSlot.slot, 320)} alt="" className="mb-3 aspect-square w-full max-w-64 rounded-[8px] bg-app object-cover" />
          <PodSummary exp={exp} cid={cid} slot={sheetSlot} ts={d.capture.ts} tz={tz} thumb={false} />
          <div className="mt-3"><ProbTable readers={readersOf(sheetSlot)} /></div>
          <a className="mt-4 inline-block text-[13px] text-link" href={href('pod', { slot: sheetSlot.slot, cid })}>Open pod {sheetSlot.slot} over time →</a>
        </BottomSheet>
      )}
    </>
  )
}

function PodSummary({ exp, cid, slot: s, ts, tz, thumb = true }: { exp: string, cid: string, slot: SlotDetail, ts: string, tz?: string, thumb?: boolean }) {
  const sown = s.pod?.plantedAt
  const n = daysSince(sown, ts, tz)
  return (
    <div className="flex gap-3">
      {thumb && <img src={img.crop(exp, cid, s.slot, 160)} alt="" className="size-20 shrink-0 rounded-[6px] bg-app object-cover" />}
      <div className="min-w-0 space-y-1 text-xs">
        <div className="text-[13px] font-semibold">Pod {s.slot}{s.pod?.plant ? ` · ${s.pod.plant}` : ' · empty pod'}</div>
        <div className="text-fg-3">{sown ? `sown ${day(`${sown.slice(0, 10)}T12:00:00Z`)}${n !== null && n >= 0 ? ` · day ${n}` : ''}` : 'nothing sown on record'}</div>
        <div className="flex flex-wrap items-center gap-1.5 text-fg-2">
          label
          {s.label
            ? (
                <>
                  <StateChip state={s.label.label} sm />
                  {s.label.source && <Tag tone={SOURCE_TONE[s.label.source]}>{s.label.source}</Tag>}
                </>
              )
            : <span className="text-fg-3">none</span>}
        </div>
        <div className="tabular text-fg-2">
          cover {pct(s.cover['exg-otsu'], 1)} <span className="text-fg-3">exg-otsu</span> · {pct(s.cover['green-threshold'], 1)} <span className="text-fg-3">green-threshold</span>
        </div>
      </div>
    </div>
  )
}
