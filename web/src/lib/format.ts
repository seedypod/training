export const pct = (v: number | null | undefined, digits = 1) => (v === null || v === undefined ? '–' : `${(v * 100).toFixed(digits)} %`)
export const num = (v: number | null | undefined) => (v === null || v === undefined ? '–' : v.toLocaleString())
export const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`

export function when(ts: string | null | undefined, tz?: string): string {
  if (!ts) return '–'
  return new Date(ts).toLocaleString(undefined, { timeZone: tz, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function day(ts: string, tz?: string): string {
  return new Date(ts).toLocaleDateString(undefined, { timeZone: tz, month: 'short', day: 'numeric' })
}

export function duration(from: string, to: string | null): string {
  const s = Math.round(((to ? new Date(to) : new Date()).getTime() - new Date(from).getTime()) / 1000)
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
}

// The unit counts pods 1-15 on the upper camera and 16-30 on the lower.
export const cameraOf = (slot: number) => (slot <= 15 ? 'upper' : 'lower')
export const slotsOf = (camera: string) => Array.from({ length: 15 }, (_, i) => i + (camera === 'upper' ? 1 : 16))
