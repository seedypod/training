import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { duration } from '../lib/format'
import { cx } from './ui'

// Small SVG charts on one system: 2px lines, recessive grid, a legend for two or more series, hover on every mark.

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [w, setW] = useState(600)
  useLayoutEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.floor(e.contentRect.width))))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

function ticks(min: number, max: number, count = 4): number[] {
  if (max === min) return [min]
  const step = 10 ** Math.floor(Math.log10((max - min) / count))
  const err = (max - min) / count / step
  const s = step * (err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1)
  const out: number[] = []
  for (let v = Math.ceil(min / s) * s; v <= max + s * 1e-9; v += s) out.push(Number(v.toPrecision(12)))
  return out
}

// Spans with no data at all are hatched, never smoothed over: a gap is a fact about the unit, not a value.
export type Gap = [number, number]

// useId's characters aren't all valid inside url(#…).
export const usePatternId = () => `hatch-${useId().replace(/[^\w-]/g, '')}`

export function Hatch({ id }: { id: string }) {
  return (
    <defs>
      <pattern id={id} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1={0} y1={0} x2={0} y2={6} stroke="var(--line2)" strokeWidth={1} />
      </pattern>
    </defs>
  )
}

export const gapTitle = (g: Gap) => `No stills for ${duration(new Date(g[0]).toISOString(), new Date(g[1]).toISOString())}: the unit wasn't capturing`

export function HatchSwatch() {
  return (
    <span className="inline-flex items-center gap-1.5 text-fg-3">
      <svg width={14} height={10} aria-hidden>
        <Hatch id="swatch-hatch" />
        <rect width={14} height={10} rx={2} fill="url(#swatch-hatch)" stroke="var(--line2)" />
      </svg>
      no stills
    </span>
  )
}

// `true` is a dashed line (5/4), 'dotted' a dotted one (2/3): how a series tells itself apart without another hue.
export type Dash = boolean | 'dotted'
export const dashArray = (d?: Dash) => (d === 'dotted' ? '2 3' : d ? '5 4' : undefined)

// A short line in the series' colour; dashed series get a dashed swatch.
export function LineSwatch({ color, dashed }: { color: string, dashed?: Dash }) {
  return (
    <svg width={16} height={4} aria-hidden className="shrink-0">
      <line x1={1} x2={15} y1={2} y2={2} stroke={color} strokeWidth={2} strokeLinecap={dashed ? 'butt' : 'round'} strokeDasharray={dashArray(dashed)} />
    </svg>
  )
}

export function Legend({ items, gaps, children }: { items: { label: string, color: string, dash?: Dash }[], gaps?: boolean, children?: ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-2">
      {items.map(i => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          {i.dash ? <LineSwatch color={i.color} dashed={i.dash} /> : <span className="h-0.5 w-3 rounded" style={{ background: i.color }} />}
          {i.label}
        </span>
      ))}
      {gaps && <HatchSwatch />}
      {children}
    </div>
  )
}

function Tooltip({ x, y, width, children }: { x: number, y: number, width: number, children: ReactNode }) {
  const left = x > width - 190 ? x - 190 : x + 12
  return (
    <div className="pointer-events-none absolute z-10 min-w-36 rounded-ctl border border-line-2 bg-surface px-2.5 py-1.5 text-xs shadow-lg" style={{ left, top: Math.max(0, y - 10) }}>
      {children}
    </div>
  )
}

// `dash`: a reference line (a diagonal, the rules) drawn dashed, never a gap.
// `band`: shade each point's lo–hi range behind the line (e.g. a bucket's min–max around its mean).
export type Series = { label: string, color: string, dash?: Dash, points: { x: number, y: number | null, lo?: number, hi?: number }[], band?: boolean }

