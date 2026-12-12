/** What the history panel shows besides the list: one version, or a compare of two. Round-trips through a URL. */
export type HistorySelection =
  | { kind: 'version'; number: number }
  | { kind: 'compare'; from: number; to: number; view: 'source' | 'rendered' }

const POSITIVE_INTEGER = /^[1-9]\d{0,8}$/

/** Version numbers are plain positive integers; anything else in a link is ignored, never sent to the server. */
function toNumber(raw: string | null | undefined): number | null {
  return raw != null && POSITIVE_INTEGER.test(raw) ? Number(raw) : null
}

/** Reads `version=7` or `compare=3..9` (with `view=source|rendered`) from a query string; null when absent or malformed. */
export function parseSelection(params: URLSearchParams): HistorySelection | null {
  const compare = params.get('compare')
  if (compare) {
    const [rawFrom, rawTo, ...rest] = compare.split('..')
    const from = toNumber(rawFrom)
    const to = toNumber(rawTo)
    if (from === null || to === null || rest.length > 0) return null
    return { kind: 'compare', from, to, view: params.get('view') === 'rendered' ? 'rendered' : 'source' }
  }
  const number = toNumber(params.get('version'))
  return number === null ? null : { kind: 'version', number }
}

/** The history-related query parameters; the document parameter is the owner's. */
export function applySelection(params: URLSearchParams, selection: HistorySelection | null): void {
  params.delete('version')
  params.delete('compare')
  params.delete('view')
  if (!selection) return
  if (selection.kind === 'version') {
    params.set('version', String(selection.number))
  } else {
    params.set('compare', `${selection.from}..${selection.to}`)
    params.set('view', selection.view)
  }
}
