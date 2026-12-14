'use client'

import { useCallback } from 'react'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import { OldHtmlFrame } from '@/components/markdown/OldHtmlFrame'
import {
  listWorkItemDocumentVersions, nameWorkItemDocumentVersion, readWorkItemDocumentVersion, restoreWorkItemDocumentVersion, type VersionContent,
} from '@/lib/document-versions-api'
import { contentTypeFromFilename, isRenderableType } from './compareGuard'
import { documentKindOf } from './documentKind'
import { changedSections } from './inlineChanges/changedSections'
import { InlineChanges } from './inlineChanges/InlineChanges'
import type { HistorySelection } from './historyLink'
import { VersionHistoryPanel, type VersionHistoryPanelProps } from './VersionHistoryPanel'

interface Props {
  projectId: string
  workItemId: string
  filename: string
  /** The Work Item's documents history can switch between, and the switch itself (the owner keeps history open on it). */
  documents?: { id: string; filename: string }[]
  onSwitchDocument?: (id: string) => void
  isHtml: boolean
  token: string
  onClose: () => void
  /** Present only for someone who may edit: the hash of the document as the page holds it, and a reload. */
  restore?: { currentHash: string | null | undefined; onDone: () => void }
  /** From a shared link: what to open, and the owner's mirror of what is open (for its URL). */
  initialSelection?: HistorySelection | null
  onSelectionChange?: (selection: HistorySelection | null) => void
  linkFor?: (selection: HistorySelection) => string
  onInitialApplied?: () => void
  /** Inline changes (see VersionHistoryPanel); the diff renderer is the owner's to supply. */
  renderChanges?: VersionHistoryPanelProps['renderChanges']
  /** Sizing for history mode. */
  className?: string
}

/** The shared history panel wired to a Work Item document: its version calls and its two viewers. */
export function WorkItemDocumentHistory({
  projectId, workItemId, filename, documents, onSwitchDocument, isHtml, token, onClose, restore, initialSelection, onSelectionChange, linkFor, onInitialApplied, renderChanges, className,
}: Props) {
  const list = useCallback((cursor: string | null, namedOnly?: boolean) =>
    listWorkItemDocumentVersions(projectId, workItemId, filename, token, cursor, namedOnly),
  [projectId, workItemId, filename, token])
  const read = useCallback((n: number) =>
    readWorkItemDocumentVersion(projectId, workItemId, filename, n, token),
  [projectId, workItemId, filename, token])

  // Naming is offered to the same people who may restore.
  const rename = useCallback((n: number, name: string) =>
    nameWorkItemDocumentVersion(projectId, workItemId, filename, n, name, token),
  [projectId, workItemId, filename, token])

  const restoreProps = restore && {
    currentHash: restore.currentHash,
    onDone: restore.onDone,
    run: (n: number, base: string) =>
      restoreWorkItemDocumentVersion(projectId, workItemId, filename, n, base, token),
  }

  const render = (v: VersionContent) => isHtml ? (
    <OldHtmlFrame content={v.content} title={`HTML document, version ${v.version.number}`} />
  ) : (
    <MarkdownRenderer content={v.content} />
  )

  const contentType = contentTypeFromFilename(filename)
  const kind = isHtml ? 'html' : 'markdown'
  const changes: VersionHistoryPanelProps['renderChanges'] = (previous, current, ctl) => (
    <InlineChanges previous={previous} current={current} kind={kind} activeChange={ctl.activeChange} onCount={ctl.onCount} />
  )
  const offerChanges = renderChanges ?? (isHtml || isRenderableType(contentType) ? changes : undefined)

  return (
    <VersionHistoryPanel listVersions={list} readVersion={read} renderVersion={render} onClose={onClose}
      documentName={filename} documentKind={documentKindOf(filename)} onSwitchDocument={onSwitchDocument}
      documents={documents?.map((d) => ({ id: d.id, name: d.filename, kind: documentKindOf(d.filename) }))}
      summarizeChanges={offerChanges ? (prev, cur) => changedSections(prev, cur, kind) : undefined}
      contentType={contentType}
      restore={restoreProps} namedFilter initialSelection={initialSelection}
      onSelectionChange={onSelectionChange} linkFor={linkFor} onInitialApplied={onInitialApplied} renameVersion={restore ? rename : undefined}
      renderChanges={offerChanges} className={className} />
  )
}
