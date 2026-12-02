import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftRight, Check as Tick, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ListChecks, Undo2, Upload } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouse, type ReactNode } from 'react'
import { api, img } from '../api'
import type { DecisionResult, Labeller, ReviewGroup, ReviewItem, ReviewPage as Page, ReviewView, Trust } from '../api'
import { Confusion } from '../components/charts'
import { Button, Card, Check, Empty, ErrorBox, Loading, PageHeader, Segmented, StateChip, Suggest, Tag, cx, inputClass, stateColor } from '../components/ui'
import { day } from '../lib/format'
import { go, href, useRoute } from '../lib/router'
import { NoExport } from './Overview'

// Review labels (implementation doc §4): check a labeller's proposals in bulk before anything trains. Labeller A is
// reviewed, optionally against B. Pods are paged six at a time; every decision is one batch with one undo, appended to
// data/labels/ and never rewritten. The keyboard does everything: arrows move, Space selects, A/1-6/X decide, U undoes.

const LABELS = ['empty', 'seeded', 'sprouted', 'growing', 'ready', 'unhealthy'] as const
const ORDER = ['seeded', 'empty', 'sprouted', 'growing', 'ready', 'unhealthy', 'unclear']
const PER = 6
const SURE = 0.7

type Status = 'todo' | 'done' | 'all'
type Body = { labeller: string, action: 'accept' | 'set' | 'cant_tell', items?: string[], state?: string, bulk?: { kind: 'agreed' | 'safe', against?: string, classes?: string[] }, what: string }
type Batch = { batch: string, ids: string[], what: string }

const e = encodeURIComponent
const short = (name: string) => name.replace(/^claude-/, '').split('-')[0]
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '–' : `${Math.round(v * 100)}%`)
const pill = (ts: string) => new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).replace(',', '')
const sorted = (counts: Record<string, number>) => Object.entries(counts).sort(([x], [y]) => ORDER.indexOf(x) - ORDER.indexOf(y))
// Text fields and pickers keep their keys; a checkbox or file button doesn't, so the keys work again after a click on one.
const typing = (t: EventTarget | null) => (t instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'file'].includes(t.type)) || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLElement && t.isContentEditable)

/** Labellers are told apart by letter, never by colour: state and reader colours are taken. */
function Badge({ letter, lg }: { letter: 'A' | 'B', lg?: boolean }) {
  return (
    <span
      aria-label={`labeller ${letter}`}
      className={cx('inline-grid shrink-0 place-items-center bg-fg font-mono font-semibold text-app', lg ? 'size-[34px] rounded-[7px] text-[16px]' : 'size-4 rounded-[4px] text-[10px]')}
    >
      {letter}
    </span>
  )
}

