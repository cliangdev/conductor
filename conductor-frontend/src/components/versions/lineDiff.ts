export interface LineDiffCount {
  added: number
  removed: number
}

/** The part of Monaco's `ILineChange` the header needs; an end line of 0 means that side has no lines in the change. */
export interface LineChange {
  originalStartLineNumber: number
  originalEndLineNumber: number
  modifiedStartLineNumber: number
  modifiedEndLineNumber: number
}

const span = (start: number, end: number) => (end > 0 ? end - start + 1 : 0)

/** Totals the lines added and removed from Monaco's own diff, so the header matches what the editor draws. */
export function countLineChanges(changes: readonly LineChange[] | null | undefined): LineDiffCount {
  let added = 0
  let removed = 0
  for (const c of changes ?? []) {
    added += span(c.modifiedStartLineNumber, c.modifiedEndLineNumber)
    removed += span(c.originalStartLineNumber, c.originalEndLineNumber)
  }
  return { added, removed }
}
