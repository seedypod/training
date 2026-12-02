import { Download } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { Button, Tag } from './ui'

// Follows a job's log.txt by byte offset while it runs; one small request a second, only for an open job.
// While live it keeps to the tail (a block cursor marks it) until you scroll up; scrolling back down follows again.
export function JobLog({ id, running, height = 'h-80', onText }: { id: string, running: boolean, height?: string, onText?: (text: string) => void }) {
  const [text, setText] = useState('')
  const [follow, setFollow] = useState(true)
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
    onText?.(text)
    const el = box.current
    if (el && follow) el.scrollTop = el.scrollHeight
  }, [text, follow, onText])
  const save = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    a.download = `${id}.log`
    a.click()
    URL.revokeObjectURL(a.href)
  }
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        {running && (follow ? <Tag tone="ok">following</Tag> : <Tag>paused · scroll down to follow</Tag>)}
        <span className="flex-1" />
        <Button small variant="ghost" icon={<Download />} disabled={!text} onClick={save}>Save</Button>
      </div>
      <pre
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget
          setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24)
        }}
        className={`${height} overflow-auto rounded-ctl border border-line bg-app p-3 font-mono text-[11.5px] leading-[1.6] whitespace-pre-wrap break-words text-fg-2`}
      >
        {text || (running ? '' : 'No output yet.')}
        {running && <span className="ml-px inline-block h-[1.1em] w-[0.6em] translate-y-[0.2em] animate-pulse bg-fg-2" aria-hidden />}
      </pre>
    </div>
  )
}