export function ReviewPage({ exp }: { exp: string | null }) {
  const qc = useQueryClient()
  const { params } = useRoute()
  const sets = useQuery({ queryKey: ['labellers'], queryFn: () => api.get<Labeller[]>('/api/labels/labellers') })
  const names = useMemo(() => sets.data?.map(s => s.name) ?? [], [sets.data])
  const a = names.includes(params.get('a') ?? '') ? params.get('a')! : names[0] ?? null
  const b = params.get('b') && names.includes(params.get('b')!) && params.get('b') !== a ? params.get('b')! : ''
  const pick = (na: string | null, nb: string) => go('review', { a: na, b: nb }, true)

  const [rawView, setView] = useState<ReviewView>('all')
  const view: ReviewView = b ? rawView : 'all'
  const [status, setStatus] = useState<Status>('todo')
  const [proposed, setProposed] = useState('')
  const [differs, setDiffers] = useState(false)
  const [sure, setSure] = useState<'' | 'hi' | 'lo'>('')
  const [start, setStart] = useState(0)
  // Crops decided while this page is open: they stay, faded, until the page changes.
  const [keep, setKeep] = useState<Set<string>>(new Set())
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [focus, setFocus] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<string | null>(null)
  const [stack, setStack] = useState<Batch[]>([])
  const [toast, setToast] = useState<{ text: string, batch?: string } | null>(null)
  const [visited, setVisited] = useState<Set<number>>(new Set())
  const [importing, setImporting] = useState(false)
  const tiles = useRef(new Map<string, HTMLButtonElement>())

  const filters = `${exp}|${a}|${b}|${view}|${status}|${proposed}|${differs}|${sure}`
  useEffect(() => {
    setStart(0)
    setVisited(new Set())
  }, [filters])
  useEffect(() => {
    setKeep(new Set())
    setPicked(new Set())
    setAnchor(null)
  }, [filters, start])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 7000)
    return () => clearTimeout(t)
  }, [toast])

  const keepKey = [...keep].sort().join(',')
  const q = useQuery({
    queryKey: ['review-pods', exp, a, b, view, status, proposed, differs, sure, start, keepKey],
    queryFn: () => api.get<Page>(`/api/exports/${e(exp!)}/review/pods?${new URLSearchParams({
      labeller: a!, against: b, view, status, proposed, differs: String(differs), sure, start: String(start), per_page: String(PER), keep: keepKey,
    })}`),
    enabled: !!exp && !!a,
    placeholderData: keepPreviousData,
  })
  const trustA = useQuery({ queryKey: ['review-trust', exp, a], queryFn: () => api.get<Trust>(`/api/exports/${e(exp!)}/review/trust?labeller=${e(a!)}`), enabled: !!exp && !!a })
  const trustB = useQuery({ queryKey: ['review-trust', exp, b], queryFn: () => api.get<Trust>(`/api/exports/${e(exp!)}/review/trust?labeller=${e(b)}`), enabled: !!exp && !!b })

  const data = q.data
  const flat = useMemo(() => data?.groups.flatMap(g => g.items) ?? [], [data])
  const byId = useMemo(() => new Map(flat.map(t => [t.id, t])), [flat])
  const focused = focus ? byId.get(focus) ?? null : null
  useEffect(() => {
    if (view === 'agree' && data) setVisited(v => (v.has(data.index) ? v : new Set(v).add(data.index)))
  }, [view, data])
  // Keep a focus on the page: the first crop still to decide.
  useEffect(() => {
    if (flat.length && (!focus || !byId.has(focus))) setFocus((flat.find(t => !t.decision) ?? flat[0]).id)
  }, [flat, byId, focus])

  const refresh = () => {
    for (const key of ['review-pods', 'review-trust', 'labellers', 'timeline']) void qc.invalidateQueries({ queryKey: [key] })
  }
  const decide = useMutation({
    mutationFn: (body: Body) => api.post<DecisionResult>(`/api/exports/${e(exp!)}/review/decisions`, body),
    onSuccess: (r, body) => {
      if (r.batch) setStack(s => [...s, { batch: r.batch!, ids: r.ids, what: body.what }])
      const written = new Set(r.ids)
      setKeep(k => new Set([...k, ...flat.filter(t => written.has(t.id)).map(t => t.id)]))
      // Unclear proposals A can't accept stay selected, so they can be set by hand.
      setPicked(new Set(r.skipped))
      const last = Math.max(-1, ...flat.map((t, i) => (written.has(t.id) ? i : -1)))
      const next = flat.slice(last + 1).find(t => !t.decision && !written.has(t.id)) ?? flat.find(t => !t.decision && !written.has(t.id))
      if (next) setFocus(next.id)
      const skipped = r.skipped.length ? ` · ${r.skipped.length} unclear skipped, still selected` : ''
      setToast({ text: `${body.what}: ${r.written} ${r.written === 1 ? 'crop' : 'crops'}${skipped}`, batch: r.batch ?? undefined })
      refresh()
    },
  })
  const undo = useMutation({
    mutationFn: ({ batch, items }: { batch: string, items?: string[] }) => api.post<{ retracted: number }>('/api/labels/undo', { batch, items }),
    onSuccess: (r, { batch, items }) => {
      setStack(s => s.flatMap(x => (x.batch !== batch ? [x] : items ? (x.ids.length > items.length ? [{ ...x, ids: x.ids.filter(i => !items.includes(i)) }] : []) : [])))
      setToast({ text: `Undone: ${r.retracted} ${r.retracted === 1 ? 'decision' : 'decisions'} taken back (the log keeps both)` })
      refresh()
    },
  })
  const undoLast = () => {
    const last = stack.at(-1)
    if (last && !undo.isPending) undo.mutate({ batch: last.batch })
  }
  const session = useMemo(() => new Set(stack.map(s => s.batch)), [stack])

  const target = () => (picked.size ? flat.filter(t => picked.has(t.id)).map(t => t.id) : focus ? [focus] : [])
  const run = (body: Omit<Body, 'items'>) => {
    const items = target()
    if (!items.length || !a || decide.isPending) return
    decide.mutate({ ...body, items })
  }
  const accept = () => run({ labeller: a!, action: 'accept', what: view === 'disagree' ? `Took A (${short(a!)})` : 'Accepted' })
  const takeB = () => b && view === 'disagree' && run({ labeller: b, action: 'accept', what: `Took B (${short(b)})` })
  const setTo = (state: string) => run({ labeller: a!, action: 'set', state, what: `Set to ${state}` })
  const cantTell = () => run({ labeller: a!, action: 'cant_tell', what: 'Can\'t tell' })
  const bulk = (kind: 'agreed' | 'safe', classes?: string[]) => {
    if (!a || decide.isPending) return
    const what = kind === 'safe' ? 'Accepted the safe ones' : classes ? 'Accepted agreed empty & seeded' : 'Accepted all agreed'
    decide.mutate({ labeller: a, action: 'accept', bulk: { kind, against: b || undefined, classes }, what })
  }

  const moveTo = (id: string) => {
    setFocus(id)
    tiles.current.get(id)?.scrollIntoView({ block: 'nearest' })
  }
  // Left/right walk display order; up/down go to the nearest tile in the row above or below, across pod groups.
  const move = (dir: 'left' | 'right' | 'up' | 'down') => {
    if (!flat.length) return
    const i = Math.max(0, flat.findIndex(t => t.id === focus))
    if (dir === 'left' || dir === 'right') {
      moveTo(flat[Math.min(flat.length - 1, Math.max(0, i + (dir === 'right' ? 1 : -1)))].id)
      return
    }
    const cur = tiles.current.get(flat[i].id)?.getBoundingClientRect()
    if (!cur) return
    const rects = flat.map(t => ({ id: t.id, r: tiles.current.get(t.id)?.getBoundingClientRect() }))
      .filter((x): x is { id: string, r: DOMRect } => !!x.r && (dir === 'down' ? x.r.top > cur.top + 4 : x.r.top < cur.top - 4))
    if (!rects.length) return
    const row = dir === 'down' ? Math.min(...rects.map(x => x.r.top)) : Math.max(...rects.map(x => x.r.top))
    const mid = cur.left + cur.width / 2
    const best = rects.filter(x => Math.abs(x.r.top - row) < 4).sort((x, y) => Math.abs(x.r.left + x.r.width / 2 - mid) - Math.abs(y.r.left + y.r.width / 2 - mid))[0]
    moveTo(best.id)
  }
  const toggle = (id: string) => setPicked((p) => {
    const n = new Set(p)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    return n
  })
  const click = (id: string, ev: ReactMouse) => {
    if (ev.shiftKey && anchor) {
      const [x, y] = [flat.findIndex(t => t.id === anchor), flat.findIndex(t => t.id === id)]
      setPicked(p => new Set([...p, ...flat.slice(Math.min(x, y), Math.max(x, y) + 1).map(t => t.id)]))
      setFocus(id)
      return
    }
    toggle(id)
    setAnchor(id)
    if (!(ev.metaKey || ev.ctrlKey)) setFocus(id)
  }
  const selectPage = () => setPicked(new Set(flat.filter(t => !t.decision).map(t => t.id)))

  useEffect(() => {
    const on = (ev: KeyboardEvent) => {
      if (typing(ev.target) || ev.altKey) return
      const k = ev.key.toLowerCase()
      if ((ev.metaKey || ev.ctrlKey) && k === 'z' && !ev.shiftKey) undoLast()
      else if (ev.metaKey || ev.ctrlKey) return
      else if (k === 'arrowleft') move('left')
      else if (k === 'arrowright') move('right')
      else if (k === 'arrowup') move('up')
      else if (k === 'arrowdown') move('down')
      else if (k === ' ') focus && toggle(focus)
      else if (k === 'escape') setPicked(new Set())
      else if (ev.repeat) return
      else if (k === 's') selectPage()
      else if (k === 'a') accept()
      else if (k === 'b' && view === 'disagree') takeB()
      else if (k === 'x') cantTell()
      else if (k >= '1' && k <= '6') setTo(LABELS[Number(k) - 1])
      else if (k === 'u') undoLast()
      else return
      ev.preventDefault()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  })

  if (!exp) return <NoExport />
  if (sets.isLoading) return <Loading what="Reading labellers" />
  if (sets.data && !sets.data.length) {
    return (
      <>
        <PageHeader title="Review labels" sub="Check a labeller's proposals in bulk before anything trains." actions={<ImportAnswers />} />
        <Empty>
          No labeller has proposed anything yet. Make contact sheets with
          {' '}
          <code>python -m research.sheets --export {exp} --out data/sheets/pilot</code>
          , have a model (or a person) label them per the sheets' INSTRUCTIONS.md, then
          {' '}
          <code>python -m research.labels import --labeller NAME --sheets data/sheets/pilot answers.jsonl</code>
          .
        </Empty>
      </>
    )
  }
  const pages = data ? Math.max(1, Math.ceil(data.pods / PER)) : 1
  const agreeRate = data && b && (data.views.agree ?? 0) + (data.views.disagree ?? 0)
    ? (data.views.agree ?? 0) / ((data.views.agree ?? 0) + (data.views.disagree ?? 0))
    : null
  const busy = decide.isPending || undo.isPending

  return (
    <div className="flex flex-col gap-4 max-sm:pb-20">
      {/* 0. Models header */}
      <div className="flex flex-wrap items-stretch gap-3">
        <LabellerCard
          letter="A"
          kicker="Labeller · reviewing"
          name={a}
          names={names}
          onPick={n => pick(n, b === n ? '' : b)}
          trust={trustA.data}
          compare={b ? undefined : names.filter(n => n !== a)}
          onCompare={n => pick(a, n)}
        />
        {/* No comparison: the header is the A card alone. */}
        {b && (
          <div className="flex min-w-[150px] flex-[0_1_150px] flex-col items-center justify-center gap-1 rounded-card border border-line bg-surface px-3 py-3 text-center">
            <div className="tabular text-[30px] leading-none font-bold">{pct(agreeRate)}</div>
            <div className="text-xs text-fg-2">
              agree ·
              {' '}
              {data?.views.agree ?? 0}
              {' '}
              of
              {' '}
              {(data?.views.agree ?? 0) + (data?.views.disagree ?? 0)}
              {' '}
              crops
            </div>
            <Button small variant="ghost" icon={<ArrowLeftRight />} onClick={() => pick(b, a ?? '')}>Swap</Button>
          </div>
        )}
        {b && (
          <LabellerCard
            letter="B"
            kicker="Compared with"
            name={b}
            names={names.filter(n => n !== a)}
            onPick={n => pick(a, n)}
            trust={trustB.data}
            optional
          />
        )}
      </div>

      {/* 1. Header row */}
      <PageHeader
        title="Review labels"
        sub="Check a labeller's proposals in bulk before anything trains. Verified labels stay on this machine and train like the unit's own; the unit only ever gets the model."
        actions={<Button icon={<Upload />} onClick={() => setImporting(v => !v)} aria-expanded={importing}>Import answers…</Button>}
      />
      {importing && <ImportAnswers onDone={() => setImporting(false)} />}
      <ErrorBox error={sets.error ?? q.error ?? decide.error ?? undo.error} onRetry={() => void q.refetch()} />

      {/* 2. Progress */}
      {data && <Progress p={data.progress} />}

      {/* 3. Trust */}
      {a && trustA.data && <TrustCard name={a} t={trustA.data} />}

      {/* 4. View bar + banners */}
      {data && a && (
        <Card flush>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
            {b && (
              <label className="flex flex-wrap items-center gap-2 text-xs text-fg-3">
                Show
                <Segmented
                  label="Show"
                  value={view}
                  onChange={setView}
                  options={[
                    { value: 'disagree', label: 'Disagree', count: data.views.disagree ?? 0 },
                    { value: 'agree', label: 'Agree', count: data.views.agree ?? 0 },
                    { value: 'single', label: <>Only <Badge letter="A" /></>, count: data.views.single ?? 0 },
                    { value: 'all', label: 'All', count: data.views.all ?? 0 },
                  ]}
                />
              </label>
            )}
            <label className="flex flex-wrap items-center gap-2 text-xs text-fg-3">
              Status
              <Segmented label="Status" value={status} onChange={setStatus} options={[{ value: 'todo', label: 'To review' }, { value: 'done', label: 'Reviewed' }, { value: 'all', label: 'All' }]} />
            </label>
            <label className="flex flex-wrap items-center gap-2 text-xs text-fg-3">
              <Badge letter="A" />
              proposed
              <Segmented
                label="A proposed"
                value={proposed}
                onChange={setProposed}
                options={[{ value: '', label: 'Any', count: Object.values(data.counts).reduce((x, y) => x + y, 0) }, ...sorted(data.counts).map(([c, n]) => ({ value: c, label: c, count: n }))]}
              />
            </label>
            <span className="inline-flex items-center gap-2">
              <Check checked={differs} onChange={setDiffers}>Differs from your pod label</Check>
              <Tag tone="warn">{data.differs}</Tag>
            </span>
            <label className="flex flex-wrap items-center gap-2 text-xs text-fg-3">
              Sure
              <Segmented
                label="Sure"
                value={sure}
                onChange={setSure}
                options={[{ value: '', label: 'Any' }, { value: 'hi', label: `≥ ${SURE}`, count: data.sure.hi }, { value: 'lo', label: `< ${SURE}`, count: data.sure.lo }]}
              />
            </label>
            <span className="ml-auto text-xs text-fg-3">Sorted by pod, then time</span>
          </div>
          {view === 'agree' && data.agree && (
            <AgreeBanner
              agree={data.agree}
              looked={visited.size}
              pages={pages}
              busy={busy}
              onSafe={() => bulk('agreed', ['empty', 'seeded'])}
              onAll={() => bulk('agreed')}
            />
          )}
          {view === 'disagree' && data.disagree && <DisagreeBanner d={data.disagree} />}
        </Card>
      )}

      {/* 5. Legend */}
      <Legend />

      {/* 6. Optional bulk accept: never in Disagree, where every crop needs a look. */}
      {data && view !== 'disagree' && (
        <Suggest title="Bulk-accept the safe ones">
          <div className="flex flex-wrap items-center gap-3 text-[13px] text-fg-2">
            <span className="min-w-0 flex-[1_1_320px]">
              Accept every proposal that is empty or seeded at ≥
              {' '}
              {SURE}
              {' '}
              and matches your pod label on the same crop. One batch, one undo.
            </span>
            <Button small icon={<Tick />} disabled={!data.safe || busy} onClick={() => bulk('safe')}>
              Accept
              {' '}
              {data.safe}
              {' '}
              safe
            </Button>
          </div>
        </Suggest>
      )}

      {/* 7. Grid + focused crop */}
      {a && (
        <div className="flex flex-col gap-4 min-[1100px]:flex-row min-[1100px]:items-start">
          <div className="order-2 min-w-0 min-[1100px]:order-1 min-[1100px]:flex-[999_1_640px]">
            <ActionBar
              n={picked.size}
              disagree={view === 'disagree'}
              a={a}
              b={b}
              busy={busy}
              canUndo={!!stack.length}
              onClear={() => setPicked(new Set())}
              onSelectPage={selectPage}
              onAccept={accept}
              onTakeB={takeB}
              onSet={setTo}
              onCantTell={cantTell}
              onUndo={undoLast}
            />
            {q.isLoading && <Loading what="Reading proposals" tiles={12} />}
            {data && !data.groups.length && (
              <Empty>
                {status === 'todo' && data.progress.total ? 'Nothing left to review here. Change the view or the filters above.' : 'Nothing matches these filters.'}
              </Empty>
            )}
            <div className={cx('flex flex-col gap-3', q.isPlaceholderData && 'opacity-80')}>
              {data?.groups.map(g => (
                <PodGroup
                  key={g.pod}
                  g={g}
                  exp={exp}
                  view={view}
                  b={b}
                  picked={picked}
                  focus={focus}
                  session={session}
                  tiles={tiles.current}
                  onClick={click}
                  onSelectPod={() => setPicked(p => new Set([...p, ...g.items.filter(t => !t.decision).map(t => t.id)]))}
                  onUndo={(t) => t.decision?.batch && undo.mutate({ batch: t.decision.batch, items: [t.id] })}
                />
              ))}
            </div>
            {data && data.pods > 0 && (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-3 text-[13px]">
                <Button small icon={<ChevronLeft />} disabled={data.prev === null} onClick={() => setStart(data.prev ?? 0)}>Previous</Button>
                <span className="tabular text-fg-2">
                  pods
                  {' '}
                  {data.index + 1}
                  –
                  {data.index + data.groups.length}
                  {' '}
                  of
                  {' '}
                  {data.pods}
                </span>
                <Button small disabled={data.next === null} onClick={() => setStart(data.next ?? 0)}>
                  Next
                  {' '}
                  {PER}
                  {' '}
                  pods
                  <ChevronRight className="size-3.5" />
                </Button>
              </div>
            )}
          </div>
          <FocusPanel
            exp={exp}
            item={focused}
            group={data?.groups.find(g => g.items.some(t => t.id === focus)) ?? null}
            flat={flat}
            picked={picked}
            a={a}
            b={b}
            view={view}
            model={data?.model ?? null}
            busy={busy}
            onMove={move}
            onAccept={accept}
            onTakeB={takeB}
            onSet={setTo}
            onCantTell={cantTell}
          />
        </div>
      )}

      {toast && (
        <div role="status" className="fixed right-4 bottom-4 z-50 flex max-w-[calc(100vw-32px)] items-center gap-3 rounded-card border border-line-2 bg-active px-4 py-2.5 text-[13px] shadow-lg max-sm:bottom-20">
          <span>{toast.text}</span>
          {toast.batch && session.has(toast.batch) && (
            <Button small variant="ghost" icon={<Undo2 />} disabled={undo.isPending} onClick={() => undo.mutate({ batch: toast.batch! })}>Undo</Button>
          )}
        </div>
      )}
    </div>
  )
}

