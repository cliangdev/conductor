'use client'

import { useCallback, useRef } from 'react'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import {
  listDocVersionPage, nameDocVersion, readDocVersion, restoreDocVersion,
} from '@/lib/docs-api'
import type { VersionContent } from '@/lib/document-versions-api'
import type { HistorySelection } from './historyLink'
import { changedSections } from './inlineChanges/changedSections'
import { InlineChanges } from './inlineChanges/InlineChanges'
import { VersionHistoryPanel, type VersionHistoryPanelProps } from './VersionHistoryPanel'

/** Pages of 50 searched for a version outside the loaded list: 1,250 versions, above the 1,000 worst case. */
const MAX_LOOKUP_PAGES = 25

interface Props {
  projectId: string
  docId: string
  /** The doc's title as the page shows it. */
  title: string
  token: string
  onClose: () => void
  /** Present only for someone who may edit: the hash of the doc as the page holds it, and a reload. */
  restore?: { currentHash: string | null | undefined; onDone: () => void }
  initialSelection?: HistorySelection | null
  onSelectionChange?: (selection: HistorySelection | null) => void
  linkFor?: (selection: HistorySelection) => string
  onInitialApplied?: () => void
  /** Inline changes (see VersionHistoryPanel); the diff renderer is the owner's to supply. */
  renderChanges?: VersionHistoryPanelProps['renderChanges']
  /** Sizing for history mode. */
  className?: string
}

/** The shared history panel wired to a Project Doc. Its endpoints address a version by id; the panel speaks numbers. */
export function ProjectDocHistory({
  projectId, docId, title, token, onClose, restore, initialSelection, onSelectionChange, linkFor, onInitialApplied, renderChanges, className,
}: Props) {
  // Ids seen so far. Owners key this component by doc, so a different doc starts with an empty map.
  const ids = useRef(new Map<number, string>())

  const list = useCallback(async (cursor: string | null, namedOnly?: boolean) => {
    const page = await listDocVersionPage(projectId, docId, token, cursor, namedOnly)
    page.versions.forEach((v) => ids.current.set(v.number, v.id))
    return page
  }, [projectId, docId, token])

  /** The id of a version, paging the list further back when it is not among those already seen. */
  const resolveId = useCallback(async (n: number): Promise<string> => {
    const known = ids.current
    let cursor: string | null = null
    for (let pages = 0; !known.has(n) && pages < MAX_LOOKUP_PAGES; pages++) {
      const page = await listDocVersionPage(projectId, docId, token, cursor)
      page.versions.forEach((v) => known.set(v.number, v.id))
      if (!page.nextCursor) break
      cursor = page.nextCursor
    }
    const id = known.get(n)
    if (!id) throw Object.assign(new Error(`Version ${n} not found`), { status: 404 })
    return id
  }, [projectId, docId, token])

  const read = useCallback(async (n: number) => readDocVersion(projectId, docId, await resolveId(n), token),
    [projectId, docId, token, resolveId])
  const rename = useCallback(async (n: number, name: string) =>
    nameDocVersion(projectId, docId, await resolveId(n), name, token), [projectId, docId, token, resolveId])

  const restoreProps = restore && {
    currentHash: restore.currentHash,
    onDone: restore.onDone,
    run: async (n: number, base: string) => restoreDocVersion(projectId, docId, await resolveId(n), base, token),
  }

  const render = (v: VersionContent) => <MarkdownRenderer content={v.content} />

  const changes: VersionHistoryPanelProps['renderChanges'] = (previous, current, ctl) => (
    <InlineChanges previous={previous} current={current} kind="markdown" activeChange={ctl.activeChange} onCount={ctl.onCount} />
  )

  return (
    <VersionHistoryPanel listVersions={list} readVersion={read} renderVersion={render} onClose={onClose}
      documentName={title} documentKind="Doc"
      summarizeChanges={(prev, cur) => changedSections(prev, cur, 'markdown')}
      contentType="text/markdown" restore={restoreProps} namedFilter initialSelection={initialSelection}
      onSelectionChange={onSelectionChange} linkFor={linkFor} onInitialApplied={onInitialApplied}
      renameVersion={restore ? rename : undefined}
      renderChanges={renderChanges ?? changes} className={className} />
  )
}
