import { ChartGantt, ClipboardCheck, Dumbbell, History, Images, LayoutDashboard, Menu, Monitor, Moon, RefreshCw, Sprout, Sun, Tags, Thermometer, X, Boxes } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { RunningJob, RunningJobCompact } from './components/RunningJob'
import { cx, NoDataset, Segmented, Select } from './components/ui'
import { mb } from './lib/format'
import { useExports } from './lib/exportState'
import { href, useRoute } from './lib/router'
import { CapturesPage } from './pages/Captures'
import { JobsPage } from './pages/Jobs'
import { LabelsPage } from './pages/Labels'
import { ModelsPage } from './pages/Models'
import { OverviewPage } from './pages/Overview'
import { PodPage } from './pages/Pod'
import { ReviewPage } from './pages/Review'
import { SyncPage } from './pages/Sync'
import { TelemetryPage } from './pages/Telemetry'
import { TimelinePage } from './pages/Timeline'
import { TrainPage } from './pages/Train'

type Item = { page: string, label: string, icon: ReactNode }

const NAV: { group: string, items: Item[] }[] = [
  { group: 'Data', items: [
    { page: 'overview', label: 'Overview', icon: <LayoutDashboard /> },
    { page: 'captures', label: 'Stills', icon: <Images /> },
    { page: 'pod', label: 'One pod', icon: <Sprout /> },
    { page: 'labels', label: 'Labels', icon: <Tags /> },
    { page: 'telemetry', label: 'Sensors', icon: <Thermometer /> },
  ] },
  { group: 'Models', items: [
    { page: 'timeline', label: 'Timeline', icon: <ChartGantt /> },
    { page: 'review', label: 'Review labels', icon: <ClipboardCheck /> },
    { page: 'train', label: 'Train', icon: <Dumbbell /> },
    { page: 'models', label: 'Models', icon: <Boxes /> },
    { page: 'jobs', label: 'Runs', icon: <History /> },
  ] },
  { group: 'Unit', items: [{ page: 'sync', label: 'Sync & settings', icon: <RefreshCw /> }] },
]

const TITLES = Object.fromEntries(NAV.flatMap(g => g.items.map(i => [i.page, i.label])))
// Pages that read a dataset; without one they show the shared "No dataset yet" state.
const NEEDS_DATA = new Set(['overview', 'captures', 'pod', 'labels', 'telemetry', 'timeline', 'review', 'train'])

type Theme = 'system' | 'light' | 'dark'

function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const saved = localStorage.getItem('research.theme')
      return saved === 'light' || saved === 'dark' ? saved : 'system'
    }
    catch {
      return 'system'
    }
  })
  useEffect(() => {
    if (theme === 'system') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('research.theme', theme)
    }
    catch { /* private window */ }
  }, [theme])
  return [theme, setTheme]
}

function Brand({ small }: { small?: boolean }) {
  return (
    <a href={href('overview')} className="flex items-center gap-2.5">
      <img src="/brand/icon-64.png" alt="" className={small ? 'size-7' : 'size-[30px]'} />
      <div className="leading-tight">
        <div className={cx('font-semibold tracking-tight', small ? 'text-[13px]' : 'text-[15px]')}>seedypod <span className="font-bold">research</span></div>
        {!small && <div className="text-xs text-fg-3">off-device data & models</div>}
      </div>
    </a>
  )
}

