'use client'

import { useCallback } from 'react'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import { prepareHtmlDocument } from '@/components/markdown/htmlDocument'
import {
  listWorkItemDocumentVersions, readWorkItemDocumentVersion, restoreWorkItemDocumentVersion, type VersionContent,
} from '@/lib/document-versions-api'
import { contentTypeFromFilename } from './compareGuard'
import { VersionHistoryPanel } from './VersionHistoryPanel'

interface Props {
  projectId: string
  workItemId: string
  filename: string
  isHtml: boolean
  token: string
  onClose: () => void
  /** Present only for someone who may edit: the hash of the document as the page holds it, and a reload. */
  restore?: { currentHash: string | null | undefined; onDone: () => void }
  /** The current document, shown until a version is chosen. */
  children: React.ReactNode
}

/** The shared history panel wired to a Work Item document: its version calls and its two viewers. */
export function WorkItemDocumentHistory({
  projectId, workItemId, filename, isHtml, token, onClose, restore, children,
}: Props) {
  const list = useCallback((cursor: string | null) =>
    listWorkItemDocumentVersions(projectId, workItemId, filename, token, cursor),
  [projectId, workItemId, filename, token])
  const read = useCallback((n: number) =>
    readWorkItemDocumentVersion(projectId, workItemId, filename, n, token),
  [projectId, workItemId, filename, token])

  const restoreProps = restore && {
    currentHash: restore.currentHash,
    onDone: restore.onDone,
    run: (n: number, base: string) =>
      restoreWorkItemDocumentVersion(projectId, workItemId, filename, n, base, token),
  }

  const render = (v: VersionContent) => isHtml ? (
    <iframe
      // No bridge: an old version has no comments or selection to talk to.
      srcDoc={prepareHtmlDocument(v.content, { bridge: '' })}
      sandbox="allow-scripts"
      className="h-[70vh] w-full rounded-lg border border-border"
      title={`HTML document, version ${v.version.number}`}
    />
  ) : (
    <MarkdownRenderer content={v.content} />
  )

  return (
    <VersionHistoryPanel listVersions={list} readVersion={read} renderVersion={render} onClose={onClose}
      contentType={contentTypeFromFilename(filename)}
      restore={restoreProps}>
      {children}
    </VersionHistoryPanel>
  )
}
