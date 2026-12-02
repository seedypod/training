import { day } from '../lib/format'

// Readers in fixed roles (doc §1): the unit's pod-state red, the newest local model green, older local models violet,
// the rules a dashed quiet line. Never state colours: those are taken by the classes.

export type ModelMeta = { revision: string, version: number, trainedAt: string | null }
export type ReaderLook = { color: string, dashed?: boolean, name: string, sub: string, short: string }

export function newestModel(models: Record<string, ModelMeta>): string | null {
  const ids = Object.keys(models)
  if (!ids.length) return null
  return ids.reduce((a, b) => ((models[b].trainedAt ?? '') > (models[a].trainedAt ?? '') ? b : a))
}

/** `key` is a timeline/evaluate reader key: `label`, `verified`, `device:<analyzer>`, `model:<id>` or `rules`.
 *  `unit`: the model revisions the unit ran, so a local copy of its weights is drawn dashed. */
export function readerLook(key: string, models: Record<string, ModelMeta>, label?: string, unit: string[] = []): ReaderLook {
  if (key.startsWith('device:')) {
    const a = key.slice(7)
    return { color: 'var(--r-red)', name: `Unit · ${a}`, sub: 'the unit\'s own call', short: 'the unit' }
  }
  if (key.startsWith('model:')) {
    const id = key.slice(6)
    const m = models[id]
    const newest = newestModel(models) === id
    const same = !!m && unit.includes(m.revision)
    const name = m ? m.revision : label ?? id
    return {
      color: newest ? 'var(--r-green)' : 'var(--r-violet)',
      dashed: !newest && same,
      name,
      sub: m ? `local · v${m.version}${m.trainedAt ? ` · trained ${day(m.trainedAt)}` : ''}${newest ? ' · newest' : ''}${same ? ' · the unit\'s weights' : ''}` : 'local',
      short: m ? `${m.revision.replace(/-\d{4}-\d{2}(-\d{2})?$/, '')} v${m.version}` : name,
    }
  }
  if (key === 'rules') return { color: 'var(--t2)', dashed: true, name: 'Leaf cover rules', sub: 'cover thresholds, no planting age', short: 'the rules' }
  if (key === 'verified') return { color: 'var(--t1)', name: 'Verified here', sub: 'labels reviewed in Research', short: 'verified labels' }
  return { color: 'var(--t1)', name: label ?? 'Human label', sub: 'labels from the unit', short: 'the labels' }
}

export function ReaderSwatch({ look, size = 10 }: { look: Pick<ReaderLook, 'color' | 'dashed'>, size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-block shrink-0 rounded-[3px]"
      style={look.dashed
        ? { width: size, height: size, border: `1.5px dashed ${look.color}` }
        : { width: size, height: size, background: look.color }}
    />
  )
}
