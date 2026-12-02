import { useEffect, useState } from 'react'

// Hash routes (`#/captures?cid=…`), so the server needs no route table and a reload keeps the place.
export type Route = { page: string, params: URLSearchParams }

function parse(): Route {
  const [path, query = ''] = window.location.hash.replace(/^#\/?/, '').split('?')
  return { page: path || 'overview', params: new URLSearchParams(query) }
}

export function href(page: string, params: Record<string, string | number | undefined | null> = {}): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v))
  }
  const s = q.toString()
  return `#/${page}${s ? `?${s}` : ''}`
}

export function go(page: string, params: Record<string, string | number | undefined | null> = {}, replace = false): void {
  const next = href(page, params)
  if (replace) window.history.replaceState(null, '', next)
  else window.location.hash = next
  if (replace) window.dispatchEvent(new HashChangeEvent('hashchange'))
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parse)
  useEffect(() => {
    const on = () => setRoute(parse())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}
