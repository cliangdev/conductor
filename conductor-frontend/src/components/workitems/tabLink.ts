import { isHtmlDocument, isMarkdownDocument } from '@/lib/documentKind'

/**
 * The Work Item tab a link points at, read from and written to the address bar so a tab can be shared:
 * `?doc=<filename>` for a document (filenames are unique per Work Item), `?tab=activity|plan` for those
 * tabs. `?doc=` also accepts a document id, which is what notification links carry.
 */
export type LinkedTab = 'activity' | 'plan'

export interface TabLink {
  doc: string | null
  tab: LinkedTab | null
}

const LINKED_TABS: readonly LinkedTab[] = ['activity', 'plan']

export function readTabLink(search: string): TabLink {
  const params = new URLSearchParams(search)
  const tab = params.get('tab')
  return {
    doc: params.get('doc') || null,
    tab: LINKED_TABS.includes(tab as LinkedTab) ? (tab as LinkedTab) : null,
  }
}

interface Named {
  id: string
  filename: string
  /** Names the document had before a rename, newest first; a name appears on one document only (the server's list). */
  pastFilenames?: string[]
}

/** The document with this filename now, else the one that had it before a rename (a current name always wins). */
export function findDocByName<D extends Named>(docs: D[], name: string): D | undefined {
  return docs.find((d) => d.filename === name) ?? docs.find((d) => d.pastFilenames?.includes(name))
}

/**
 * The document a `?doc=` value names: by id first, then by current filename, then by a past filename (a link made
 * before a rename). Only a markdown or HTML document counts, since those are the ones that open as a tab; anything
 * else would open a new window on load.
 */
export function resolveLinkedDoc<D extends Named & { contentType?: string | null }>(
  docs: D[],
  doc: string | null
): D | null {
  if (!doc) return null
  const found = docs.find((d) => d.id === doc) ?? findDocByName(docs, doc)
  if (!found || !(isMarkdownDocument(found) || isHtmlDocument(found))) return null
  return found
}

/** A document, a linkable tab, or `null` for a tab with no link of its own (both parameters cleared). */
export type TabLinkState = { doc: string } | { tab: LinkedTab } | null

/** `href` with `doc`/`tab` set for `state`; every other parameter and the hash are kept. */
export function tabLinkUrl(href: string, state: TabLinkState): string {
  const url = new URL(href)
  if (state === null) {
    url.searchParams.delete('doc')
    url.searchParams.delete('tab')
  } else if ('doc' in state) {
    url.searchParams.set('doc', state.doc)
    url.searchParams.delete('tab')
  } else {
    url.searchParams.set('tab', state.tab)
    url.searchParams.delete('doc')
  }
  return url.pathname + url.search + url.hash
}

/** Puts `state` in the address bar in place (no history entry), only when it changes the URL. */
export function writeTabLink(state: TabLinkState): void {
  const { pathname, search, hash } = window.location
  const next = tabLinkUrl(window.location.href, state)
  if (next === pathname + search + hash) return
  window.history.replaceState(window.history.state, '', next)
}