function LabellerCard({ letter, kicker, name, names, onPick, trust, optional, compare, onCompare }: {
  letter: 'A' | 'B'
  kicker: string
  name: string | null
  names: string[]
  onPick: (name: string) => void
  trust: Trust | undefined
  optional?: boolean
  compare?: string[]
  onCompare?: (name: string) => void
}) {
  const options = [...(optional ? [{ value: '', label: 'No comparison' }] : []), ...names.map(n => ({ value: n, label: n }))]
  const total = trust?.total ?? 0
  const g = trust?.gold
  return (
    <section className={cx('min-w-0 rounded-card border border-line bg-surface px-4 py-3', name ? 'flex-[1_1_340px]' : 'flex-[0_1_260px]')}>
      <div className="mb-2 flex items-center gap-2">
        <span className="sp-overline">{kicker}</span>
        <span className="flex-1" />
        {/* With no B, comparing is a quiet picker here rather than an empty second card. */}
        {compare && compare.length > 0 && onCompare && (
          <select
            value=""
            onChange={ev => onCompare(ev.target.value)}
            aria-label="Compare with"
            className="h-6 rounded-ctl border border-line-2 bg-transparent px-1.5 text-xs text-fg-2 outline-none hover:text-fg focus:border-fg-3"
          >
            <option value="">Compare with…</option>
            {compare.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        )}
      </div>
      <div className="flex items-center gap-3">
        <Badge letter={letter} lg />
        <select
          value={name ?? ''}
          onChange={ev => onPick(ev.target.value)}
          aria-label={`Labeller ${letter}`}
          className="h-9 min-w-0 flex-1 truncate rounded-ctl border border-transparent bg-transparent font-mono text-[17px] text-fg outline-none hover:border-line-2 focus:border-fg-3"
        >
          {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {name && trust && (
          <span className="tabular shrink-0 text-xs text-fg-2">
            reviewed
            {' '}
            {trust.reviewed}
            {' '}
            /
            {' '}
            {total}
          </span>
        )}
      </div>
      {name && trust && total > 0 && (
        <>
          <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-app">
            {sorted(trust.counts).map(([c, n]) => (
              <span
                key={c}
                title={`${c} ${n}`}
                style={{
                  width: `${(n / total) * 100}%`,
                  background: c === 'seeded' ? `repeating-linear-gradient(45deg, var(--empty) 0 2px, transparent 2px 5px)` : c === 'unclear' ? 'var(--line2)' : stateColor(c),
                }}
              />
            ))}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-fg-2">
            {sorted(trust.counts).map(([c, n]) => (
              <span key={c} className="inline-flex items-center gap-1">
                <span
                  className="size-2 rounded-full"
                  style={c === 'seeded' || c === 'unclear' ? { boxShadow: `inset 0 0 0 1.5px ${stateColor(c)}` } : { background: stateColor(c) }}
                />
                {c}
                <span className="tabular text-fg-3">{n}</span>
              </span>
            ))}
          </div>
          <div className="mt-2.5 rounded-ctl bg-warnbg/60 px-2.5 py-1.5 text-xs text-fg-2">
            {g
              ? (
                  <span className="flex flex-wrap gap-x-3 gap-y-0.5">
                    <span>
                      matched your labels
                      {' '}
                      <b className="text-fg">{pct(g.exact)}</b>
                    </span>
                    <span>
                      unclear
                      {' '}
                      <b className="text-fg">{g.unclear}</b>
                    </span>
                    {(['sprouted', 'growing'] as const).filter(c => g.recall[c]).map(c => (
                      <span key={c}>
                        {c}
                        {' '}
                        found
                        {' '}
                        <b className={g.recall[c].found < g.recall[c].of ? 'text-danger' : 'text-fg'}>
                          {g.recall[c].found}
                          /
                          {g.recall[c].of}
                        </b>
                      </span>
                    ))}
                  </span>
                )
              : (
                  <span>
                    Not scored against your pod labels yet ·
                    {' '}
                    <code className="font-mono">sheets --gold</code>
                    {' '}
                    · Score it once its sheets include crops you labelled.
                  </span>
                )}
          </div>
        </>
      )}
    </section>
  )
}

function Progress({ p }: { p: Page['progress'] }) {
  const w = (n: number) => `${(n / Math.max(1, p.total)) * 100}%`
  return (
    <div>
      <div className="mb-1.5 flex flex-wrap justify-between gap-x-4 gap-y-1 text-[13px]">
        <span>
          <b>{p.reviewed}</b>
          {' '}
          of
          {' '}
          {p.total}
          {' '}
          reviewed
          <span className="text-fg-2">
            {' · '}
            {p.accepted}
            {' '}
            accepted ·
            {' '}
            {p.changed}
            {' '}
            changed ·
            {' '}
            {p.cantTell}
            {' '}
            can't tell
          </span>
        </span>
        <span className="text-xs text-fg-3">
          verified labels go to
          {' '}
          <code className="font-mono">data/labels/</code>
          {' '}
          · append-only
        </span>
      </div>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-active" role="img" aria-label={`${p.accepted} accepted, ${p.changed} changed, ${p.cantTell} can't tell of ${p.total}`}>
        <span className="bg-ok" style={{ width: w(p.accepted) }} />
        <span className="bg-warn" style={{ width: w(p.changed) }} />
        <span className="bg-danger" style={{ width: w(p.cantTell) }} />
      </div>
    </div>
  )
}

function MiniStat({ label, value, sub, tone }: { label: string, value: ReactNode, sub?: ReactNode, tone?: 'bad' }) {
  return (
    <div className="min-w-0">
      <div className="sp-overline">{label}</div>
      <div className={cx('tabular text-[22px] leading-tight font-bold', tone === 'bad' && 'text-danger')}>{value}</div>
      {sub && <div className="text-xs text-fg-3">{sub}</div>}
    </div>
  )
}

function TrustCard({ name, t }: { name: string, t: Trust }) {
  const g = t.gold
  if (!g) {
    return (
      <Card title={`How far to trust ${name}`}>
        <p className="text-[13px] text-fg-2">
          No overlap with your labels yet — run sheets with
          {' '}
          <code className="font-mono">--gold</code>
          {' '}
          to measure this labeller.
        </p>
      </Card>
    )
  }
  // What it mostly called, among the crops it did call.
  const cols = g.classes.map(c => [c, g.classes.reduce((s, r) => s + (g.matrix[r]?.[c] ?? 0), 0)] as const)
  const calls = cols.reduce((s, [, n]) => s + n, 0)
  const top = [...cols].sort((x, y) => y[1] - x[1])[0]
  const found = (c: string) => g.recall[c]
  return (
    <Card
      title={`How far to trust ${name}`}
      sub={`on the ${g.crops} crops you'd already labelled on the pod`}
      actions={<a className="text-xs text-link" href={href('models')}>Score models in Evaluate →</a>}
    >
      <div className="flex flex-wrap gap-6">
        <div className="grid min-w-0 flex-[1_1_320px] grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
          <MiniStat label="matched overall" value={pct(g.exact)} sub={`of ${g.crops} crops`} />
          <MiniStat label="said unclear" value={g.unclear} sub="left out below" />
          <MiniStat label="matched where it called" value={pct(g.modelClasses)} sub={top && calls && top[1] / calls > 0.5 ? `mostly ${top[0]}` : 'seeded counts as empty'} />
          {(['sprouted', 'growing'] as const).map(c => (
            <MiniStat
              key={c}
              label={`${c} found`}
              value={found(c) ? `${found(c).found} / ${found(c).of}` : '–'}
              tone={found(c) && found(c).found < found(c).of * 0.75 ? 'bad' : undefined}
              sub={found(c) ? `${found(c).of - found(c).found} missed` : 'none labelled'}
            />
          ))}
          <MiniStat label={`right when ≥ ${SURE} sure`} value={pct(g.sure.rate)} sub={`${g.sure.right} of ${g.sure.n} calls`} />
        </div>
        <div className="min-w-0 flex-[0_1_auto]">
          <Confusion matrix={g.matrix} classes={g.classes} rowLabel="yours" colLabel={short(name)} />
        </div>
      </div>
      <p className="mt-4 rounded-ctl border border-warn/40 bg-warnbg px-3 py-2 text-[13px] text-warn">
        A first pass to review, not labels to trust. Accept the empties in bulk; look hard at every sprouted and growing call.
        Nothing trains until you verify it.
      </p>
    </Card>
  )
}

function AgreeBanner({ agree, looked, pages, busy, onSafe, onAll }: {
  agree: NonNullable<Page['agree']>
  looked: number
  pages: number
  busy: boolean
  onSafe: () => void
  onAll: () => void
}) {
  return (
    <div className="flex flex-wrap items-start gap-4 border-t border-line bg-okbg/40 px-4 py-3">
      <div className="min-w-0 flex-[1_1_360px]">
        <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold">
          <Badge letter="A" />
          <Badge letter="B" />
          Both labellers agree on
          {' '}
          {agree.total}
          {' · '}
          {agree.todo}
          {' '}
          left to accept
        </div>
        <p className="mt-1 text-xs text-fg-2">Agreement isn't proof: two models can share a blind spot. Look through a page or two before accepting in bulk.</p>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {sorted(agree.byClass).map(([c, n]) => (
            <span key={c} className="inline-flex items-center gap-1">
              <StateChip state={c} sm />
              <span className="tabular text-xs text-fg-2">{n}</span>
            </span>
          ))}
        </div>
        <p className="mt-1 text-xs text-fg-3">
          {agree.bothUnclear}
          {' '}
          both unclear are never bulk-accepted ·
          {' '}
          {agree.reviewed}
          {' '}
          already reviewed
        </p>
      </div>
      <div className="flex flex-col items-start gap-1.5">
        <div className="flex flex-wrap gap-2">
          <Button small disabled={!agree.safe || busy} onClick={onSafe}>
            Accept
            {' '}
            {agree.safe}
            {' '}
            agreed empty & seeded
          </Button>
          <Button small variant="pri" disabled={!agree.todo || busy} onClick={onAll}>
            Accept all
            {' '}
            {agree.todo}
            {' '}
            agreed
          </Button>
        </div>
        <span className="text-[11px] text-fg-3">
          You've looked at
          {' '}
          {looked}
          {' '}
          of
          {' '}
          {pages}
          {' '}
          {pages === 1 ? 'page' : 'pages'}
          {' '}
          · one undo for the whole batch
        </span>
      </div>
    </div>
  )
}

