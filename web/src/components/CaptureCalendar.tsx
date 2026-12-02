import { useRef, useState, type CSSProperties } from 'react'
import type { HourStills, StillHours } from '../api'
import { href } from '../lib/router'
import { cx } from './ui'

// Every hour of every day, per camera: a column per day, its 24 hours top to bottom, each one lit, dark or with no
// still at all. Nights line up as a grey band across the days; a hatched run is the unit not capturing.

type Status = 'lit' | 'dark' | 'missing' | 'unread'
const statusOf = (s: HourStills): Status | null => (s === null ? null : s[0] ? 'lit' : s[1] ? 'dark' : s[2] ? 'unread' : 'missing')

const SLOT = 4
const COLUMN = SLOT * 24 + 23
const CAMERAS = [['upper', 'Upper camera'], ['lower', 'Lower camera']] as const
type Camera = (typeof CAMERAS)[number][0]

const STYLE: Record<Status, { className?: string, style?: CSSProperties }> = {
  lit: { style: { background: 'var(--brand)' } },
  dark: { style: { background: 'var(--brand2)' } },
  // Fixed to the viewport, so a run of missing hours reads as one hatched stretch rather than a stack of tiles.
  missing: { className: 'hatch', style: { backgroundAttachment: 'fixed', boxShadow: 'inset 0 0 0 1px var(--line2)' } },
  unread: { style: { boxShadow: 'inset 0 0 0 1px var(--brand2)' } },
}

const SAID: Record<Status, string> = { lit: 'lit still', dark: 'dark still', missing: 'no still', unread: 'still, photo not here' }

const date = (d: string) => new Date(`${d}T12:00:00`)
const dayTitle = (d: string) => date(d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
const hh = (h: number) => String(h).padStart(2, '0')

function Swatch({ status, children }: { status: Status, children: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cx('h-2.5 w-3 rounded-[2px]', STYLE[status].className)} style={STYLE[status].style} />
      {children}
    </span>
  )
}

type Hover = { camera: Camera, i: number, h: number, x: number, y: number }

export function CaptureCalendar({ hours }: { hours: StillHours[] }) {
  const box = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<Hover | null>(null)
  if (!hours.length) return <p className="text-[13px] text-fg-2">This export has no stills.</p>
  const unread = hours.some(d => CAMERAS.some(([c]) => d[c].some(s => statusOf(s) === 'unread')))
  const columns = `22px repeat(${hours.length}, minmax(14px, 1fr))`

  const enter = (e: React.MouseEvent, camera: Camera, i: number, h: number) => {
    const r = e.currentTarget.getBoundingClientRect()
    const o = box.current!.getBoundingClientRect()
    setHover({ camera, i, h, x: r.left - o.left + r.width / 2, y: r.bottom - o.top })
  }

  return (
    <div ref={box} className="relative" onMouseLeave={() => setHover(null)}>
      <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-2">
        <Swatch status="lit">lit</Swatch>
        <Swatch status="dark">dark (lights off)</Swatch>
        <Swatch status="missing">no still</Swatch>
        {unread && <Swatch status="unread">photo not here</Swatch>}
        <span className="text-fg-3">each column a day, midnight at the top · click a day for its stills</span>
      </div>
      <div className="overflow-x-auto pb-1">
        <div style={{ minWidth: 22 + hours.length * 16 }}>
          {CAMERAS.map(([camera, label]) => (
            <div key={camera} className="mb-3">
              <div className="mb-1 text-xs text-fg-2">{label}</div>
              <div className="grid gap-x-0.5" style={{ gridTemplateColumns: columns }}>
                <div className="relative text-[10px] text-fg-3" style={{ height: COLUMN }} aria-hidden>
                  {[0, 6, 12, 18].map(h => (
                    <span key={h} className="tabular absolute left-0 leading-none" style={{ top: h * (SLOT + 1) - 1 }}>{hh(h)}</span>
                  ))}
                </div>
                {hours.map((d, i) => (
                  <a
                    key={d.day}
                    href={href('captures', { day: d.day, camera })}
                    aria-label={`${label}, ${dayTitle(d.day)}: open the day's stills`}
                    className="flex flex-col gap-px"
                  >
                    {d[camera].map((s, h) => {
                      const st = statusOf(s)
                      const on = hover?.camera === camera && hover.i === i && hover.h === h
                      return (
                        <span
                          key={h}
                          onMouseEnter={e => enter(e, camera, i, h)}
                          className={cx('block rounded-[1px]', st && STYLE[st].className)}
                          style={{ height: SLOT, ...(st ? STYLE[st].style : {}), ...(on ? { outline: '1.5px solid var(--t1)' } : {}) }}
                        />
                      )
                    })}
                  </a>
                ))}
              </div>
            </div>
          ))}
          <div className="grid gap-x-0.5 text-[10px] text-fg-3" style={{ gridTemplateColumns: columns }}>
            <span />
            {hours.map((d, i) => {
              const t = date(d.day)
              const month = i === 0 || t.getDate() === 1
              return (
                <a key={d.day} href={href('captures', { day: d.day })} className="tabular text-center leading-tight hover:text-fg" title={`${dayTitle(d.day)}: open the day's stills`}>
                  {t.getDate()}
                  <span className="block h-3 whitespace-nowrap">{month ? t.toLocaleDateString(undefined, { month: 'short' }) : ''}</span>
                </a>
              )
            })}
          </div>
        </div>
      </div>
      {hover && <Tip hover={hover} hours={hours} width={box.current?.clientWidth ?? 600} />}
    </div>
  )
}

function Tip({ hover, hours, width }: { hover: Hover, hours: StillHours[], width: number }) {
  const d = hours[hover.i]
  const st = statusOf(d[hover.camera][hover.h])
  const other: Camera = hover.camera === 'upper' ? 'lower' : 'upper'
  const was = statusOf(d[other][hover.h])
  const day = d[hover.camera].map(statusOf)
  const n = (s: Status) => day.filter(x => x === s).length
  const left = Math.max(0, hover.x > width - 210 ? hover.x - 210 : hover.x + 10)
  return (
    <div className="pointer-events-none absolute z-10 w-52 rounded-ctl border border-line-2 bg-surface px-2.5 py-1.5 text-xs shadow-lg" style={{ left, top: hover.y + 6 }}>
      <div className="mb-1 text-fg-2">
        {dayTitle(d.day)}
        {' · '}
        <span className="tabular">{hh(hover.h)}:00–{hh(hover.h + 1)}:00</span>
      </div>
      <div>
        {hover.camera === 'upper' ? 'Upper' : 'Lower'} camera: {st ? SAID[st] : 'outside the export'}
      </div>
      {st === 'dark' && was === 'dark' && <div className="text-fg-3">lights off: both cameras dark</div>}
      {st === 'dark' && was === 'lit' && <div className="text-fg-3">the {other} camera was lit</div>}
      <div className="tabular mt-1 text-fg-3">
        That day: {n('lit')} h lit · {n('dark')} h dark · {n('missing')} h no still{n('unread') ? ` · ${n('unread')} h photo not here` : ''}
      </div>
      <div className="mt-1 text-fg-3">Click for the day's stills</div>
    </div>
  )
}
