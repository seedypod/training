import { X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CLASSES, type Reading } from '../api'
import { cx, stateColor } from './ui'

// The pod pieces of the Research design (doc §2): boxes over a photo, the probability tooltip, filmstrip tiles and the
// crosshair that ties a block of lanes and charts to one moment.

// On photos, boxes and tabs always use the dark theme's state steps with dark ink, whatever the app theme: the photo
// doesn't change with the theme, so the boxes shouldn't either.
const PHOTO_STEPS: Record<string, string> = {
  empty: '#3987e5', sprouted: '#d95926', growing: '#199e70', ready: '#c98500', unhealthy: '#d55181',
}
const PHOTO_INK = '#11100c'
const NO_CALL = 'rgba(255,255,255,0.7)'
const UNSURE_FILL = 'rgba(17,16,12,.88)'
const UNSURE_INK = '#efe8da'

export const photoColor = (state: string | null | undefined) => (state ? PHOTO_STEPS[state === 'seeded' ? 'empty' : state] ?? null : null)

export function PodBox({ box, slot, state, text, conf, on, compact, onEnter, onMove, onLeave, onClick }: {
  box: { x: number, y: number, w: number, h: number }
  slot: number
  state: string | null
  // What the tab says after the pod number ("sprouted", "18 %"); empty when this reader made no call.
  text: string
  conf?: number | null
  on?: boolean
  // Phone: the tab carries the number only; the sheet and the rows below carry the words.
  compact?: boolean
  onEnter?: (e: React.MouseEvent) => void
  onMove?: (e: React.MouseEvent) => void
  onLeave?: () => void
  onClick?: () => void
}) {
  const color = photoColor(state)
  const border = color ?? NO_CALL
  // A sure call fills the tab with the state's colour; an unsure one (p < 0.65) is a dark tab ringed in it. Never
  // opacity: a faded orange reads as brown.
  const unsure = !!color && conf !== null && conf !== undefined && conf < 0.65
  return (
    <button
      type="button"
      aria-label={`Pod ${slot}${text ? `: ${text}` : ': no call'}`}
      aria-pressed={on}
      className="absolute cursor-pointer rounded-[6px] p-0"
      style={{
        left: `${box.x * 100}%`,
        top: `${box.y * 100}%`,
        width: `${box.w * 100}%`,
        height: `${box.h * 100}%`,
        border: `${on ? 3 : 2}px solid ${border}`,
        boxShadow: on ? '0 0 0 3px rgba(0,0,0,.45)' : undefined,
        zIndex: on ? 2 : 1,
      }}
      onMouseEnter={onEnter}
      onMouseMove={onMove}
      onMouseLeave={onLeave}
      onClick={onClick}
    >
      <span
        className="absolute bottom-full left-[-2px] mb-[2px] rounded-[4px] px-1 font-mono text-[11px] leading-4 whitespace-nowrap"
        style={unsure
          ? { background: UNSURE_FILL, color: UNSURE_INK, boxShadow: `inset 0 0 0 1.5px ${color}` }
          : { background: color ?? NO_CALL, color: PHOTO_INK }}
      >
        {slot}
        {!compact && ` ${text || '—'}`}
        {compact && !text && ' —'}
      </span>
    </button>
  )
}

export type ProbReader = { name: string, reading: Reading | null }

