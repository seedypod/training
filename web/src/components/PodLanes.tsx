import { type MouseEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type Gap, gapTitle, Hatch, usePatternId } from './charts'
import { ReaderSwatch, type ReaderLook } from './Readers'
import { type Cell, MAX_GAP, nearest, type Run, StateHatches, sure } from './Swimlanes'
import { StateChip, stateColor, Tag } from './ui'

// Timeline's lanes: one per pod, grouped by camera, through one reader's eyes. With a second reader (`versus`) a thin
// strip below shows the second's calls, and a tick above marks every stretch where the two disagree.
// On a phone it shows the last two weeks, names each pod above its lane and scrolls the lanes inside its card.

export type PodLane = {
  key: string
  slot: number
  label: string
  sub?: string
  camera: string
  ts: number[]
  ids: string[]
  cells: Cell[]
  versus?: Cell[]
  marks?: Cell[]
  gaps?: Gap[]
  sparse?: boolean
  // Which human-label dots a human called `seeded`, drawn as a ring in the empty colour.
  ringed?: boolean[]
}

const LABEL_W = 150
const RIGHT_W = 72
const LANE_H = 18
const A_H = 13
const B_H = 4
const TICK_H = 2
const GAP = 6
const DIVIDER_H = 26
const NAME_H = 16
const PHONE = 600
const PHONE_DAYS = 14

/** Stills where both readers made a call, and how many of those differ. */
export function disagreement(a: Cell[], b: Cell[]): { both: number, diff: number } {
  let both = 0
  let diff = 0
  a.forEach((c, i) => {
    const d = b[i]
    if (!c || !d) return
    both++
    if (c[0] !== d[0]) diff++
  })
  return { both, diff }
}

const share = (s: { both: number, diff: number }) => (s.both ? `${Math.round((s.diff / s.both) * 100)}%` : '–')