export function App() {
  const route = useRoute()
  const exports = useExports()
  const [theme, setTheme] = useTheme()
  const [menu, setMenu] = useState(false)
  useEffect(() => setMenu(false), [route.page, route.params])
  const page = route.page.split('/')[0] || 'overview'
  const exp = exports.current
  const s = exports.summary

  let body: ReactNode
  if (NEEDS_DATA.has(page) && exports.list.isSuccess && !exp) body = <NoDataset />
  else {
    switch (page) {
      case 'captures': body = <CapturesPage exp={exp} params={route.params} />
        break
      case 'pod': body = <PodPage exp={exp} params={route.params} />
        break
      case 'labels': body = <LabelsPage exp={exp} />
        break
      case 'telemetry': body = <TelemetryPage exp={exp} />
        break
      case 'review': body = <ReviewPage exp={exp} />
        break
      case 'timeline': body = <TimelinePage exp={exp} />
        break
      case 'train': body = <TrainPage exp={exp} />
        break
      case 'models': body = <ModelsPage exp={exp} />
        break
      case 'jobs': body = <JobsPage params={route.params} />
        break
      case 'sync': body = <SyncPage exportsQuery={exports.list} />
        break
      default: body = <OverviewPage exp={exp} />
    }
  }

  const nav = (
    <>
      <div className="mb-4">
        <div className="sp-overline mb-1 px-1">Dataset</div>
        {exports.list.data?.length
          ? (
              <Select
                value={exp ?? ''}
                onChange={exports.choose}
                className="w-full font-mono text-xs"
                options={exports.list.data.map(e => ({ value: e.name, label: e.name.replace(/^seedypod-/, '') }))}
              />
            )
          : <a href={href('sync')} className="px-1 text-[13px] text-link">Sync from the unit →</a>}
        {s && <div className="mt-1 px-1 text-xs text-fg-3">{s.captures} stills · {s.photos} photos here · {mb(s.bytes)}</div>}
      </div>
      <div className="mb-4"><RunningJob /></div>
      <nav className="space-y-4">
        {NAV.map(g => (
          <div key={g.group}>
            <div className="sp-overline px-2 pb-1">{g.group}</div>
            {g.items.map(i => (
              <a
                key={i.page}
                href={href(i.page)}
                aria-current={page === i.page ? 'page' : undefined}
                className={cx(
                  'flex items-center gap-2.5 rounded-ctl px-2 py-1.5 text-[13px] [&_svg]:size-4',
                  page === i.page ? 'bg-active text-fg [&_svg]:text-brand' : 'text-fg-2 hover:text-fg [&_svg]:text-fg-3',
                )}
              >
                {i.icon}
                {i.label}
              </a>
            ))}
          </div>
        ))}
      </nav>
    </>
  )

  const footer = (
    <div className="space-y-2">
      <Segmented
        label="Theme"
        value={theme}
        onChange={setTheme}
        options={[
          { value: 'system', label: <Monitor className="size-3.5" aria-label="System theme" /> },
          { value: 'dark', label: <Moon className="size-3.5" aria-label="Dark theme" /> },
          { value: 'light', label: <Sun className="size-3.5" aria-label="Light theme" /> },
        ]}
      />
      {s && <div className="truncate font-mono text-[11px] text-fg-3">{s.unit?.name ?? 'unit'} · core {s.core}</div>}
    </div>
  )

  return (
    <div className="flex min-h-full flex-col sm:flex-row">
      <aside className="hidden w-[236px] shrink-0 border-r border-line bg-surface sm:sticky sm:top-0 sm:flex sm:h-screen sm:flex-col">
        <div className="px-4 pt-5 pb-4"><Brand /></div>
        <div className="flex-1 overflow-y-auto px-3">{nav}</div>
        <div className="border-t border-line px-4 py-3">{footer}</div>
      </aside>
      <header className="sticky top-0 z-30 flex h-[52px] items-center gap-3 border-b border-line bg-surface px-3 sm:hidden">
        <img src="/brand/icon-64.png" alt="" className="size-7" />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="text-[11px] text-fg-3">seedypod research</div>
          <div className="truncate text-[13px] font-semibold">{TITLES[page] ?? 'Overview'}</div>
        </div>
        <RunningJobCompact />
        <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-ctl border border-line-2 px-2.5 text-[13px]" onClick={() => setMenu(true)} aria-expanded={menu}>
          <Menu className="size-4" />
          Menu
        </button>
      </header>
      {menu && (
        <div className="fixed inset-0 z-40 sm:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <button type="button" aria-label="Close menu" className="absolute inset-0 bg-black/50" onClick={() => setMenu(false)} />
          <div className="absolute inset-x-0 bottom-0 max-h-[85vh] overflow-y-auto rounded-t-[14px] border-t border-line bg-surface px-4 pt-3 pb-6">
            <div className="mb-3 flex items-center justify-between">
              <Brand small />
              <button type="button" aria-label="Close menu" onClick={() => setMenu(false)}><X className="size-5 text-fg-2" /></button>
            </div>
            {nav}
            <div className="mt-4 border-t border-line pt-3">{footer}</div>
          </div>
        </div>
      )}
      <main className="flex min-w-0 flex-1 flex-col gap-4 px-3 py-4 sm:px-6 sm:py-5">{body}</main>
    </div>
  )
}