function DisagreeBanner({ d }: { d: NonNullable<Page['disagree']> }) {
  return (
    <div className="border-t border-warn/40 bg-warnbg px-4 py-3 text-[13px]">
      <div className="font-semibold text-warn">
        {d.total}
        {' '}
        crops where A and B disagree
        {d.total !== d.todo && ` · ${d.todo} left`}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-2">
        {d.kinds.slice(0, 4).map(k => (
          <span key={`${k.a}-${k.b}`} className="inline-flex items-center gap-1">
            <span className="tabular font-semibold text-fg">{k.n}</span>
            <Badge letter="A" />
            {k.a}
            {' / '}
            <Badge letter="B" />
            {k.b}
          </span>
        ))}
        <span className="text-fg-3">No bulk accept here: take A, take B or set each one.</span>
      </div>
    </div>
  )
}

function Legend() {
  const ring = (c: string) => <span className="size-2.5 rounded-full" style={{ boxShadow: `inset 0 0 0 1.5px ${c}` }} />
  const box = (cls: string) => <span className={cx('size-3 rounded-[3px] border-2', cls)} />
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-3">
      <span className="inline-flex items-center gap-1.5">{ring('var(--empty)')}seeded ring = trains as empty</span>
      <span className="inline-flex items-center gap-1.5">{ring('var(--t3)')}unclear ring = labeller couldn't tell</span>
      <span className="inline-flex items-center gap-1.5">{box('border-warn')}wheat outline = differs from your pod label</span>
      <span className="inline-flex items-center gap-1.5">{box('border-brand')}brand outline = selected</span>
      <span className="inline-flex items-center gap-1.5"><span className="size-3 rounded-[3px] bg-fg-3 opacity-50" />faded = decided (undo until you leave)</span>
    </div>
  )
}

