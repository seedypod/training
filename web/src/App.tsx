import { useEffect, useState, type ReactNode } from 'react'
import { cx, Select } from './components/ui'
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

const NAV: { group: string, items: { page: string, label: string }[] }[] = [
  { group: 'Data', items: [
    { page: 'overview', label: 'Overview' },
    { page: 'captures', label: 'Stills' },
    { page: 'pod', label: 'One pod' },
    { page: 'labels', label: 'Labels' },
    { page: 'telemetry', label: 'Sensors' },
  ] },
  { group: 'Models', items: [
    { page: 'timeline', label: 'Timeline' },
    { page: 'review', label: 'Review labels' },
    { page: 'train', label: 'Train' },
    { page: 'models', label: 'Models' },
    { page: 'jobs', label: 'Runs' },
  ] },
  { group: 'Unit', items: [{ page: 'sync', label: 'Sync & settings' }] },
]

type Theme = 'auto' | 'light' | 'dark'

function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return (localStorage.getItem('research.theme') as Theme) || 'auto'
    }
    catch {
      return 'auto'
    }
  })
  useEffect(() => {
    if (theme === 'auto') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('research.theme', theme)
    }
    catch { /* private window */ }
  }, [theme])
  return [theme, setTheme]
}

export function App() {
  const route = useRoute()
  const exports = useExports()
  const [theme, setTheme] = useTheme()
  const [menu, setMenu] = useState(false)
  useEffect(() => setMenu(false), [route.page])
  const page = route.page.split('/')[0]
  const exp = exports.current

  let body: ReactNode
  switch (page) {
    case 'overview': body = <OverviewPage exp={exp} />
      break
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

  return (
    <div className="flex min-h-full flex-col md:flex-row">
      <aside className={cx('border-line bg-surface md:sticky md:top-0 md:h-screen md:w-60 md:shrink-0 md:border-r', 'border-b md:border-b-0')}>
        <div className="flex items-center justify-between px-4 py-3 md:block md:py-5">
          <a href={href('overview')} className="flex items-center gap-2.5">
            <img src="/brand/icon-64.png" alt="" className="size-8" />
            <div>
              <div className="text-[15px] font-semibold tracking-tight">seedypod <span className="text-fg-2">research</span></div>
              <div className="text-xs text-fg-3">off-device data & models</div>
            </div>
          </a>
          <button type="button" className="rounded-ctl border border-line-2 px-2.5 py-1 text-sm md:hidden" onClick={() => setMenu(m => !m)} aria-expanded={menu}>Menu</button>
        </div>
        <div className={cx('px-3 pb-4 md:block', menu ? 'block' : 'hidden')}>
          <div className="mb-4 px-1">
            <div className="mb-1 text-xs text-fg-3">Dataset</div>
            {exports.list.data?.length
              ? (
                  <Select
                    value={exp ?? ''}
                    onChange={exports.choose}
                    className="w-full text-xs"
                    options={exports.list.data.map(e => ({ value: e.name, label: e.name.replace(/^seedypod-/, '') }))}
                  />
                )
              : <a href={href('sync')} className="text-sm text-link">Sync from the unit →</a>}
            {exports.summary && (
              <div className="mt-1 text-xs text-fg-3">
                {exports.summary.captures} stills · {exports.summary.photos} photos here · {mb(exports.summary.bytes)}
              </div>
            )}
          </div>
          <nav className="space-y-4">
            {NAV.map(g => (
              <div key={g.group}>
                <div className="px-2 pb-1 text-[11px] font-medium tracking-wide text-fg-3 uppercase">{g.group}</div>
                {g.items.map(i => (
                  <a
                    key={i.page}
                    href={href(i.page)}
                    aria-current={page === i.page ? 'page' : undefined}
                    className={cx('block rounded-ctl px-2 py-1.5 text-sm', page === i.page ? 'bg-active text-fg' : 'text-fg-2 hover:text-fg')}
                  >
                    {i.label}
                  </a>
                ))}
              </div>
            ))}
          </nav>
          <div className="mt-6 px-1">
            <Select
              value={theme}
              onChange={v => setTheme(v as Theme)}
              className="text-xs"
              options={[{ value: 'auto', label: 'Theme: system' }, { value: 'dark', label: 'Theme: dark' }, { value: 'light', label: 'Theme: light' }]}
            />
          </div>
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-4 py-6 md:px-8">{body}</main>
    </div>
  )
}
