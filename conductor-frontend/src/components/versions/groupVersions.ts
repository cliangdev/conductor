import type { VersionSummary } from '@/lib/document-versions-api'

/** Saves by one author this close together (each to the next) read as one sitting. */
export const GROUP_GAP_MS = 10 * 60 * 1000

export type VersionEntry =
  | { kind: 'single'; version: VersionSummary }
  | { kind: 'group'; versions: VersionSummary[] }

const authorKey = (v: VersionSummary) => v.author.userId ?? `label:${v.author.label}`

/**
 * Folds a newest-first list into display entries: consecutive saves by the same author with no more than ten
 * minutes between one and the next are one group. A named version always stands alone (it is a landmark), and
 * ends the run on either side. Display only; every version stays reachable on its own.
 */
export function groupVersions(versions: VersionSummary[]): VersionEntry[] {
  const entries: VersionEntry[] = []
  let run: VersionSummary[] = []
  const flush = () => {
    if (run.length === 1) entries.push({ kind: 'single', version: run[0]! })
    else if (run.length > 1) entries.push({ kind: 'group', versions: run })
    run = []
  }
  for (const v of versions) {
    if (v.name) {
      flush()
      entries.push({ kind: 'single', version: v })
      continue
    }
    const last = run[run.length - 1]
    const joins = last
      && authorKey(last) === authorKey(v)
      && new Date(last.createdAt).getTime() - new Date(v.createdAt).getTime() <= GROUP_GAP_MS
    if (!joins) flush()
    run.push(v)
  }
  flush()
  return entries
}
