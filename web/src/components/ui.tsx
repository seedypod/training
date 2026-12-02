import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { CLASSES } from '../api'

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

export function Card({ title, actions, children, className }: { title?: ReactNode, actions?: ReactNode, children: ReactNode, className?: string }) {
  return (
    <section className={cx('rounded-card border border-line bg-surface', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 className="text-sm font-semibold">{title}</h2>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  )
}

export function PageHeader({ title, sub, actions }: { title: string, sub?: ReactNode, actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {sub && <p className="mt-1 max-w-3xl text-sm text-fg-2">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger', small?: boolean }

export function Button({ variant = 'ghost', small, className, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        'inline-flex items-center gap-1.5 rounded-ctl border font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        small ? 'px-2.5 py-1 text-xs' : 'px-3.5 py-1.5 text-sm',
        variant === 'primary' && 'border-transparent bg-fg text-app hover:opacity-90',
        variant === 'ghost' && 'border-line-2 bg-transparent text-fg hover:bg-active',
        variant === 'danger' && 'border-danger/50 text-danger hover:bg-danger/10',
        className,
      )}
    />
  )
}

export function Stat({ label, value, sub }: { label: string, value: ReactNode, sub?: ReactNode }) {
  return (
    <div className="rounded-card border border-line bg-surface px-4 py-3">
      <div className="text-xs text-fg-2">{label}</div>
      <div className="tabular mt-1 text-2xl font-semibold">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-fg-3">{sub}</div>}
    </div>
  )
}

export const stateColor = (state: string | null | undefined) =>
  state && (CLASSES as readonly string[]).includes(state) ? `var(--state-${state})` : 'var(--text-3)'

// A pod state always travels with its name: three of the five colours are under 3:1 on the light surface.
export function StateChip({ state, conf, title }: { state: string | null | undefined, conf?: number | null, title?: string }) {
  if (!state) return <span className="text-fg-3">–</span>
  return (
    <span title={title} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-line-2 px-1.5 py-0.5 text-xs">
      <span className="size-2 rounded-full" style={{ background: stateColor(state) }} />
      {state}
      {conf !== undefined && conf !== null && <span className="tabular text-fg-3">{Math.round(conf * 100)}%</span>}
    </span>
  )
}

export function Tag({ children, tone }: { children: ReactNode, tone?: 'ok' | 'warn' | 'danger' }) {
  return (
    <span className={cx(
      'inline-flex items-center rounded-[3px] border px-1.5 py-0.5 text-xs whitespace-nowrap',
      !tone && 'border-line-2 text-fg-2',
      tone === 'ok' && 'border-ok/40 text-ok',
      tone === 'warn' && 'border-warn/40 text-warn',
      tone === 'danger' && 'border-danger/40 text-danger',
    )}
    >
      {children}
    </span>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-card border border-dashed border-line-2 px-4 py-8 text-center text-sm text-fg-2">{children}</div>
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null
  return <div role="alert" className="rounded-ctl border border-danger/40 px-3 py-2 text-sm text-danger">{error instanceof Error ? error.message : String(error)}</div>
}

export function Loading({ what = 'Loading' }: { what?: string }) {
  return <div className="py-6 text-sm text-fg-3">{what}…</div>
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

export const inputClass = 'w-full rounded-ctl border border-line-2 bg-app px-2.5 py-1.5 text-sm text-fg outline-none focus:border-fg-3'

export function Select({ value, onChange, options, className }: { value: string, onChange: (v: string) => void, options: { value: string, label: string }[], className?: string }) {
  return (
    <select value={value} onChange={e => onChange(e.target.value)} className={cx(inputClass, 'w-auto', className)}>
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T, onChange: (v: T) => void, options: { value: T, label: string }[] }) {
  return (
    <div role="radiogroup" className="inline-flex rounded-ctl border border-line-2 p-0.5">
      {options.map(o => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx('rounded-[6px] px-2.5 py-1 text-xs', value === o.value ? 'bg-active text-fg' : 'text-fg-2 hover:text-fg')}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Check({ checked, onChange, children }: { checked: boolean, onChange: (v: boolean) => void, children: ReactNode }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-fg-2">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} className="accent-current" />
      {children}
    </label>
  )
}

export function StatusTag({ status }: { status: string }) {
  const tone = status === 'done' ? 'ok' : status === 'running' ? 'warn' : status === 'failed' ? 'danger' : undefined
  return <Tag tone={tone}>{status === 'running' ? '● running' : status}</Tag>
}