export function PodLanes({ lanes, classes, a, b, onPick, onLane, formatT }: {
  lanes: PodLane[]
  classes: readonly string[]
  a: ReaderLook
  b?: ReaderLook
  onPick?: (lane: PodLane, index: number) => void
  // A tap on a phone, where there is no hover: the page opens a sheet for the pod.
  onLane?: (lane: PodLane) => void
  formatT: (t: number) => string
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(800)
  useLayoutEffect(() => {
    if (!scroller.current) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, Math.floor(e.contentRect.width))))
    ro.observe(scroller.current)
    return () => ro.disconnect()
  }, [])
  const phone = width < PHONE
  const compare = !!b && lanes.some(l => l.versus)
  const hatch = usePatternId()
  const states = usePatternId()
  const [hover, setHover] = useState<{ t: number, lane: number, px: number, py: number } | null>(null)

  const all = lanes.flatMap(l => l.ts)
  const t1 = all.length ? Math.max(...all) : 0
  const t0 = all.length ? (phone ? Math.max(Math.min(...all), t1 - PHONE_DAYS * 86400_000) : Math.min(...all)) : 0
  const svgW = width
  const labelW = phone ? 0 : LABEL_W
  const rightW = compare && !phone ? RIGHT_W : 0
  const plot = svgW - labelW - rightW - 8
  const sx = (t: number) => labelW + ((t - t0) / (t1 - t0 || 1)) * plot

  // Rows top to bottom: a divider before each camera's pods, then its lanes.
  const layout = useMemo(() => {
    const rows: { kind: 'divider', camera: string, y: number } [] = []
    const ys: number[] = []
    let y = 0
    let camera = ''
    lanes.forEach((lane, i) => {
      if (lane.camera !== camera) {
        camera = lane.camera
        rows.push({ kind: 'divider', camera, y })
        y += DIVIDER_H
      }
      if (phone) y += NAME_H
      ys[i] = y
      y += LANE_H + GAP
    })
    return { dividers: rows, ys, height: y + 22 }
  }, [lanes, phone])
  const { dividers, ys, height } = layout

  const stats = useMemo(() => lanes.map(l => (l.versus ? disagreement(l.cells, l.versus) : null)), [lanes])

  // `state` -1 is a disagreement tick: the runs of stills where both readers called and the calls differ.
  const runsOf = (lane: PodLane, cells: (Cell | -1)[]): Run[] => {
    const out: Run[] = []
    cells.forEach((c, i) => {
      if (!c) return
      const start = lane.ts[i]
      const end = i + 1 < lane.ts.length ? Math.min(lane.ts[i + 1], start + MAX_GAP) : start + 3600_000
      if (end < t0) return
      const state = c === -1 ? -1 : c[0]
      const s = c === -1 || sure(c[1])
      const last = out.at(-1)
      if (last && last.state === state && last.sure === s && last.x1 === start) last.x1 = end
      else out.push({ x0: Math.max(start, t0), x1: end, state, sure: s })
    })
    return out
  }
  const runs = useMemo(() => lanes.map((lane) => {
    if (lane.sparse) return { a: [], b: [], ticks: [] }
    if (!compare || !lane.versus) return { a: runsOf(lane, lane.cells), b: [], ticks: [] }
    const vs = lane.versus
    return {
      a: runsOf(lane, lane.cells),
      b: runsOf(lane, vs.map(c => c && [c[0], null, null])),
      ticks: runsOf(lane, lane.cells.map((c, i) => (c && vs[i] && vs[i]![0] !== c[0] ? -1 : null))),
    }
  }), [lanes, compare, t0])

  if (!all.length) return <div className="py-6 text-sm text-fg-3">No lit stills.</div>

  const days: number[] = []
  const d = new Date(t0)
  d.setHours(0, 0, 0, 0)
  for (let t = d.getTime() + 86400_000; t < t1; t += 86400_000) days.push(t)
  const every = Math.max(1, Math.ceil(days.length / Math.max(1, Math.floor(plot / 64))))

  const laneAt = (y: number) => ys.findIndex(top => y >= top - GAP / 2 - (phone ? NAME_H : 0) && y < top + LANE_H + GAP / 2)
  const hit = (lane: PodLane, t: number) => {
    if (!lane.ts.length) return -1
    const i = nearest(lane.ts, t)
    return Math.abs(lane.ts[i] - t) <= MAX_GAP ? i : -1
  }
  const click = (e: MouseEvent<SVGSVGElement>) => {
    const li = laneAt(e.nativeEvent.offsetY)
    if (li < 0) return
    const lane = lanes[li]
    if (phone) return onLane?.(lane)
    const x = e.nativeEvent.offsetX
    if (x < labelW || x > labelW + plot) return
    const i = hit(lane, t0 + ((x - labelW) / plot) * (t1 - t0))
    if (i >= 0) onPick?.(lane, i)
  }

  const hovered = hover && hover.lane >= 0 ? lanes[hover.lane] : null
  const hi = hovered ? hit(hovered, hover!.t) : -1
  const ca = hovered && hi >= 0 ? hovered.cells[hi] : null
  const cb = hovered && hi >= 0 ? hovered.versus?.[hi] ?? null : null
  const mark = hovered && hi >= 0 ? hovered.marks?.[hi] ?? null : null

  return (
    <div className="relative">
      <div ref={scroller} className={phone ? 'max-h-[70vh] overflow-y-auto overscroll-contain' : undefined}>
        <svg
          width={svgW}
          height={height}
          role="img"
          aria-label={`${lanes.length} pods over time`}
          className={onPick || onLane ? 'cursor-pointer' : undefined}
          onMouseMove={(e) => {
            if (phone) return
            const x = e.nativeEvent.offsetX
            if (x < labelW || x > labelW + plot) return setHover(null)
            setHover({ t: t0 + ((x - labelW) / plot) * (t1 - t0), lane: laneAt(e.nativeEvent.offsetY), px: x, py: e.nativeEvent.offsetY })
          }}
          onMouseLeave={() => setHover(null)}
          onClick={click}
        >
          <Hatch id={hatch} />
          <StateHatches id={states} classes={classes} />
          {days.map(t => <line key={t} x1={sx(t)} x2={sx(t)} y1={0} y2={height - 22} stroke="var(--line)" />)}
          {days.filter((_, i) => i % every === 0).map(t => (
            <text key={t} x={sx(t)} y={height - 6} fontSize={10} textAnchor="middle" fill="var(--t3)">
              {new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
            </text>
          ))}
          {dividers.map((dv, i) => (
            <g key={dv.camera}>
              <rect x={0} y={dv.y} width={svgW} height={DIVIDER_H - 6} fill="var(--card)" />
              <text x={phone ? 4 : 0} y={dv.y + 13} fontSize={11} fontWeight={600} letterSpacing="0.06em" fill="var(--t3)">
                {`${dv.camera.toUpperCase()} CAMERA`}
              </text>
              <line x1={phone ? 110 : 112} x2={svgW - rightW - 8} y1={dv.y + 9} y2={dv.y + 9} stroke="var(--line)" />
              {i === 0 && rightW > 0 && <text x={svgW - 4} y={dv.y + 13} fontSize={11} fontWeight={600} letterSpacing="0.06em" textAnchor="end" fill="var(--t3)">DISAGREE</text>}
            </g>
          ))}
          {lanes.map((lane, li) => {
            const y = ys[li]
            const on = hover?.lane === li
            const s = stats[li]
            return (
              <g key={lane.key}>
                {phone
                  ? (
                      <text x={4} y={y - 4} fontSize={11} fill="var(--t2)">
                        <tspan fontFamily="var(--font-mono)">{lane.label}</tspan>
                        {lane.sub && <tspan fill="var(--t3)">{` ${lane.sub}`}</tspan>}
                        {s && <tspan fill="var(--t3)">{` · ${share(s)} disagree`}</tspan>}
                      </text>
                    )
                  : (
                      <text x={0} y={y + LANE_H / 2} dy="0.32em" fontSize={11} fill={on ? 'var(--t1)' : 'var(--t2)'}>
                        <tspan fontFamily="var(--font-mono)">{lane.label}</tspan>
                        {lane.sub && <tspan fill={on ? 'var(--t2)' : 'var(--t3)'}>{` ${lane.sub.length > 17 ? `${lane.sub.slice(0, 16)}…` : lane.sub}`}</tspan>}
                      </text>
                    )}
                <rect x={labelW} y={y} width={plot} height={LANE_H} rx={3} fill="var(--active)" opacity={0.5} />
                {(lane.gaps ?? []).filter(g => g[1] > t0).map(g => (
                  <rect key={g[0]} x={sx(Math.max(g[0], t0))} y={y} width={Math.max(2, sx(g[1]) - sx(Math.max(g[0], t0)))} height={LANE_H} fill={`url(#${hatch})`} />
                ))}
                {runs[li].a.map(r => (
                  <rect key={r.x0} x={sx(r.x0)} y={y} width={Math.max(1, sx(r.x1) - sx(r.x0))} height={compare ? A_H : LANE_H} fill={r.sure ? stateColor(classes[r.state]) : `url(#${states}-${classes[r.state]})`} />
                ))}
                {runs[li].ticks.map(r => (
                  <rect key={r.x0} x={sx(r.x0)} y={y - TICK_H - 1} width={Math.max(1, sx(r.x1) - sx(r.x0))} height={TICK_H} fill="var(--t1)" />
                ))}
                {runs[li].b.map(r => (
                  <rect key={r.x0} x={sx(r.x0)} y={y + LANE_H - B_H} width={Math.max(1, sx(r.x1) - sx(r.x0))} height={B_H} fill={stateColor(classes[r.state])} />
                ))}
                {(lane.sparse ? lane.cells : lane.marks ?? []).map((c, i) => c && lane.ts[i] >= t0 && (
                  lane.ringed?.[i]
                    ? (
                        <g key={lane.ids[i]}>
                          <circle cx={sx(lane.ts[i])} cy={y + (compare ? A_H : LANE_H) / 2} r={6} fill="var(--card)" />
                          <circle cx={sx(lane.ts[i])} cy={y + (compare ? A_H : LANE_H) / 2} r={4} fill="none" stroke={stateColor('seeded')} strokeWidth={2} />
                        </g>
                      )
                    : (
                        <circle
                          key={lane.ids[i]}
                          cx={sx(lane.ts[i])}
                          cy={y + (compare ? A_H : LANE_H) / 2}
                          r={5}
                          fill={stateColor(classes[c[0]])}
                          stroke="var(--card)"
                          strokeWidth={2}
                        />
                      )
                ))}
                {s && rightW > 0 && (
                  <text x={svgW - 4} y={y + LANE_H / 2} dy="0.32em" fontSize={12} textAnchor="end" className="tabular" fill={s.both && s.diff / s.both >= 0.5 ? 'var(--bad)' : 'var(--t2)'}>
                    {share(s)}
                  </text>
                )}
              </g>
            )
          })}
          {hover && hovered && <line x1={sx(hover.t)} x2={sx(hover.t)} y1={0} y2={height - 22} stroke="var(--t1)" strokeWidth={1.5} pointerEvents="none" />}
        </svg>
      </div>
      {hover && hovered && (
        <div
          className="pointer-events-none absolute z-10 min-w-56 rounded-ctl border border-line-2 bg-surface px-2.5 py-2 text-xs shadow-lg"
          style={{ left: hover.px > svgW - 260 ? hover.px - 256 : hover.px + 14, top: Math.min(hover.py + 10, height - 110) }}
        >
          <div className="font-medium text-fg">
            <span className="font-mono">{hovered.label}</span>
            {hovered.sub && ` ${hovered.sub}`}
          </div>
          <div className="mb-1.5 text-fg-3">{formatT(hover.t)}</div>
          {(() => {
            const g = hovered.gaps?.find(([x, y]) => hover.t >= x && hover.t <= y)
            return g ? <div className="mb-1.5 text-fg-3">{gapTitle(g)}</div> : null
          })()}
          {[{ look: a, c: ca }, ...(compare && b ? [{ look: b, c: cb }] : [])].map(({ look, c }) => (
            <div key={look.name} className="flex items-center justify-between gap-3 py-0.5">
              <span className="inline-flex items-center gap-1.5 text-fg-2">
                <ReaderSwatch look={look} size={8} />
                {look.name}
              </span>
              {c ? <StateChip state={classes[c[0]]} conf={c[1]} sm /> : <span className="text-fg-3">–</span>}
            </div>
          ))}
          {mark && (
            <div className="flex items-center justify-between gap-3 py-0.5">
              <span className="text-fg-2">Human label</span>
              <StateChip state={classes[mark[0]]} sm />
            </div>
          )}
          {compare && ca && cb && ca[0] !== cb[0] && <div className="mt-1"><Tag tone="bad">Disagree</Tag></div>}
          {onPick && hi >= 0 && <div className="mt-1.5 text-fg-3">Click to open the still</div>}
        </div>
      )}
    </div>
  )
}
