import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

// Lights-off hours behind a LineChart: a shaded column per span, under the chart's grid and lines. It sizes itself
// the way LineChart does (the same box, padding and x domain), so pass the chart the same `domain` and padding.

export type Span = [number, number]

export function NightShade({ spans, domain, height, padLeft = 48, padRight = 12, axis = true, children }: {
  spans: Span[]
  domain: [number, number]
  height: number
  padLeft?: number
  padRight?: number
  axis?: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)
  useLayoutEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(200, Math.floor(e.contentRect.width))))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  const [x0, x1] = domain
  const top = 8
  const bottom = axis ? 22 : 6
  const sx = (x: number) => padLeft + ((x - x0) / (x1 - x0 || 1)) * (width - padLeft - padRight)
  return (
    <div ref={ref} className="relative">
      <svg width={width} height={height} className="pointer-events-none absolute top-0 left-0" aria-hidden>
        {spans.filter(s => s[1] > x0 && s[0] < x1).map(s => (
          <rect key={s[0]} x={sx(Math.max(s[0], x0))} y={top} width={sx(Math.min(s[1], x1)) - sx(Math.max(s[0], x0))} height={height - top - bottom} style={{ fill: 'rgba(var(--heat), 0.07)' }} />
        ))}
      </svg>
      {children}
    </div>
  )
}

export function NightSwatch() {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="h-2.5 w-3 rounded-[2px] border border-line-2" style={{ background: 'rgba(var(--heat), 0.07)' }} />
      lights off (from dark stills)
    </span>
  )
}

export const inSpan = (spans: Span[], x: number) => spans.some(s => x >= s[0] && x <= s[1])
