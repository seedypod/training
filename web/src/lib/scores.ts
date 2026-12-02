import { CLASSES, type Scores } from '../api'

// The same arithmetic as seedypod_training/evaluate.py `scores`, so Research's numbers match report.json.
export function scores(truth: string[], predicted: (string | null)[]): Scores {
  const pairs = truth.map((t, i) => [t, predicted[i]] as const).filter((p): p is readonly [string, string] => p[1] !== null)
  const confusion: Record<string, Record<string, number>> = {}
  for (const [t, p] of pairs) {
    confusion[t] ??= {}
    confusion[t][p] = (confusion[t][p] ?? 0) + 1
  }
  const present = CLASSES.filter(c => truth.includes(c))
  const recall: Record<string, number> = {}
  const f1: number[] = []
  for (const c of present) {
    const tp = confusion[c]?.[c] ?? 0
    const actual = Object.values(confusion[c] ?? {}).reduce((a, b) => a + b, 0)
    const said = Object.values(confusion).reduce((a, row) => a + (row[c] ?? 0), 0)
    const r = actual ? tp / actual : 0
    const p = said ? tp / said : 0
    recall[c] = r
    f1.push(p + r ? (2 * p * r) / (p + r) : 0)
  }
  const n = pairs.length
  return {
    n,
    abstained: truth.length - n,
    accuracy: n ? pairs.filter(([t, p]) => t === p).length / n : null,
    macroF1: f1.length ? f1.reduce((a, b) => a + b, 0) / f1.length : null,
    recall,
    confusion,
  }
}

export const argmax = (p: number[]) => p.reduce((best, v, i) => (v > p[best] ? i : best), 0)
