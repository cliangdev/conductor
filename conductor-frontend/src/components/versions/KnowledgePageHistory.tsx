'use client'

import { useCallback, useRef } from 'react'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import {
  listKnowledgeRevisionPage, nameKnowledgeRevision, readKnowledgeRevision, restoreKnowledgeRevision,
} from '@/lib/knowledge-api'
import type { VersionContent } from '@/lib/document-versions-api'
import type { HistorySelection } from './historyLink'
import { changedSections } from './inlineChanges/changedSections'
import { InlineChanges } from './inlineChanges/InlineChanges'
import { VersionHistoryPanel, type VersionHistoryPanelProps } from './VersionHistoryPanel'

interface Props {
  projectId: string
  /** The wiki page's path; owners key this component by it. */
  path: string
  /** The page's title as the page shows it. */
  title: string
  token: string
  onClose: () => void
  /** Present only for someone who may edit: the page's current version number, and a reload. */
  restore?: { currentVersion: number; onDone: () => void }
  initialSelection?: HistorySelection | null
  onSelectionChange?: (selection: HistorySelection | null) => void
  linkFor?: (selection: HistorySelection) => string
  onInitialApplied?: () => void
  /** Inline changes (see VersionHistoryPanel); the diff renderer is the owner's to supply. */
  renderChanges?: VersionHistoryPanelProps['renderChanges']
  /** Sizing for history mode. */
  className?: string
}

/**
 * The shared history panel wired to a wiki page. Its endpoints address a revision by number, and a restore is
 * guarded by the page's version number where the panel speaks of a content hash, so the number travels as the
 * panel's "hash" and is read back here.
 */
export function KnowledgePageHistory({
  projectId, path, title, token, onClose, restore, initialSelection, onSelectionChange, linkFor, onInitialApplied, renderChanges, className,
}: Props) {
  const list = useCallback((cursor: string | null, namedOnly?: boolean) =>
    listKnowledgeRevisionPage(projectId, path, token, cursor, namedOnly), [projectId, path, token])
  const read = useCallback((n: number) => readKnowledgeRevision(projectId, path, n, token),
    [projectId, path, token])
  const rename = useCallback((n: number, name: string) => nameKnowledgeRevision(projectId, path, n, name, token),
    [projectId, path, token])

  // The version a restore wrote is the page's version at once; the page prop only follows when its refetch lands,
  // so a second restore in between must not send the old base.
  const written = useRef(0)
  const restoreProps = restore && {
    currentHash: String(restore.currentVersion),
    currentNumber: restore.currentVersion,
    onDone: restore.onDone,
    run: async (n: number, base: string) => {
      const result = await restoreKnowledgeRevision(projectId, path, n, Math.max(Number(base), written.current), token)
      if (result.version) written.current = Math.max(written.current, result.version.number)
      return result
    },
  }

  const render = (v: VersionContent) => <MarkdownRenderer content={v.content} basePath={dirOf(path)} />

  const changes: VersionHistoryPanelProps['renderChanges'] = (previous, current, ctl) => (
    <InlineChanges previous={previous} current={current} kind="markdown" basePath={dirOf(path)} activeChange={ctl.activeChange} onCount={ctl.onCount} />
  )

  return (
    <VersionHistoryPanel listVersions={list} readVersion={read} renderVersion={render} onClose={onClose}
      documentName={title} documentKind="Wiki page"
      summarizeChanges={(prev, cur) => changedSections(prev, cur, 'markdown')}
      contentType="text/markdown" restore={restoreProps} namedFilter initialSelection={initialSelection}
      onSelectionChange={onSelectionChange} linkFor={linkFor} onInitialApplied={onInitialApplied}
      renameVersion={restore ? rename : undefined}
      renderChanges={renderChanges ?? changes} className={className} />
  )
}

function dirOf(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx < 0 ? '' : path.slice(0, idx)
}
