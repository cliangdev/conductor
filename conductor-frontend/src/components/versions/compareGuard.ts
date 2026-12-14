export const MAX_COMPARE_BYTES = 2 * 1024 * 1024

const TEXT_TYPES = new Set(['application/json', 'text/markdown', 'text/html'])

/** Whether a document's content type is one a source diff makes sense for: text/*, JSON, markdown, HTML. */
export function isDiffableType(contentType: string | null | undefined): boolean {
  if (!contentType) return true // shortcut: an unknown type is treated as text, upgrade when every kind reports its content type
  const type = contentType.split(';')[0]!.trim().toLowerCase()
  return type.startsWith('text/') || TEXT_TYPES.has(type) || type.endsWith('+json')
}

/** The content type of a Work Item document, from its filename (documents carry no type of their own here). */
export function contentTypeFromFilename(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase()
  switch (ext) {
    case 'md': case 'markdown': return 'text/markdown'
    case 'html': case 'htm': return 'text/html'
    case 'json': return 'application/json'
    case 'txt': case 'yaml': case 'yml': case 'csv': case 'xml': case 'svg': return 'text/plain'
    default: return 'application/octet-stream'
  }
}

export function utf8Size(text: string): number {
  return new TextEncoder().encode(text).length
}

const LAYOUT_KEY = 'conductor.versions.diffLayout'
export type DiffLayout = 'side-by-side' | 'inline'

/** The layout kept in this browser; phones default to inline. Storage errors fall back to the default. */
export function readDiffLayout(): DiffLayout {
  try {
    const saved = window.localStorage.getItem(LAYOUT_KEY)
    if (saved === 'side-by-side' || saved === 'inline') return saved
  } catch { /* storage blocked: use the default */ }
  return typeof window !== 'undefined' && window.innerWidth < 768 ? 'inline' : 'side-by-side'
}

export function saveDiffLayout(layout: DiffLayout): void {
  try { window.localStorage.setItem(LAYOUT_KEY, layout) } catch { /* not kept; the switch still works */ }
}

/** Whether a content type can be drawn rendered in compare: HTML or markdown only. */
export function isRenderableType(contentType: string | null | undefined): boolean {
  const type = contentType?.split(';')[0]!.trim().toLowerCase()
  return type === 'text/html' || type === 'text/markdown'
}

const SHOW_CHANGES_KEY = 'conductor.versions.showChanges'

/** Whether history mode draws changes inline; on unless the reader switched it off in this browser. */
export function readShowChanges(): boolean {
  try {
    return window.localStorage.getItem(SHOW_CHANGES_KEY) !== 'off'
  } catch { return true }
}

export function saveShowChanges(on: boolean): void {
  try { window.localStorage.setItem(SHOW_CHANGES_KEY, on ? 'on' : 'off') } catch { /* not kept; the switch still works */ }
}

const VIEW_MODE_KEY = 'conductor.versions.viewMode'

/** Rendered or Source for a single version, as last chosen in this browser; Rendered unless saved otherwise. */
export function readViewMode(): 'rendered' | 'source' {
  try {
    return window.localStorage.getItem(VIEW_MODE_KEY) === 'source' ? 'source' : 'rendered'
  } catch { return 'rendered' }
}

export function saveViewMode(mode: 'rendered' | 'source'): void {
  try { window.localStorage.setItem(VIEW_MODE_KEY, mode) } catch { /* not kept; the switch still works */ }
}
