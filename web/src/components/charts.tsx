import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'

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

export function Legend({ items }: { items: { label: string, color: string }[] }) {
  return (
    <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-2">
      {items.map(i => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-3 rounded" style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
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

export type Series = { label: string, color: string, points: { x: number, y: number | null }[] }

export function LineChart({ series, height = 200, yMin, yMax, formatX, formatY, onPick }: {
  series: Series[]
  height?: number
  yMin?: number
  yMax?: number
  formatX: (x: number) => string
  formatY: (y: number) => string
  onPick?: (x: number) => void
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const pad = { l: 48, r: 12, t: 8, b: 22 }
  const xs = series.flatMap(s => s.points.map(p => p.x))
  const ys = series.flatMap(s => s.points.map(p => p.y).filter((y): y is number => y !== null))
  const x0 = Math.min(...xs)
  const x1 = Math.max(...xs)
  const lo = yMin ?? Math.min(...ys)
  const hi = yMax ?? Math.max(...ys)
  const y0 = lo === hi ? lo - 1 : lo
  const y1 = lo === hi ? hi + 1 : hi
  const sx = (x: number) => pad.l + ((x - x0) / (x1 - x0 || 1)) * (width - pad.l - pad.r)
  const sy = (y: number) => pad.t + (1 - (y - y0) / (y1 - y0)) * (height - pad.t - pad.b)
  const allX = useMemo(() => [...new Set(xs)].sort((a, b) => a - b), [series])
  if (!xs.length) return <div className="py-6 text-sm text-fg-3">No data</div>

  const paths = series.map((s) => {
    let d = ''
    let pen = false
    for (const p of s.points) {
      if (p.y === null) {
        pen = false
        continue
      }
      d += `${pen ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`
      pen = true
    }
    return d
  })
  const nearest = (px: number) => {
    const x = x0 + ((px - pad.l) / (width - pad.l - pad.r)) * (x1 - x0)
    let best = allX[0]
    for (const v of allX) if (Math.abs(v - x) < Math.abs(best - x)) best = v
    return best
  }
  const xt = ticks(x0, x1, Math.max(2, Math.floor(width / 140)))

  return (
    <div ref={ref} className="relative">
      {series.length > 1 && <Legend items={series} />}
      <svg
        width={width}
        height={height}
        className={onPick ? 'cursor-pointer' : undefined}
        onMouseMove={e => setHover(nearest(e.nativeEvent.offsetX))}
        onMouseLeave={() => setHover(null)}
        onClick={() => hover !== null && onPick?.(hover)}
        role="img"
      >
        {ticks(y0, y1).map(t => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={sy(t)} y2={sy(t)} stroke="var(--grid)" />
            <text x={pad.l - 6} y={sy(t)} dy="0.32em" textAnchor="end" fontSize={10} fill="var(--text-3)" className="tabular">{formatY(t)}</text>
          </g>
        ))}
        {xt.map(t => (
          <text key={t} x={sx(t)} y={height - 6} textAnchor="middle" fontSize={10} fill="var(--text-3)">{formatX(t)}</text>
        ))}
        {paths.map((d, i) => <path key={series[i].label} d={d} fill="none" stroke={series[i].color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
        {hover !== null && (
          <g>
            <line x1={sx(hover)} x2={sx(hover)} y1={pad.t} y2={height - pad.b} stroke="var(--text-3)" strokeDasharray="2 3" />
            {series.map((s) => {
              const p = s.points.find(q => q.x === hover)
              return p && p.y !== null ? <circle key={s.label} cx={sx(hover)} cy={sy(p.y)} r={4} fill={s.color} stroke="var(--surface-card)" strokeWidth={2} /> : null
            })}
          </g>
        )}
      </svg>
      {hover !== null && (
        <Tooltip x={sx(hover)} y={pad.t} width={width}>
          <div className="mb-1 text-fg-2">{formatX(hover)}</div>
          {series.map((s) => {
            const p = s.points.find(q => q.x === hover)
            return (
              <div key={s.label} className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 text-fg-2">
                  <span className="h-0.5 w-2.5" style={{ background: s.color }} />
                  {s.label}
                </span>
                <span className="tabular text-fg">{p && p.y !== null ? formatY(p.y) : '–'}</span>
              </div>
            )
          })}
        </Tooltip>
      )}
    </div>
  )
}

export function StackedBars({ data, keys, height = 180 }: {
  data: { label: string, values: Record<string, number> }[]
  keys: { key: string, label: string, color: string }[]
  height?: number
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const pad = { l: 36, r: 8, t: 8, b: 22 }
  const totals = data.map(d => keys.reduce((a, k) => a + (d.values[k.key] ?? 0), 0))
  const max = Math.max(1, ...totals)
  const band = (width - pad.l - pad.r) / Math.max(1, data.length)
  const bw = Math.max(2, band - 2)
  const sy = (v: number) => (v / max) * (height - pad.t - pad.b)
  const every = Math.ceil(data.length / Math.max(1, Math.floor(width / 70)))
  return (
    <div ref={ref} className="relative">
      <Legend items={keys} />
      <svg width={width} height={height} onMouseLeave={() => setHover(null)} role="img">
        {ticks(0, max).map(t => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={height - pad.b - sy(t)} y2={height - pad.b - sy(t)} stroke="var(--grid)" />
            <text x={pad.l - 6} y={height - pad.b - sy(t)} dy="0.32em" textAnchor="end" fontSize={10} fill="var(--text-3)">{t}</text>
          </g>
        ))}
        {data.map((d, i) => {
          let acc = 0
          const x = pad.l + i * band + 1
          return (
            <g key={d.label} onMouseEnter={() => setHover(i)}>
              <rect x={pad.l + i * band} y={pad.t} width={band} height={height - pad.t - pad.b} fill="transparent" />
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
                    opacity={hover === null || hover === i ? 1 : 0.55}
                  />
                )
              })}
              {i % every === 0 && <text x={x + bw / 2} y={height - 6} textAnchor="middle" fontSize={10} fill="var(--text-3)">{d.label}</text>}
            </g>
          )
        })}
      </svg>
      {hover !== null && (
        <Tooltip x={pad.l + hover * band + band / 2} y={pad.t} width={width}>
          <div className="mb-1 text-fg-2">{data[hover].label}</div>
          {keys.map(k => (
            <div key={k.key} className="flex justify-between gap-3">
              <span className="text-fg-2">{k.label}</span>
              <span className="tabular">{data[hover].values[k.key] ?? 0}</span>
            </div>
          ))}
        </Tooltip>
      )}
    </div>
  )
}

// Confusion matrix: one sequential hue by share of the row (what each true class was called), counts printed in each cell.
export function Confusion({ matrix, classes, onPick, picked }: {
  matrix: Record<string, Record<string, number>>
  classes: readonly string[]
  onPick?: (truth: string, predicted: string) => void
  picked?: [string, string] | null
}) {
  const rows = classes.filter(t => Object.values(matrix[t] ?? {}).some(Boolean))
  return (
    <div className="overflow-x-auto">
      <table className="text-xs">
        <thead>
          <tr>
            <th className="px-2 py-1 text-left font-normal text-fg-3">truth ↓ / said →</th>
            {classes.map(c => <th key={c} className="px-2 py-1 font-normal text-fg-2">{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const total = Object.values(matrix[t] ?? {}).reduce((a, b) => a + b, 0)
            return (
              <tr key={t}>
                <th className="px-2 py-1 text-left font-normal text-fg-2">{t}</th>
                {classes.map((p) => {
                  const v = matrix[t]?.[p] ?? 0
                  const share = total ? v / total : 0
                  const on = picked?.[0] === t && picked?.[1] === p
                  return (
                    <td key={p} className="p-0.5">
                      <button
                        type="button"
                        disabled={!v || !onPick}
                        onClick={() => onPick?.(t, p)}
                        title={`${t} said ${p}: ${v} of ${total} (${Math.round(share * 100)} %)`}
                        className={`tabular h-9 w-16 rounded-[4px] text-xs ${on ? 'ring-2 ring-fg' : ''} ${v && onPick ? 'cursor-pointer' : 'cursor-default'}`}
                        style={{
                          background: v ? `color-mix(in oklab, var(--seq-1) ${Math.round(12 + share * 88)}%, var(--seq-0))` : 'transparent',
                          color: share > 0.45 ? 'white' : 'var(--text-1)',
                          outline: t === p ? '1px dashed var(--text-3)' : undefined,
                          outlineOffset: -1,
                        }}
                      >
                        {v || ''}
                      </button>
                    </td>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