function ActionBar({ n, disagree, a, b, busy, canUndo, onClear, onSelectPage, onAccept, onTakeB, onSet, onCantTell, onUndo }: {
  n: number
  disagree: boolean
  a: string
  b: string
  busy: boolean
  canUndo: boolean
  onClear: () => void
  onSelectPage: () => void
  onAccept: () => void
  onTakeB: () => void
  onSet: (s: string) => void
  onCantTell: () => void
  onUndo: () => void
}) {
  const off = !n || busy
  return (
    <div className="sticky top-[60px] z-20 mb-3 flex flex-wrap items-center gap-2 rounded-card border border-line-2 bg-active px-3 py-2 shadow-[0_4px_16px_rgba(0,0,0,.25)] sm:top-2">
      <span className="tabular min-w-[78px] text-[13px] font-semibold">
        {n}
        {' '}
        selected
      </span>
      <Button small kbd="S" onClick={onSelectPage}>Select page</Button>
      <Button small variant="ghost" disabled={!n} onClick={onClear}>Clear</Button>
      <span className="mx-1 h-5 w-px bg-line-2 max-sm:hidden" />
      {disagree
        ? (
            <>
              <Button small variant="pri" kbd="A" disabled={off} onClick={onAccept}>
                Take A ·
                {' '}
                {short(a)}
              </Button>
              <Button small kbd="B" disabled={off} onClick={onTakeB}>
                Take B ·
                {' '}
                {short(b)}
              </Button>
            </>
          )
        : <Button small variant="pri" kbd="A" disabled={off} onClick={onAccept}>Accept proposed</Button>}
      {/* On a phone the six labels live in the bottom sheet, so the bar stays two rows. */}
      {LABELS.map((l, i) => <Button key={l} small kbd={String(i + 1)} disabled={off} onClick={() => onSet(l)} className="max-sm:hidden">{l}</Button>)}
      <Button small variant="danger" kbd="X" disabled={off} onClick={onCantTell}>Can't tell</Button>
      <Button small variant="ghost" kbd="U" icon={<Undo2 />} disabled={!canUndo || busy} onClick={onUndo}>Undo</Button>
      <span className="flex-1" />
      <span className="text-[11px] text-fg-3 max-md:hidden">S select page · ⇧-click range · ←→↑↓ move · Space select</span>
    </div>
  )
}