export function LineChart({ series, height = 200, yMin, yMax, yScale = 'linear', refs = [], xMax, ahead, formatX, formatY, onPick, gaps = [], extra, legend = true, breakAfter, padLeft = 48, padRight = 12, domain, cursor, xTicks, axis = true }: {
  series: Series[]
  gaps?: Gap[]
  height?: number
  yMin?: number
  yMax?: number
  // 'log' needs a yMin above 0: values at or below it sit on the floor, and the ticks are the powers of ten.
  yScale?: 'linear' | 'log'
  // Quiet labelled horizontal lines (thresholds) behind the series.
  refs?: { y: number, label: string }[]
  // Stretch the x axis past the data (a run's remaining epochs) and shade from `ahead.from` on, labelled.
  xMax?: number
  ahead?: { from: number, label: string }
  formatX: (x: number) => string
  formatY: (y: number) => string
  onPick?: (x: number) => void
  // More lines for the hover tooltip at x (e.g. a bucket's span and reading count).
  extra?: (x: number) => ReactNode
  // False when the page shows one legend for a set of small multiples.
  legend?: boolean
  // Break a line wherever two points are further apart than this (ms), instead of the median-step guess.
  breakAfter?: number
  // Inside a Crosshair block: the block's label column, time span and cursor; the chart then has no hover of its own.
  padLeft?: number
  padRight?: number
  domain?: [number, number]
  cursor?: number | null
  // Where to put the x labels for a plot this wide (e.g. midnights), instead of round numbers of milliseconds.
  xTicks?: (plot: number) => number[]
  // False inside a block whose last chart carries the one x axis for all of them.
  axis?: boolean
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [own, setHover] = useState<number | null>(null)
  const shared = cursor !== undefined
  const hatch = usePatternId()
  const pad = { l: padLeft, r: padRight, t: 8, b: axis ? 22 : 6 }
  const xs = series.flatMap(s => s.points.map(p => p.x))
  const ys = series.flatMap(s => s.points.flatMap(p => p.y === null ? [] : s.band ? [p.y, p.lo ?? p.y, p.hi ?? p.y] : [p.y]))
  const x0 = domain?.[0] ?? Math.min(...xs)
  const x1 = domain?.[1] ?? Math.max(...xs, xMax ?? -Infinity)
  const lo = yMin ?? Math.min(...ys)
  const hi = yMax ?? Math.max(...ys)
  const y0 = lo === hi ? lo - 1 : lo
  const y1 = lo === hi ? hi + 1 : hi
  const sx = (x: number) => pad.l + ((x - x0) / (x1 - x0 || 1)) * (width - pad.l - pad.r)
  const log = yScale === 'log'
  const f = (y: number) => (log ? Math.log10(Math.max(y, y0)) : y)
  const sy = (y: number) => pad.t + (1 - (f(y) - f(y0)) / (f(y1) - f(y0))) * (height - pad.t - pad.b)
  const yt = log
    ? Array.from({ length: Math.floor(Math.log10(y1)) - Math.ceil(Math.log10(y0)) + 1 }, (_, i) => 10 ** (Math.ceil(Math.log10(y0)) + i))
    : ticks(y0, y1)
  const allX = useMemo(() => [...new Set(xs)].sort((a, b) => a - b), [series])
  if (!xs.length) return <div className="py-6 text-sm text-fg-3">No data</div>

  // A gap far longer than the usual step (a night, a missing day) breaks the line instead of drawing across it.
  const runs = series.map((s) => {
    const steps = s.points.slice(1).map((p, i) => p.x - s.points[i].x).sort((a, b) => a - b)
    const limit = (steps[Math.floor(steps.length / 2)] ?? 0) * 6
    const out: Series['points'][] = []
    let pen = false
    let prev = -Infinity
    for (const p of s.points) {
      if (p.y === null) {
        pen = false
        continue
      }
      if ((breakAfter ?? limit) && p.x - prev > (breakAfter ?? limit)) pen = false
      if (!pen) out.push([])
      out[out.length - 1].push(p)
      pen = true
      prev = p.x
    }
    return out
  })
  const pt = (x: number, y: number) => `${sx(x).toFixed(1)},${sy(y).toFixed(1)}`
  const paths = runs.map(rs => rs.map(r => r.map((p, i) => `${i ? 'L' : 'M'}${pt(p.x, p.y!)}`).join('')).join(''))
  // The band breaks where the line does: one closed shape per run, highs forward and lows back.
  const bands = runs.map((rs, i) => series[i].band
    ? rs.map(r => `M${r.map(p => pt(p.x, p.hi ?? p.y!)).join('L')}L${[...r].reverse().map(p => pt(p.x, p.lo ?? p.y!)).join('L')}Z`).join('')
    : '')
  const nearest = (px: number) => {
    const x = x0 + ((px - pad.l) / (width - pad.l - pad.r)) * (x1 - x0)
    let best = allX[0]
    for (const v of allX) if (Math.abs(v - x) < Math.abs(best - x)) best = v
    return best
  }
  const xt = xTicks ? xTicks(width - pad.l - pad.r) : ticks(x0, x1, Math.max(2, Math.floor(width / 140)))
  const hover = (shared ? cursor : own) ?? null

  return (
    <div ref={ref} className="relative">
      {legend && (series.length > 1 || gaps.length > 0) && <Legend items={series.length > 1 ? series : []} gaps={gaps.length > 0} />}
      <svg
        width={width}
        height={height}
        className={onPick ? 'cursor-pointer' : undefined}
        onMouseMove={e => !shared && setHover(nearest(e.nativeEvent.offsetX))}
        onMouseLeave={() => setHover(null)}
        onClick={() => !shared && hover !== null && onPick?.(hover)}
        role="img"
      >
        <Hatch id={hatch} />
        {ahead && ahead.from < x1 && (
          <g>
            <rect x={sx(ahead.from)} y={pad.t} width={sx(x1) - sx(ahead.from)} height={height - pad.t - pad.b} fill="var(--active)" opacity={0.6} />
            <text x={sx(ahead.from) + 6} y={pad.t + 12} fontSize={10} fill="var(--t3)">{ahead.label}</text>
          </g>
        )}
        {gaps.filter(g => g[1] > x0 && g[0] < x1).map(g => (
          <rect key={g[0]} x={sx(Math.max(g[0], x0))} y={pad.t} width={Math.max(2, sx(Math.min(g[1], x1)) - sx(Math.max(g[0], x0)))} height={height - pad.t - pad.b} fill={`url(#${hatch})`}>
            <title>{gapTitle(g)}</title>
          </rect>
        ))}
        {yt.map(t => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={sy(t)} y2={sy(t)} stroke="var(--line)" />
            <text x={pad.l - 6} y={sy(t)} dy="0.32em" textAnchor="end" fontSize={10} fill="var(--t3)" className="tabular">{formatY(t)}</text>
          </g>
        ))}
        {refs.filter(r => r.y >= y0 && r.y <= y1).map(r => (
          <g key={r.label}>
            <line x1={pad.l} x2={width - pad.r} y1={sy(r.y)} y2={sy(r.y)} stroke="var(--t2)" strokeDasharray="4 4" opacity={0.6} />
            <text x={pad.l + 4} y={sy(r.y) - 3} fontSize={10} fill="var(--t2)">{r.label}</text>
          </g>
        ))}
        {axis && xt.map(t => (
          <text key={t} x={sx(t)} y={height - 6} textAnchor="middle" fontSize={10} fill="var(--t3)">{formatX(t)}</text>
        ))}
        {/* Overlapping bands stack, so each is fainter when there are several. */}
        {bands.map((d, i) => d && <path key={`band-${series[i].label}`} d={d} fill={series[i].color} opacity={bands.filter(Boolean).length > 1 ? 0.12 : 0.2} />)}
        {/* The first series draws last, so it stays on top where lines overlap. */}
        {paths.map((d, i) => ({ d, s: series[i] })).reverse().map(({ d, s }) => (
          <path key={s.label} d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap={s.dash ? 'butt' : 'round'} strokeDasharray={dashArray(s.dash)} />
        ))}
        {hover !== null && (
          <g>
            {!shared && <line x1={sx(hover)} x2={sx(hover)} y1={pad.t} y2={height - pad.b} stroke="var(--t3)" strokeDasharray="2 3" />}
            {series.map((s) => {
              const p = s.points.find(q => q.x === hover)
              return p && p.y !== null ? <circle key={s.label} cx={sx(hover)} cy={sy(p.y)} r={4} fill={s.color} stroke="var(--card)" strokeWidth={2} /> : null
            })}
          </g>
        )}
      </svg>
      {!shared && hover !== null && (
        <Tooltip x={sx(hover)} y={pad.t} width={width}>
          <div className="mb-1 text-fg-2">{formatX(hover)}</div>
          {series.map((s) => {
            const p = s.points.find(q => q.x === hover)
            return (
              <div key={s.label}>
                <div className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 text-fg-2">
                    <LineSwatch color={s.color} dashed={s.dash} />
                    {s.label}
                  </span>
                  <span className="tabular text-fg">{p && p.y !== null ? formatY(p.y) : '–'}</span>
                </div>
                {s.band && p && p.y !== null && (
                  <div className="tabular text-fg-3">low {formatY(p.lo ?? p.y)} · high {formatY(p.hi ?? p.y)}</div>
                )}
              </div>
            )
          })}
          {extra?.(hover)}
        </Tooltip>
      )}
    </div>
  )
}

