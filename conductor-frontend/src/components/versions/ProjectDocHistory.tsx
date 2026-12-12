'use client'

import { useCallback, useRef } from 'react'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import {
  listDocVersionPage, nameDocVersion, readDocVersion, restoreDocVersion,
} from '@/lib/docs-api'
import type { VersionContent } from '@/lib/document-versions-api'
import type { HistorySelection } from './historyLink'
import { VersionHistoryPanel } from './VersionHistoryPanel'

interface Props {
  projectId: string
  docId: string
  token: string
  onClose: () => void
  /** Present only for someone who may edit: the hash of the doc as the page holds it, and a reload. */
  restore?: { currentHash: string | null | undefined; onDone: () => void }
  initialSelection?: HistorySelection | null
  onSelectionChange?: (selection: HistorySelection | null) => void
  linkFor?: (selection: HistorySelection) => string
  onInitialApplied?: () => void
  /** The current doc, shown until a version is chosen. */
  children: React.ReactNode
}

/** The shared history panel wired to a Project Doc. Its endpoints address a version by id; the panel speaks numbers. */
export function ProjectDocHistory({
  projectId, docId, token, onClose, restore, initialSelection, onSelectionChange, linkFor, onInitialApplied, children,
}: Props) {
  const idByNumber = useRef(new Map<number, string>())
  const idOf = (n: number) => {
    const id = idByNumber.current.get(n)
    if (!id) throw new Error(`Version ${n} is not in the loaded history`)
    return id
  }

  const list = useCallback(async (cursor: string | null, namedOnly?: boolean) => {
    const page = await listDocVersionPage(projectId, docId, token, cursor, namedOnly)
    page.versions.forEach((v) => idByNumber.current.set(v.number, v.id))
    return page
  }, [projectId, docId, token])
  const read = useCallback((n: number) => readDocVersion(projectId, docId, idOf(n), token), [projectId, docId, token])
  const rename = useCallback((n: number, name: string) => nameDocVersion(projectId, docId, idOf(n), name, token), [projectId, docId, token])

  const restoreProps = restore && {
    currentHash: restore.currentHash,
    onDone: restore.onDone,
    run: (n: number, base: string) => restoreDocVersion(projectId, docId, idOf(n), base, token),
  }

  const render = (v: VersionContent) => <MarkdownRenderer content={v.content} />

  return (
    <VersionHistoryPanel listVersions={list} readVersion={read} renderVersion={render} onClose={onClose}
      contentType="text/markdown" restore={restoreProps} namedFilter initialSelection={initialSelection}
      onSelectionChange={onSelectionChange} linkFor={linkFor} onInitialApplied={onInitialApplied}
      renameVersion={restore ? rename : undefined}>
      {children}
    </VersionHistoryPanel>
  )
}
