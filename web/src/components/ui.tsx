import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { CLASSES } from '../api'
import { href } from '../lib/router'

// The shared components of the Research design (implementation doc §2). Pages build from these, never raw colours.

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

export function Card({ title, sub, actions, children, className, flush }: {
  title?: ReactNode
  sub?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  flush?: boolean
}) {
  return (
    <section className={cx('min-w-0 rounded-card border border-line bg-surface', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">{title}</h2>
          {sub && <span className="text-xs text-fg-3">{sub}</span>}
          <span className="flex-1" />
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={flush ? undefined : 'p-4'}>{children}</div>
    </section>
  )
}

export function PageHeader({ title, sub, actions }: { title: string, sub?: ReactNode, actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-[22px] font-bold tracking-[-0.015em]">{title}</h1>
        {sub && <p className="mt-1 max-w-3xl text-[13px] text-fg-2">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'pri' | 'primary' | 'ghost' | 'danger'
  small?: boolean
  icon?: ReactNode
  kbd?: string
}

export function Button({ variant = 'default', small, icon, kbd, className, children, ...rest }: ButtonProps) {
  const v = variant === 'primary' ? 'pri' : variant
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        'inline-flex shrink-0 items-center gap-1.5 rounded-ctl border font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45',
        small ? 'h-[26px] px-2.5 text-xs' : 'h-8 px-3 text-[13px]',
        v === 'default' && 'border-line-2 bg-surface text-fg hover:bg-active',
        v === 'pri' && 'border-transparent bg-brand text-brandink hover:brightness-110',
        v === 'ghost' && 'border-transparent bg-transparent text-fg-2 hover:bg-active hover:text-fg',
        v === 'danger' && 'border-danger/60 bg-transparent text-danger hover:bg-badbg',
        className,
      )}
    >
      {kbd && <Kbd>{kbd}</Kbd>}
      {icon && <span className="[&>svg]:size-3.5">{icon}</span>}
      {children}
    </button>
  )
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded-[4px] border border-b-2 border-line-2 px-1 font-mono text-[11px] leading-4 text-fg-2">{children}</kbd>
}

export function StatTile({ label, value, sub, open }: { label: string, value: ReactNode, sub?: ReactNode, open?: string }) {
  return (
    <div className="min-w-0 rounded-card border border-line bg-surface px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="sp-overline">{label}</span>
        {open && <a className="text-xs text-link" href={open}>Open →</a>}
      </div>
      <div className="tabular mt-1 text-[26px] leading-tight font-bold">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-fg-2">{sub}</div>}
    </div>
  )
}

export const Stat = StatTile

/** Optional features wear this until they're accepted (doc §6). */
export function Suggest({ title, children }: { title?: ReactNode, children: ReactNode }) {
  return (
    <div className="rounded-card border border-dashed border-line-2 p-3">
      <div className="mb-2 flex items-center gap-2">
        <Tag tone="warn">Suggested · optional</Tag>
        {title && <span className="text-[13px] font-semibold">{title}</span>}
      </div>
      {children}
    </div>
  )
}

export const stateColor = (state: string | null | undefined) =>
  state === 'seeded'
    ? 'var(--empty)'
    : state && (CLASSES as readonly string[]).includes(state) ? `var(--${state})` : 'var(--t3)'

/** A pod state always travels with its name. `seeded` is a ring in the empty colour (it trains as empty); `unclear`
 *  a ring in the quiet ink. */
export function StateChip({ state, conf, title, sm }: { state: string | null | undefined, conf?: number | null, title?: string, sm?: boolean }) {
  if (!state) return <span className="text-fg-3">–</span>
  const ring = state === 'seeded' || state === 'unclear'
  return (
    <span
      title={title}
      className={cx('inline-flex items-center gap-1.5 rounded-full bg-active whitespace-nowrap', sm ? 'h-[18px] px-2 text-[11px]' : 'h-[22px] px-2.5 text-xs')}
    >
      <span
        className="size-2 shrink-0 rounded-full"
        style={ring ? { boxShadow: `inset 0 0 0 1.5px ${stateColor(state)}` } : { background: stateColor(state) }}
      />
      {state}
      {conf !== undefined && conf !== null && <span className="tabular text-fg-3">{Math.round(conf * 100)}%</span>}
    </span>
  )
}

export function Tag({ children, tone, solid, title }: { children: ReactNode, tone?: 'ok' | 'warn' | 'danger' | 'bad', solid?: boolean, title?: string }) {
  const t = tone === 'danger' ? 'bad' : tone
  return (
    <span
      title={title}
      className={cx(
        'inline-flex h-5 items-center gap-1 rounded-tag border px-1.5 text-[11px] font-semibold whitespace-nowrap',
        !t && !solid && 'border-line-2 text-fg-2',
        !t && solid && 'border-transparent bg-active text-fg',
        t === 'ok' && 'border-ok/40 bg-okbg text-ok',
        t === 'warn' && 'border-warn/40 bg-warnbg text-warn',
        t === 'bad' && 'border-danger/40 bg-badbg text-danger',
      )}
    >
      {children}
    </span>
  )
}

export function StatusTag({ status }: { status: string }) {
  if (status === 'running') {
    return (
      <Tag tone="ok">
        <span className="size-1.5 animate-pulse rounded-full bg-ok" />
        running
      </Tag>
    )
  }
  if (status === 'done') return <Tag solid>done</Tag>
  if (status === 'failed') return <Tag tone="bad">failed</Tag>
  if (status === 'interrupted') return <Tag tone="warn">interrupted</Tag>
  return <Tag>{status}</Tag>
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-card border border-dashed border-line-2 px-4 py-8 text-center text-[13px] text-fg-2">{children}</div>
}

// The four states every screen renders (doc §3).

export function NoDataset() {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-card border border-line bg-surface px-6 py-10 text-center">
      <img src="/brand/icon-64.png" alt="" className="mx-auto mb-3 size-12" />
      <h2 className="text-lg font-semibold">No dataset yet</h2>
      <p className="mt-1 text-[13px] text-fg-2">Sync copies the unit's photos over SSH and downloads a dataset export. Both only read from the unit.</p>
      <div className="mt-4 flex justify-center gap-2">
        <a href={href('sync')}><Button variant="pri">Sync now</Button></a>
        <a href={href('sync')}><Button>Check unit settings</Button></a>
      </div>
    </div>
  )
}