// The first key stacks at the bottom. `partial`: a day still under way, drawn faint with a dashed outline. `note`: an
// anomaly worth a line in the tooltip (a gap, a camera that fell behind), marked with a dot above the bar.
export function StackedBars({ data, keys, height = 180 }: {
  data: { label: string, values: Record<string, number>, partial?: boolean, note?: string }[]
  keys: { key: string, label: string, color: string }[]
  height?: number
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const hatch = usePatternId()
  const pad = { l: 36, r: 8, t: 8, b: 22 }
  const totals = data.map(d => keys.reduce((a, k) => a + (d.values[k.key] ?? 0), 0))
  const max = Math.max(1, ...totals)
  const band = (width - pad.l - pad.r) / Math.max(1, data.length)
  const bw = Math.max(2, band - 2)
  const sy = (v: number) => (v / max) * (height - pad.t - pad.b)
  const every = Math.ceil(data.length / Math.max(1, Math.floor(width / 70)))
  return (
    <div ref={ref} className="relative">
      <Legend items={keys} gaps={totals.some(t => t === 0)}>
        {data.some(d => d.partial) && (
          <span className="inline-flex items-center gap-1.5 text-fg-3">
            <span className="h-2.5 w-3 rounded-[2px] border border-dashed border-fg-2" />
            day not over
          </span>
        )}
        {data.some(d => d.note) && (
          <span className="inline-flex items-center gap-1.5 text-fg-3">
            <span className="size-1.5 rounded-full bg-warn" />
            worth a look (hover)
          </span>
        )}
      </Legend>
      <svg width={width} height={height} onMouseLeave={() => setHover(null)} role="img">
        <Hatch id={hatch} />
        {ticks(0, max).map(t => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={height - pad.b - sy(t)} y2={height - pad.b - sy(t)} stroke="var(--line)" />
            <text x={pad.l - 6} y={height - pad.b - sy(t)} dy="0.32em" textAnchor="end" fontSize={10} fill="var(--t3)">{t}</text>
          </g>
        ))}
        {data.map((d, i) => {
          let acc = 0
          const x = pad.l + i * band + 1
          return (
            <g key={d.label} onMouseEnter={() => setHover(i)}>
              <rect x={pad.l + i * band} y={pad.t} width={band} height={height - pad.t - pad.b} fill="transparent" />
              {totals[i] === 0 && <rect x={x} y={pad.t} width={bw} height={height - pad.t - pad.b} rx={2} fill={`url(#${hatch})`} />}
              {keys.map((k, ki) => {
                const v = d.values[k.key] ?? 0
                if (!v) return null
                const h = sy(v)
                const y = height - pad.b - acc - h
                acc += h
                const top = ki === keys.length - 1 || keys.slice(ki + 1).every(n => !(d.values[n.key] ?? 0))
                // 2px surface gap between stacked segments; the top segment's data end is rounded.
                return (
                  <rect
                    key={k.key}
                    x={x}
                    y={y}
                    width={bw}
                    height={Math.max(0, h - (top ? 0 : 2))}
                    rx={top ? Math.min(4, bw / 2) : 0}
                    fill={k.color}
                    opacity={(hover === null || hover === i ? 1 : 0.55) * (d.partial ? 0.45 : 1)}
                  />
                )
              })}
              {d.partial && totals[i] > 0 && (
                <rect x={x - 0.5} y={height - pad.b - sy(totals[i]) - 0.5} width={bw + 1} height={sy(totals[i]) + 1} rx={Math.min(4, bw / 2)} fill="none" stroke="var(--t2)" strokeDasharray="3 2" />
              )}
              {d.note && totals[i] > 0 && <circle cx={x + bw / 2} cy={height - pad.b - sy(totals[i]) - 6} r={2.5} fill="var(--warn)" />}
              {i % every === 0 && <text x={x + bw / 2} y={height - 6} textAnchor="middle" fontSize={10} fill="var(--t3)">{d.label}</text>}
            </g>
          )
        })}
      </svg>
      {hover !== null && (
        <Tooltip x={pad.l + hover * band + band / 2} y={pad.t} width={width}>
          <div className="mb-1 text-fg-2">
            {data[hover].label}
            {data[hover].partial && <span className="text-fg-3"> · so far</span>}
          </div>
          {totals[hover] === 0 && <div className="text-fg-3">No stills: the unit wasn't capturing</div>}
          {keys.map(k => (
            <div key={k.key} className="flex justify-between gap-3">
              <span className="text-fg-2">{k.label}</span>
              <span className="tabular">{data[hover].values[k.key] ?? 0}</span>
            </div>
          ))}
          {data[hover].note && <div className="mt-1 max-w-48 text-warn">{data[hover].note}</div>}
        </Tooltip>
      )}
    </div>
  )
}

// Confusion matrix (doc §2): rows are the truth, columns what was called. Shade is the share of the true row, in one
// sequential hue; counts are printed, the diagonal wears an inset ring, and the picked cell a terracotta one.
export function Confusion({ matrix, classes, onPick, picked, rowLabel = 'true', colLabel = 'called' }: {
  matrix: Record<string, Record<string, number>>
  classes: readonly string[]
  onPick?: (truth: string, predicted: string) => void
  picked?: [string, string] | null
  rowLabel?: string
  colLabel?: string
}) {
  const rows = classes.filter(t => Object.values(matrix[t] ?? {}).some(Boolean))
  return (
    <div className="overflow-x-auto">
      <table className="text-xs">
        <thead>
          <tr>
            <th className="px-1.5 py-1 text-left font-normal text-fg-3">{rowLabel} ↓ / {colLabel} →</th>
            {classes.map(c => <th key={c} className="px-1 py-1 font-normal text-fg-2">{c}</th>)}
            <th className="px-1.5 py-1 text-right font-normal text-fg-3">total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const total = Object.values(matrix[t] ?? {}).reduce((a, b) => a + b, 0)
            return (
              <tr key={t}>
                <th className="px-1.5 py-1 text-left font-normal text-fg-2">{t}</th>
                {classes.map((p) => {
                  const v = matrix[t]?.[p] ?? 0
                  const share = total ? v / total : 0
                  const on = picked?.[0] === t && picked?.[1] === p
                  const rings = [t === p ? 'inset 0 0 0 2px var(--t1)' : '', on ? '0 0 0 2px var(--bad)' : ''].filter(Boolean).join(', ')
                  return (
                    <td key={p} className="p-0.5">
                      <button
                        type="button"
                        disabled={!v || !onPick}
                        onClick={() => onPick?.(t, p)}
                        title={`${t} called ${p}: ${v} of ${total} (${Math.round(share * 100)} %)`}
                        className={cx('tabular h-9 w-14 rounded-[5px] text-xs', v && onPick ? 'cursor-pointer hover:brightness-110' : 'cursor-default')}
                        style={{
                          background: `rgba(var(--heat), ${(0.06 + share * 0.94).toFixed(3)})`,
                          color: share > 0.55 ? 'var(--brandink)' : 'var(--t1)',
                          boxShadow: rings || undefined,
                        }}
                      >
                        {v || '·'}
                      </button>
                    </td>
                  )
                })}
                <td className="tabular px-1.5 text-right text-fg-3">{total}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-fg-3">
        <span className="inline-flex items-center gap-1.5">
          share of true row 0
          <span className="h-2 w-16 rounded-sm" style={{ background: 'linear-gradient(90deg, rgba(var(--heat), .06), rgba(var(--heat), 1))' }} />
          100%
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-3 rounded-[3px]" style={{ boxShadow: 'inset 0 0 0 2px var(--t1)' }} />
          diagonal = right
        </span>
      </div>
    </div>
  )
}