function PodGroup({ g, exp, view, b, picked, focus, session, tiles, onClick, onSelectPod, onUndo }: {
  g: ReviewGroup
  exp: string
  view: ReviewView
  b: string
  picked: Set<string>
  focus: string | null
  session: Set<string>
  tiles: Map<string, HTMLButtonElement>
  onClick: (id: string, ev: ReactMouse) => void
  onSelectPod: () => void
  onUndo: (t: ReviewItem) => void
}) {
  return (
    <section className="rounded-card border border-line bg-surface" aria-label={`Pod ${g.pod}`}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-3 py-2 text-[13px]">
        <button type="button" title="Select this pod's undecided crops" aria-label={`Select pod ${g.pod}`} onClick={onSelectPod} className="grid size-6 place-items-center rounded-ctl border border-line-2 text-fg-2 hover:bg-active hover:text-fg">
          <ListChecks className="size-3.5" />
        </button>
        <span className="font-mono text-[13px] font-medium">{String(g.pod).padStart(2, '0')}</span>
        <span className="font-semibold">{g.plant ?? 'empty pod'}</span>
        <span className="text-xs text-fg-3">{g.sown ? `sown ${day(g.sown)}` : 'not planted'}</span>
        {g.podLabel && (
          <span className="inline-flex items-center gap-1.5 text-xs text-fg-3">
            your pod label
            <StateChip state={g.podLabel.state} sm title={`labelled ${day(g.podLabel.at)}`} />
          </span>
        )}
        {g.differs ? <Tag tone="warn">{g.differs} differ from your pod label</Tag> : <Tag tone="ok">all agree</Tag>}
        <span className="flex-1" />
        <span className="text-xs text-fg-3">
          {g.n}
          {' '}
          {g.n === 1 ? 'crop' : 'crops'}
          {g.minGapHours !== null && ` · one every ≥${g.minGapHours < 1 ? g.minGapHours : Math.floor(g.minGapHours)} h`}
        </span>
      </header>
      <div className="flex flex-wrap gap-2 p-3">
        {g.items.map(t => (
          <Tile
            key={t.id}
            t={t}
            exp={exp}
            view={view}
            b={b}
            on={picked.has(t.id)}
            focused={focus === t.id}
            undoable={!!t.decision?.batch && session.has(t.decision.batch)}
            refFn={(el) => {
              if (el) tiles.set(t.id, el)
              else tiles.delete(t.id)
            }}
            onClick={ev => onClick(t.id, ev)}
            onUndo={() => onUndo(t)}
          />
        ))}
      </div>
    </section>
  )
}