// One row per state, one column per reader that gives probabilities; each reader's top class in bold.
export function ProbTable({ readers }: { readers: ProbReader[] }) {
  const cols = readers.filter(r => r.reading?.probabilities)
  if (!cols.length) return <div className="text-xs text-fg-3">No probabilities for this pod.</div>
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="text-fg-3">
          <th className="pb-1 text-left font-normal" />
          {cols.map(r => <th key={r.name} className="max-w-28 truncate pb-1 pl-2 text-left font-normal" title={r.name}>{r.name}</th>)}
        </tr>
      </thead>
      <tbody>
        {CLASSES.map(c => (
          <tr key={c}>
            <td className="py-0.5 pr-1 text-fg-2">{c}</td>
            {cols.map((r) => {
              const p = r.reading!.probabilities[c] ?? 0
              const top = r.reading!.state === c
              return (
                <td key={r.name} className="py-0.5 pl-2">
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-[54px] shrink-0 overflow-hidden rounded-r bg-app">
                      <span className="block h-2 rounded-r" style={{ width: `${p * 100}%`, background: stateColor(c) }} />
                    </span>
                    <span className={cx('tabular w-8 text-right', top ? 'font-semibold text-fg' : 'text-fg-2')}>{Math.round(p * 100)}%</span>
                  </span>
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const TIP_W = 360

// Follows the pointer, flipped to stay on screen.
export function ProbTooltip({ at, children }: { at: { x: number, y: number }, children: ReactNode }) {
  const left = at.x + 16 + TIP_W > window.innerWidth ? at.x - 16 - TIP_W : at.x + 16
  const style = at.y + 16 + 320 > window.innerHeight ? { left, bottom: window.innerHeight - at.y + 16 } : { left, top: at.y + 16 }
  return (
    <div role="tooltip" className="pointer-events-none fixed z-50 rounded-ctl border border-line-2 bg-surface p-3 text-xs shadow-xl" style={{ ...style, width: TIP_W }}>
      {children}
    </div>
  )
}

export function BottomSheet({ onClose, label, children }: { onClose: () => void, label: string, children: ReactNode }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={label}>
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="absolute inset-x-0 bottom-0 max-h-[85vh] overflow-y-auto rounded-t-[14px] border-t border-line bg-surface px-4 pt-3 pb-6">
        <div className="mb-2 flex justify-end">
          <button type="button" aria-label="Close" onClick={onClose}><X className="size-5 text-fg-2" /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function useIsPhone(): boolean {
  const query = '(max-width: 639px)'
  const [phone, setPhone] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const m = window.matchMedia(query)
    const on = () => setPhone(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return phone
}

// Whole days from sowing (a local date) to a still, counted in the unit's time zone like core's daysSinceSowing.
export function daysSince(sown: string | null | undefined, ts: string, tz?: string): number | null {
  if (!sown) return null
  const local = new Date(ts).toLocaleDateString('en-CA', { timeZone: tz })
  return Math.round((Date.parse(`${local}T00:00:00Z`) - Date.parse(`${sown.slice(0, 10)}T00:00:00Z`)) / 86400_000)
}

export function FilmstripTile({ href, src, title, caption, chips, cover, current, missing, missingText = 'No lit still' }: {
  href?: string
  src?: string
  title: string
  caption: string
  chips?: ReactNode
  cover?: string
  current?: boolean
  missing?: boolean
  // What a missing tile says, e.g. for a run of days folded into one.
  missingText?: string
}) {
  if (missing) {
    return (
      <div className="w-[104px] shrink-0">
        <div className="flex aspect-square w-full items-center justify-center rounded-[6px] border border-dashed border-line-2 px-2 text-center text-[11px] text-fg-3">{missingText}</div>
        <div className="mt-1 text-xs text-fg-3">{caption}</div>
      </div>
    )
  }
  return (
    <a href={href} title={title} aria-current={current ? 'true' : undefined} className="w-[104px] shrink-0">
      <img
        loading="lazy"
        src={src}
        alt={title}
        className={cx('aspect-square w-full rounded-[6px] bg-app object-cover', current && 'ring-2 ring-fg ring-offset-2 ring-offset-[var(--card)]')}
      />
      <div className={cx('mt-1.5 text-xs', current ? 'font-semibold text-fg' : 'text-fg-2')}>{caption}</div>
      {chips && <div className="mt-0.5 space-y-0.5">{chips}</div>}
      {cover && <div className="tabular mt-0.5 text-[11px] text-fg-3">{cover}</div>}
    </a>
  )
}

// One shared x across every lane and chart inside it: children draw with the same label column, right padding and
// time span, and this draws the single 1.5px line and the tooltip for the moment under the pointer.
export function Crosshair({ domain, labelW, padRight = 8, snap, onMove, onPick, tip, pill, children }: {
  domain: [number, number]
  labelW: number
  padRight?: number
  // The moment the line should sit on for a pointer time (e.g. the nearest still), or null when there's nothing there.
  snap: (t: number) => number | null
  onMove: (t: number | null) => void
  onPick?: (t: number) => void
  tip: (t: number) => ReactNode
  // The moment in a pill on the block's one x axis, at the bottom.
  pill?: (t: number) => ReactNode
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const width = size.w
  const tipRef = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ t: number, x: number, y: number } | null>(null)
  useLayoutEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  const [t0, t1] = domain
  const plot = width - labelW - padRight
  const sx = (t: number) => labelW + ((t - t0) / (t1 - t0 || 1)) * plot
  const move = (e: React.MouseEvent) => {
    const box = ref.current!.getBoundingClientRect()
    const x = e.clientX - box.left
    const t = x < labelW || x > width - padRight ? null : snap(t0 + ((x - labelW) / plot) * (t1 - t0))
    setAt(t === null ? null : { t, x, y: e.clientY - box.top })
    onMove(t)
  }
  const leave = () => {
    setAt(null)
    onMove(null)
  }
  return (
    <div
      ref={ref}
      className={cx('relative', at && onPick && 'cursor-pointer')}
      onMouseMove={move}
      onMouseLeave={leave}
      onClick={() => at && onPick?.(at.t)}
    >
      {children}
      {at && (
        <>
          <div className="pointer-events-none absolute inset-y-0 z-10 w-[1.5px] bg-fg" style={{ left: sx(at.t) - 0.75 }} />
          <div
            ref={tipRef}
            className="pointer-events-none absolute z-20 w-72 rounded-ctl border border-line-2 bg-surface px-2.5 py-2 text-xs shadow-lg"
            style={{ left: sx(at.t) > width - 320 ? sx(at.t) - 302 : sx(at.t) + 14, top: Math.max(0, Math.min(at.y - 40, size.h - (tipRef.current?.offsetHeight ?? 240))) }}
          >
            {tip(at.t)}
          </div>
          {pill && (
            <div
              className="tabular pointer-events-none absolute bottom-0.5 z-20 -translate-x-1/2 rounded-full bg-fg px-1.5 text-[11px] leading-4 whitespace-nowrap text-app"
              style={{ left: sx(at.t) }}
            >
              {pill(at.t)}
            </div>
          )}
        </>
      )}
    </div>
  )
}
