import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CLASSES } from '../api'
import { dashArray, type Dash, type Gap, gapTitle, Hatch, HatchSwatch, usePatternId } from './charts'
import { StateChip, stateColor } from './ui'

// One lane per reader (or per pod): each lit still paints its call until the next still, hatched in the same colour when
// the reader was less sure. Gaps longer than MAX_GAP (night, a missing day) stay empty. Sparse lanes (human labels) are dots.

export type Cell = [number, number | null, number | null] | null
export type Lane = { key: string, label: string, sub?: string, ts: number[], ids: string[], cells: Cell[], sparse?: boolean, marks?: Cell[], gaps?: Gap[]
  // Optional: which dots a human called `seeded` (drawn as a ring), and the reader's colour as a swatch by its label.
  ringed?: boolean[]
  color?: string
  dashed?: Dash
}

export const MAX_GAP = 3 * 3600_000
const LABEL_W = 150
const LANE_H = 18
const GAP = 6

// Two confidence steps that keep the hue (change list B1): opacity turned orange brown and blue navy.
export const sure = (conf: number | null) => conf === null || conf >= 0.65
// Runs shorter than this fold into the run before them, so an hourly flicker reads as one block (display only).
const CALM = 2 * 3600_000

export type Run = { x0: number, x1: number, state: number, sure: boolean }

/** Fold each short run into the touching run before it, then join neighbours that now say the same thing. */
export function calm(runs: Run[]): Run[] {
  const out: Run[] = []
  for (const r of runs) {
    const last = out.at(-1)
    if (last && last.x1 === r.x0 && r.x1 - r.x0 < CALM) last.x1 = r.x1
    else if (last && last.x1 === r.x0 && last.state === r.state && last.sure === r.sure) last.x1 = r.x1
    else out.push({ ...r })
  }
  return out
}

/** One hatch per state, 135° in the state's own colour: an unsure call keeps its hue. */
export function StateHatches({ id, classes }: { id: string, classes: readonly string[] }) {
  return (
    <defs>
      {classes.map(c => (
        <pattern key={c} id={`${id}-${c}`} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(135)">
          <rect width={3} height={6} fill={stateColor(c)} />
        </pattern>
      ))}
    </defs>
  )
}

export function nearest(ts: number[], t: number): number {
  let lo = 0
  let hi = ts.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (ts[mid] < t) lo = mid
    else hi = mid
  }
  return Math.abs(ts[lo] - t) <= Math.abs(ts[hi] - t) ? lo : hi
}

export function StateLegend({ sparse = true, seeded }: { sparse?: boolean, seeded?: boolean }) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-fg-2">
      {CLASSES.map(c => <StateChip key={c} state={c} />)}
      <span className="inline-flex items-center gap-1 text-fg-3">
        <span className="h-2.5 w-4 rounded-[2px]" style={{ background: 'repeating-linear-gradient(135deg, var(--t3) 0 3px, transparent 3px 6px)' }} />
        hatched = less sure
      </span>
      <span className="text-fg-3">blank = night or no still</span>
      <HatchSwatch />
      {sparse && (
        <span className="inline-flex items-center gap-1 text-fg-3">
          <span className="size-2 rounded-full bg-fg-2" />
          human label
        </span>
      )}
      {seeded && (
        <span className="inline-flex items-center gap-1 text-fg-3">
          <span className="size-2.5 rounded-full" style={{ boxShadow: 'inset 0 0 0 2px var(--empty)' }} />
          seeded (trains as empty)
        </span>
      )}
    </div>
  )
}