function Proposal({ letter, label, conf }: { letter: 'A' | 'B', label: string, conf: number | null }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <Badge letter={letter} />
      <StateChip state={label} conf={conf} sm />
    </span>
  )
}

function Tile({ t, exp, view, b, on, focused, undoable, refFn, onClick, onUndo }: {
  t: ReviewItem
  exp: string
  view: ReviewView
  b: string
  on: boolean
  focused: boolean
  undoable: boolean
  refFn: (el: HTMLButtonElement | null) => void
  onClick: (ev: ReactMouse) => void
  onUndo: () => void
}) {
  const d = t.decision
  const both = b && t.other && t.other.label === t.proposal
  const outcome = d ? (d.label === null ? 'can\'t tell' : d.label === t.proposal ? '✓ accepted' : `✓ set to ${d.label}`) : null
  return (
    <div className="flex w-[148px] flex-col">
      <button
        type="button"
        ref={refFn}
        aria-pressed={on}
        aria-label={`Pod ${t.slot}, ${pill(t.ts)}, proposed ${t.proposal}${d ? `, ${outcome}` : ''}`}
        onClick={onClick}
        className={cx(
          'scroll-mt-28 rounded-[8px] border-2 bg-app p-1 text-left outline-none',
          on || focused ? 'border-brand' : t.differs ? 'border-warn' : 'border-line hover:border-line-2',
        )}
        style={focused ? { boxShadow: '0 0 0 3px var(--okbg)' } : undefined}
      >
        <div className={cx('relative', d && 'opacity-50')}>
          <img loading="lazy" src={img.crop(exp, t.captureId, t.slot, 296)} alt="" className="aspect-square w-full rounded-[5px] bg-active object-cover" />
          <span className="absolute bottom-1 left-1 rounded-[4px] px-1 font-mono text-[10.5px] text-[#efe8da]" style={{ background: 'rgba(17,16,12,.78)' }}>{pill(t.ts)}</span>
          <span className={cx('absolute top-1 right-1 grid size-5 place-items-center rounded-[5px] border-2', on ? 'border-brand bg-brand text-brandink' : 'border-white/80 bg-black/30')}>
            {on && <Tick className="size-3.5" strokeWidth={3} />}
          </span>
        </div>
        <div className={cx('mt-1 flex flex-col gap-0.5', d && 'opacity-50')}>
          {view === 'disagree' && t.other
            ? (
                <>
                  <Proposal letter="A" label={t.proposal} conf={t.confidence} />
                  <Proposal letter="B" label={t.other.label} conf={t.other.confidence} />
                </>
              )
            : (
                <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
                  <StateChip state={t.proposal} conf={t.confidence} sm />
                  <span className="inline-flex gap-px">
                    <Badge letter="A" />
                    {both && <Badge letter="B" />}
                  </span>
                </span>
              )}
          {view !== 'disagree' && b && t.other && !both && <Proposal letter="B" label={t.other.label} conf={t.other.confidence} />}
        </div>
        {t.differs && t.podLabel && (
          <div className="mt-0.5 truncate text-[11px] text-warn">
            ⚑ your pod label:
            {' '}
            {t.podLabel.state}
          </div>
        )}
      </button>
      {outcome && (
        <div className="mt-0.5 flex items-center gap-1.5 px-1 text-[11px]">
          <span className={d!.label === null ? 'text-fg-2' : 'text-ok'}>{outcome}</span>
          {undoable && <button type="button" className="text-link underline-offset-2 hover:underline" onClick={onUndo}>undo</button>}
        </div>
      )}
    </div>
  )
}

function Kv({ k, mark, children }: { k: ReactNode, mark?: string, children: ReactNode }) {
  return (
    <>
      <dt className="flex items-center gap-1.5 text-xs text-fg-3">
        {mark && <span className="h-3 w-[3px] rounded-full" style={{ background: mark }} />}
        {k}
      </dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">{children}</dd>
    </>
  )
}

