import { useEffect, useRef, useState } from 'react'
import { api } from '../api'

// Follows a job's log.txt by byte offset while it runs; one small request a second, only for an open job.
export function JobLog({ id, running, height = 'h-80' }: { id: string, running: boolean, height?: string }) {
  const [text, setText] = useState('')
  const offset = useRef(0)
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    offset.current = 0
    setText('')
    let stop = false
    let timer: number | undefined
    const tick = async () => {
      try {
        const r = await api.get<{ text: string, offset: number, status: string }>(`/api/jobs/${encodeURIComponent(id)}/log?offset=${offset.current}`)
        if (stop) return
        if (r.text) {
          offset.current = r.offset
          setText(t => t + r.text)
        }
        if (r.status === 'running') timer = window.setTimeout(tick, 1000)
      }
      catch {
        if (!stop) timer = window.setTimeout(tick, 3000)
      }
    }
    void tick()
    return () => {
      stop = true
      window.clearTimeout(timer)
    }
  }, [id, running])
  useEffect(() => {
    const el = box.current
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight
  }, [text])
  return (
    <pre ref={box} className={`${height} overflow-auto rounded-ctl border border-line bg-app p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg-2`}>
      {text || 'No output yet.'}
    </pre>
  )
}