export function Swimlanes({ lanes, classes, onPick, tooltip = 'all', formatT, labelW = LABEL_W, domain, shared, axis = true }: {
  lanes: Lane[]
  classes: readonly string[]
  onPick?: (lane: Lane, index: number) => void
  tooltip?: 'all' | 'lane'
  formatT: (t: number) => string
  // Inside a Crosshair block: a fixed label column and time span shared with the charts below, and no hover of its own.
  labelW?: number
  domain?: [number, number]
  shared?: boolean
  // False when a chart below carries the block's one x axis.
  axis?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(800)
  useLayoutEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, Math.floor(e.contentRect.width))))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  const [hover, setHover] = useState<{ t: number, lane: number, px: number, py: number } | null>(null)
  const hatch = usePatternId()
  const states = usePatternId()
  const all = lanes.flatMap(l => l.ts)
  const t0 = domain?.[0] ?? Math.min(...all)
  const t1 = domain?.[1] ?? Math.max(...all)
  const plot = width - labelW - 8
  const sx = (t: number) => labelW + ((t - t0) / (t1 - t0 || 1)) * plot
  const AXIS = axis ? 22 : 0
  const height = lanes.length * (LANE_H + GAP) + AXIS

  // Runs of the same call at the same certainty, so a month of stills is a few hundred rects, not thousands.
  const runs = useMemo(() => lanes.map((lane) => {
    if (lane.sparse) return []
    const out: Run[] = []
    lane.cells.forEach((c, i) => {
      if (!c) return
      const start = lane.ts[i]
      const end = i + 1 < lane.ts.length ? Math.min(lane.ts[i + 1], start + MAX_GAP) : start + 3600_000
      const s = sure(c[1])
      const last = out.at(-1)
      if (last && last.state === c[0] && last.sure === s && last.x1 === start) last.x1 = end
      else out.push({ x0: start, x1: end, state: c[0], sure: s })
    })
    return calm(out)
  }), [lanes])

  const days: number[] = []
  if (Number.isFinite(t0)) {
    const d = new Date(t0)
    d.setHours(0, 0, 0, 0)
    for (let t = d.getTime() + 86400_000; t < t1; t += 86400_000) days.push(t)
  }
  const every = Math.max(1, Math.ceil(days.length / Math.max(1, Math.floor(plot / 70))))

  if (!all.length) return <div className="py-6 text-sm text-fg-3">No lit stills.</div>

  const laneAt = (y: number) => Math.min(lanes.length - 1, Math.max(0, Math.floor(y / (LANE_H + GAP))))
  const hit = (lane: Lane, t: number) => {
    if (!lane.ts.length) return -1
    const i = nearest(lane.ts, t)
    return Math.abs(lane.ts[i] - t) <= MAX_GAP ? i : -1
  }
  const pick = () => {
    if (!hover || !onPick) return
    const lane = lanes[hover.lane]
    const i = hit(lane, hover.t)
    if (i >= 0) onPick(lane, i)
  }

  return (
    <div ref={ref} className="relative">
      <svg
        width={width}
        height={height}
        role="img"
        className={onPick ? 'cursor-pointer' : undefined}
        onMouseMove={(e) => {
          const x = e.nativeEvent.offsetX
          if (shared || x < labelW) return setHover(null)
          setHover({ t: t0 + ((x - labelW) / plot) * (t1 - t0), lane: laneAt(e.nativeEvent.offsetY), px: x, py: e.nativeEvent.offsetY })
        }}
        onMouseLeave={() => setHover(null)}
        onClick={pick}
      >
        <Hatch id={hatch} />
        <StateHatches id={states} classes={classes} />
        {days.map(t => <line key={t} x1={sx(t)} x2={sx(t)} y1={0} y2={height - AXIS} stroke="var(--line)" />)}
        {axis && days.filter((_, i) => i % every === 0).map(t => (
          <text key={t} x={sx(t)} y={height - 6} fontSize={10} textAnchor="middle" fill="var(--t3)">
            {new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
          </text>
        ))}
        {lanes.map((lane, li) => {
          const y = li * (LANE_H + GAP)
          return (
            <g key={lane.key}>
              {lane.color && (
                lane.sparse
                  ? <circle cx={5} cy={y + LANE_H / 2} r={4} fill={lane.color} />
                  : <line x1={0} x2={12} y1={y + LANE_H / 2} y2={y + LANE_H / 2} stroke={lane.color} strokeWidth={2} strokeDasharray={dashArray(lane.dashed)} />
              )}
              <text x={lane.color ? 18 : 0} y={y + LANE_H / 2} dy="0.32em" fontSize={11} fill={hover?.lane === li ? 'var(--t1)' : 'var(--t2)'}>
                {lane.label}
                {lane.sub && <tspan fill="var(--t3)">{` ${lane.sub}`}</tspan>}
              </text>
              <rect x={labelW} y={y} width={plot} height={LANE_H} rx={3} fill="var(--active)" opacity={0.5} />
              {(lane.gaps ?? []).map(g => (
                <rect key={g[0]} x={sx(g[0])} y={y} width={Math.max(2, sx(g[1]) - sx(g[0]))} height={LANE_H} fill={`url(#${hatch})`} />
              ))}
              {runs[li].map(r => (
                <rect key={r.x0} x={sx(r.x0)} y={y} width={Math.max(1, sx(r.x1) - sx(r.x0))} height={LANE_H} fill={r.sure ? stateColor(classes[r.state]) : `url(#${states}-${classes[r.state]})`} />
              ))}
              {(lane.sparse ? lane.cells : lane.marks ?? []).map((c, i) => c && (
                lane.ringed?.[i]
                  ? (
                      // Seeded: a ring in the empty colour inside the same 2px card halo.
                      <g key={lane.ids[i]}>
                        <circle cx={sx(lane.ts[i])} cy={y + LANE_H / 2} r={6} fill="var(--card)" />
                        <circle cx={sx(lane.ts[i])} cy={y + LANE_H / 2} r={4} fill="none" stroke={stateColor('seeded')} strokeWidth={2} />
                      </g>
                    )
                  : (
                      <circle
                        key={lane.ids[i]}
                        cx={sx(lane.ts[i])}
                        cy={y + LANE_H / 2}
                        r={5}
                        fill={stateColor(classes[c[0]])}
                        stroke="var(--card)"
                        strokeWidth={2}
                      />
                    )
              ))}
            </g>
          )
        })}
        {hover && <line x1={sx(hover.t)} x2={sx(hover.t)} y1={0} y2={height - AXIS} stroke="var(--t1)" strokeDasharray="2 3" pointerEvents="none" />}
      </svg>
      {hover && (
        <div
          className="pointer-events-none absolute z-10 min-w-48 rounded-ctl border border-line-2 bg-surface px-2.5 py-2 text-xs shadow-lg"
          style={{ left: hover.px > width - 240 ? hover.px - 236 : hover.px + 14, top: Math.min(hover.py + 8, height - 40) }}
        >
          <div className="mb-1.5 text-fg-2">{formatT(hover.t)}</div>
          {(() => {
            const g = lanes[hover.lane]?.gaps?.find(([a, b]) => hover.t >= a && hover.t <= b)
            return g ? <div className="mb-1.5 text-fg-3">{gapTitle(g)}</div> : null
          })()}
          {(tooltip === 'all' ? lanes : [lanes[hover.lane]]).map((lane) => {
            const i = hit(lane, hover.t)
            const c = i >= 0 ? lane.cells[i] : null
            const mark = i >= 0 ? lane.marks?.[i] : null
            return (
              <div key={lane.key} className="flex items-center justify-between gap-3 py-0.5">
                <span className="text-fg-2">{lane.label}</span>
                <span className="flex items-center gap-1">
                  {c ? <StateChip state={classes[c[0]]} conf={c[1]} /> : <span className="text-fg-3">–</span>}
                  {mark && <StateChip state={classes[mark[0]]} title="human label" />}
                </span>
              </div>
            )
          })}
          {onPick && <div className="mt-1.5 text-fg-3">Click to open the still</div>}
        </div>
      )}
    </div>
  )
}
