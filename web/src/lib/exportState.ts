import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, type ExportSummary } from '../api'

const KEY = 'research.export'

function read(): string | null {
  try {
    return localStorage.getItem(KEY)
  }
  catch {
    return null
  }
}

// The export every data page reads; remembered per browser, newest by default.
export function useExports() {
  const list = useQuery({ queryKey: ['exports'], queryFn: () => api.get<ExportSummary[]>('/api/exports') })
  const [chosen, setChosen] = useState<string | null>(read)
  const names = list.data?.map(e => e.name) ?? []
  const current = chosen && names.includes(chosen) ? chosen : (names[0] ?? null)
  useEffect(() => {
    const on = (e: StorageEvent) => e.key === KEY && setChosen(e.newValue)
    window.addEventListener('storage', on)
    return () => window.removeEventListener('storage', on)
  }, [])
  const choose = (name: string) => {
    setChosen(name)
    try {
      localStorage.setItem(KEY, name)
    }
    catch { /* private window */ }
    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: name }))
  }
  return { list, current, summary: list.data?.find(e => e.name === current) ?? null, choose }
}
