import { useQuery } from '@tanstack/react-query'
import { api, paths, type Model, type Timeline } from '../api'
import type { Gap } from '../components/charts'
import type { Lane } from '../components/Swimlanes'

// Up to three local models, newest first: the reader colours (--reader-1..3) and the lanes stay readable.
export const MAX_MODELS = 3

export function useTimeline(exp: string | null, slots: number[] = []) {
  const models = useQuery({ queryKey: ['models'], queryFn: () => api.get<Model[]>('/api/models') })
  const ids = (models.data ?? []).slice(0, MAX_MODELS).map(m => m.id)
  return useQuery({
    queryKey: ['timeline', exp, ids, slots],
    queryFn: () => api.get<Timeline>(paths.timeline(exp!, ids, slots)),
    enabled: !!exp && models.isSuccess,
    staleTime: Infinity,
  })
}

export function lanesFor(tl: Timeline, slot: number): Lane[] {
  const cam = tl.cameras[slot <= 15 ? 'upper' : 'lower']
  const rows = tl.slots[String(slot)]
  if (!cam || !rows) return []
  const ts = cam.ts.map(Date.parse)
  const gaps = gapsOf(tl, slot)
  return tl.readers.map(r => ({ key: r.key, label: r.label, ts, ids: cam.ids, cells: rows[r.key], sparse: r.key === 'label' || r.key === 'verified', gaps }))
}

export function gapsOf(tl: Timeline, slot: number): Gap[] {
  return (tl.cameras[slot <= 15 ? 'upper' : 'lower']?.gaps ?? []).map(([a, b]) => [Date.parse(a), Date.parse(b)] as Gap)
}