function FocusPanel({ exp, item, group, flat, picked, a, b, view, model, busy, onMove, onAccept, onTakeB, onSet, onCantTell }: {
  exp: string
  item: ReviewItem | null
  group: ReviewGroup | null
  flat: ReviewItem[]
  picked: Set<string>
  a: string
  b: string
  view: ReviewView
  model: Page['model']
  busy: boolean
  onMove: (dir: 'left' | 'right') => void
  onAccept: () => void
  onTakeB: () => void
  onSet: (s: string) => void
  onCantTell: () => void
}) {
  const [open, setOpen] = useState(false)
  const sel = item ? flat.filter(t => picked.has(t.id)).findIndex(t => t.id === item.id) : -1
  const head = picked.size ? (sel >= 0 ? `${sel + 1} of ${picked.size} selected` : `${picked.size} selected`) : 'nothing selected'
  const many = picked.size > 1
  const notes = item ? [{ letter: 'A' as const, text: item.note }, { letter: 'B' as const, text: b ? item.other?.note : null }].filter(n => n.text) : []
  return (
    <aside
      aria-label="Focused crop"
      className={cx(
        'order-1 min-w-0 rounded-card border border-line bg-surface min-[1100px]:sticky min-[1100px]:top-2 min-[1100px]:order-2 min-[1100px]:flex-[1_1_320px] min-[1100px]:self-start',
        'max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-30 max-sm:max-h-[70vh] max-sm:overflow-y-auto max-sm:rounded-b-none max-sm:shadow-[0_-8px_24px_rgba(0,0,0,.35)]',
      )}
    >
      <header className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">Focused crop</h2>
        <span className="truncate text-xs text-fg-3">
          ·
          {' '}
          {head}
        </span>
        <span className="flex-1" />
        <Button small variant="ghost" aria-label="Previous crop" icon={<ChevronLeft />} onClick={() => onMove('left')} />
        <Button small variant="ghost" aria-label="Next crop" icon={<ChevronRight />} onClick={() => onMove('right')} />
        <Button small variant="ghost" className="sm:hidden" aria-label={open ? 'Collapse' : 'Expand'} icon={open ? <ChevronDown /> : <ChevronUp />} onClick={() => setOpen(o => !o)} />
      </header>
      {!item && <p className="px-4 py-6 text-[13px] text-fg-3">Nothing on this page.</p>}
      {item && (
        <div className={cx('p-4 sm:max-[1099px]:flex sm:max-[1099px]:gap-4', !open && 'max-sm:hidden')}>
          <img
            src={img.crop(exp, item.captureId, item.slot, 480)}
            alt={`Pod ${item.slot} at ${pill(item.ts)}`}
            className="aspect-square w-full rounded-[8px] bg-app object-cover max-sm:mx-auto max-sm:w-44 sm:max-[1099px]:w-56 sm:max-[1099px]:flex-none"
          />
          <div className="mt-3 min-w-0 sm:max-[1099px]:mt-0 sm:max-[1099px]:flex-1">
            <div className="text-[15px] font-semibold">
              Pod
              {' '}
              {String(item.slot).padStart(2, '0')}
              {' · '}
              {item.plant ?? group?.plant ?? 'empty pod'}
            </div>
            <div className="text-xs text-fg-2">
              {pill(item.ts)}
              {item.day !== null && ` · day ${item.day} since sowing`}
              {' · '}
              {item.camera}
              {' '}
              camera
            </div>
            <dl className="mt-3 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
              <Kv k="Proposed">
                <Proposal letter="A" label={item.proposal} conf={item.confidence} />
                <span className="truncate font-mono text-[11px] text-fg-3">{a}</span>
              </Kv>
              {b && item.other && (
                <Kv k="Compared">
                  <Proposal letter="B" label={item.other.label} conf={item.other.confidence} />
                  <span className="truncate font-mono text-[11px] text-fg-3">{b}</span>
                </Kv>
              )}
              <Kv k="Your pod label">
                {item.podLabel
                  ? (
                      <>
                        <StateChip state={item.podLabel.state} sm />
                        <span className="text-fg-3">{day(item.podLabel.at)}</span>
                        {item.differs && <Tag tone="warn">differs</Tag>}
                      </>
                    )
                  : <span className="text-fg-3">not labelled</span>}
              </Kv>
              <Kv k="Unit pod-state" mark="var(--r-unit)">
                {item.unit ? <StateChip state={item.unit.state} conf={item.unit.p} sm /> : <span className="text-fg-3">no reading</span>}
              </Kv>
              <Kv k={model ? <span title={model.id}>Local · {model.revision}</span> : 'Local model'} mark="var(--r-new)">
                {item.local
                  ? <StateChip state={item.local.state} conf={item.local.p} sm />
                  : <span className="text-fg-3">{!model ? 'no model here' : !model.cached ? 'not run yet — open Timeline with it' : 'skipped (dark)'}</span>}
              </Kv>
              <Kv k="Leaf cover">
                <span className="tabular">{item.cover === null ? '–' : `${(item.cover * 100).toFixed(1)}%`}</span>
                <span className="text-fg-3">exg-otsu</span>
              </Kv>
            </dl>
            {notes.length > 0 && (
              <div className="mt-3 flex flex-col gap-1 rounded-ctl border border-line bg-app px-3 py-2 text-xs">
                <div className="sp-overline">{notes.length > 1 ? 'Labellers\' notes' : 'Labeller\'s note'}</div>
                {notes.map(n => (
                  <div key={n.letter} className="flex items-start gap-1.5">
                    <Badge letter={n.letter} />
                    <span className="min-w-0">{n.text}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-3 flex flex-col gap-2">
              {view === 'disagree' && item.other
                ? (
                    <div className="grid grid-cols-2 gap-2">
                      <Button variant="pri" kbd="A" disabled={busy || item.proposal === 'unclear'} onClick={onAccept} className="justify-center">
                        Take A ·
                        {' '}
                        {short(a)}
                      </Button>
                      <Button kbd="B" disabled={busy || item.other.label === 'unclear'} onClick={onTakeB} className="justify-center">
                        Take B ·
                        {' '}
                        {short(b)}
                      </Button>
                    </div>
                  )
                : (
                    <Button variant="pri" kbd="A" disabled={busy || (!many && item.proposal === 'unclear')} onClick={onAccept} className="w-full justify-center">
                      {many ? `Accept proposed for ${picked.size}` : item.proposal === 'unclear' ? 'Unclear: nothing to accept' : `Accept ${item.proposal}`}
                    </Button>
                  )}
              <div className="grid grid-cols-3 gap-1.5">
                {LABELS.map((l, i) => <Button key={l} small kbd={String(i + 1)} disabled={busy} onClick={() => onSet(l)} className="justify-center">{l}</Button>)}
              </div>
              <Button small variant="danger" kbd="X" disabled={busy} onClick={onCantTell} className="justify-center">Can't tell</Button>
              {many && <p className="text-[11px] text-fg-3">Buttons and keys apply to the {picked.size} selected crops.</p>}
            </div>
            <a className="mt-3 inline-block text-xs text-link" href={href('captures', { cid: item.captureId, slot: item.slot })}>Open the whole still →</a>
          </div>
        </div>
      )}
    </aside>
  )
}

function ImportAnswers({ onDone }: { onDone?: () => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const save = useMutation({
    mutationFn: () => api.upload<{ imported: number }>(`/api/labels/import?labeller=${e(name)}`, file!),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['labellers'] })
      void qc.invalidateQueries({ queryKey: ['review-pods'] })
    },
  })
  return (
    <Card title="Import a labeller's answers" sub="JSONL, one {captureId, slot, label, confidence?, note?} per line">
      <div className="flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="text-xs font-medium text-fg-2">Labeller</span>
          <input className={cx(inputClass, 'mt-1 w-64 font-mono')} value={name} placeholder="claude-haiku-5-5" onChange={ev => setName(ev.target.value.trim())} />
        </label>
        <label className="block">
          <span className="text-xs font-medium text-fg-2">Answers</span>
          <input type="file" accept=".jsonl,.json,.txt" className="mt-1 block text-xs text-fg-2" onChange={ev => setFile(ev.target.files?.[0] ?? null)} />
        </label>
        <Button variant="pri" disabled={!name || !file || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Importing…' : 'Import'}</Button>
        {onDone && <Button variant="ghost" onClick={onDone}>Close</Button>}
      </div>
      {save.data && <p className="mt-2 text-[13px] text-ok">Imported {save.data.imported} proposals from {name}.</p>}
      <ErrorBox error={save.error} />
      <p className="mt-2 text-xs text-fg-3">
        Answers given per contact-sheet tile need the sheets folder:
        {' '}
        <code className="font-mono">python -m research.labels import --labeller NAME --sheets DIR answers.jsonl</code>
      </p>
    </Card>
  )
}