export function Loading({ what = 'Loading', tiles = 0 }: { what?: string, tiles?: number }) {
  return (
    <div className="py-4">
      <div className="mb-3 flex items-center gap-2 text-[13px] text-fg-3">
        <Loader2 className="size-3.5 animate-spin" />
        {what}…
      </div>
      {tiles > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
          {Array.from({ length: tiles }, (_, i) => <div key={i} className="skeleton aspect-[4/3]" />)}
        </div>
      )}
    </div>
  )
}

export function ErrorBox({ error, onRetry, title }: { error: unknown, onRetry?: () => void, title?: string }) {
  if (!error) return null
  const message = error instanceof Error ? error.message : String(error)
  return (
    <div role="alert" className="my-3 rounded-card border border-danger/40 bg-badbg px-4 py-3">
      <div className="flex items-center gap-2 text-[13px] font-semibold text-danger">
        <AlertTriangle className="size-4" />
        {title ?? 'Something went wrong'}
      </div>
      <div className="mt-1 font-mono text-xs break-words text-fg-2">{message}</div>
      <div className="mt-2 flex flex-wrap gap-2">
        {onRetry && <Button small icon={<RefreshCw />} onClick={onRetry}>Retry</Button>}
        {/no photo|sync/i.test(message) && <a href={href('sync')}><Button small>Sync again</Button></a>}
        {/not found/i.test(message) && <a href={href('sync')}><Button small>Pick another dataset</Button></a>}
      </div>
    </div>
  )
}

export function PhotosMissing({ missing }: { missing: number }) {
  if (missing <= 0) return null
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3 rounded-card border border-warn/40 bg-warnbg px-4 py-2.5 text-[13px] text-warn">
      <AlertTriangle className="size-4 shrink-0" />
      <span className="flex-1">{missing} {missing === 1 ? 'still has' : 'stills have'} no photo here — Sync copies them.</span>
      <a href={href('sync')}><Button small>Sync photos</Button></a>
    </div>
  )
}

export function Field({ label, help, children }: { label: string, help?: ReactNode, children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-fg-2">{label}</span>
      <div className="mt-1">{children}</div>
      {help && <span className="mt-1 block text-xs text-fg-3">{help}</span>}
    </label>
  )
}

export const inputClass = 'h-8 w-full rounded-ctl border border-line-2 bg-app px-2.5 text-[13px] text-fg outline-none focus:border-fg-3'

export function Select({ value, onChange, options, className }: { value: string, onChange: (v: string) => void, options: { value: string, label: string }[], className?: string }) {
  return (
    <select value={value} onChange={e => onChange(e.target.value)} className={cx(inputClass, 'w-auto max-w-full', className)}>
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )
}

export function Segmented<T extends string>({ value, onChange, options, label }: {
  value: T
  onChange: (v: T) => void
  options: { value: T, label: ReactNode, count?: number }[]
  label?: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex max-w-full flex-wrap rounded-ctl border border-line-2 bg-app p-0.5">
      {options.map(o => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            'inline-flex h-[22px] items-center gap-1 rounded-[5px] px-2.5 text-xs whitespace-nowrap',
            value === o.value ? 'bg-active text-fg ring-1 ring-line-2' : 'text-fg-2 hover:text-fg',
          )}
        >
          {o.label}
          {o.count !== undefined && <span className="tabular text-fg-3">{o.count}</span>}
        </button>
      ))}
    </div>
  )
}

export function Check({ checked, onChange, children }: { checked: boolean, onChange: (v: boolean) => void, children: ReactNode }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-fg-2">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} className="accent-[var(--brand)]" />
      {children}
    </label>
  )
}
