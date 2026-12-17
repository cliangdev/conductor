'use client'

// COND-177: the Markdown editor for a Work Item document. DocEditor (the Project Docs editor) does the
// editing; this supplies the Work Item calls: a save is a PUT naming the hash the editor opened, and
// "latest" is a read of the same document by id.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DocEditor, type DocVersion } from '@/components/docs/DocEditor'
import { Button } from '@/components/ui/button'
import { ResizableSplit } from '@/components/ui/ResizableSplit'
import { HtmlPreview } from './HtmlPreview'
import { HtmlSourceEditor } from '@/components/workitems/HtmlSourceEditor'
import { useEditorChrome } from '@/contexts/EditorChromeContext'
import { apiGet, apiPut, type ApiError } from '@/lib/api'
import { isHtmlDocument } from '@/lib/documentKind'
import { useDocumentDraft } from './useDocumentDraft'

/** Largest document the web editor opens, in UTF-8 bytes. */
export const MAX_EDITABLE_BYTES = 5_242_880

export const TOO_LARGE_TO_EDIT = 'Too large to edit here; upload a new file instead.'

/** Whether `content` is too large to edit here (by its size as stored: UTF-8 bytes). */
export function tooLargeToEdit(content: string | undefined | null): boolean {
  if (!content) return false
  // Every UTF-8 byte count is at least the character count, so a short string needs no encoding.
  if (content.length > MAX_EDITABLE_BYTES) return true
  return new TextEncoder().encode(content).length > MAX_EDITABLE_BYTES
}

/** A refused save, keeping the status and the server's `currentContentHash` (absent when the document is gone). */
export type SaveError = ApiError & { currentContentHash?: string }

interface Target {
  projectId: string
  workItemId: string
  filename: string
  token: string
  /** The document's stored content type: HTML is decided by it as well as by the filename. */
  contentType?: string | null
}

/** The content type a save of the document sends: HTML documents are `text/html`, the rest Markdown. */
export function editContentType({ filename, contentType }: Pick<Target, 'filename' | 'contentType'>): 'text/html' | 'text/markdown' {
  return isHtmlDocument({ filename, contentType }) ? 'text/html' : 'text/markdown'
}

export function makeWorkItemSave({ projectId, workItemId, filename, contentType, token }: Target) {
  return async function save(value: string, baseHash: string): Promise<DocVersion> {
    try {
      const saved = await apiPut<{ contentHash?: string | null }>(
        `/api/v2/projects/${projectId}/work-items/${workItemId}/documents/${encodeURIComponent(filename)}`,
        // Always named, even when empty: the server holds a web save to the base hash and refuses one without it.
        { content: value, contentType: editContentType({ filename, contentType }), baseContentHash: baseHash },
        token,
        { 'X-Conductor-Client': 'web' }
      )
      return { content: value, hash: saved?.contentHash ?? '' }
    } catch (err) {
      const current = (err as Partial<ApiError>).extensions?.currentContentHash
      if (typeof current === 'string' && current) (err as SaveError).currentContentHash = current
      throw err
    }
  }
}

/** Creates `filename` with `value` and no base hash: what "Save as a new document" does after a deletion. */
export function makeWorkItemCreate({ projectId, workItemId, filename, contentType, token }: Target) {
  return async function create(value: string): Promise<DocVersion> {
    const saved = await apiPut<{ contentHash?: string | null }>(
      `/api/v2/projects/${projectId}/work-items/${workItemId}/documents/${encodeURIComponent(filename)}`,
      { content: value, contentType: editContentType({ filename, contentType }) },
      token,
      { 'X-Conductor-Client': 'web' }
    )
    return { content: value, hash: saved?.contentHash ?? '' }
  }
}

export interface WorkItemDocumentEditorProps extends Target {
  /** The document being edited: the id is what later tasks follow through renames and deletions. */
  documentId: string
  /** Whose browser draft this is; with no user, no draft is kept or offered. */
  userId?: string | null
  initialContent: string
  initialHash: string
  onSaved: (saved: DocVersion) => void
  onCancel: () => void
  onDirtyChange?: (dirty: boolean) => void
}

export function WorkItemDocumentEditor({
  projectId,
  workItemId,
  documentId,
  userId,
  filename,
  contentType,
  token,
  initialContent,
  initialHash,
  onSaved,
  onCancel,
  onDirtyChange,
}: WorkItemDocumentEditorProps) {
  // Leaving the editor must not leave the app's fullscreen on (it hides the sidebar, and the page never navigates).
  const { fullscreen, setFullscreen } = useEditorChrome()
  const fullscreenRef = useRef(fullscreen)
  useEffect(() => { fullscreenRef.current = fullscreen }, [fullscreen])
  useEffect(() => () => {
    if (fullscreenRef.current) setFullscreen(false)
  }, [setFullscreen])

  const draft = useDocumentDraft(userId, documentId)
  const [restore, setRestore] = useState<{ content: string; baseHash: string } | null>(null)
  // Typing before choosing leaves the offered draft untouched; Restore would replace that typing, so it waits for Discard.
  const [typedOverOffer, setTypedOverOffer] = useState(false)
  const { track } = draft
  const onTextChange = useCallback((text: string, baseHash: string, dirty: boolean) => {
    setTypedOverOffer(dirty)
    track(text, baseHash, dirty)
  }, [track])
  const draftIsStale = !!draft.offer && draft.offer.baseHash !== initialHash
  const offerTime = useMemo(
    () => (draft.offer ? new Date(draft.offer.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : ''),
    [draft.offer]
  )

  async function loadLatest(): Promise<DocVersion> {
    const d = await apiGet<{ content?: string; contentHash?: string | null }>(
      `/api/v2/projects/${projectId}/work-items/${workItemId}/documents/${documentId}`,
      token
    )
    return { content: d.content ?? '', hash: d.contentHash ?? '' }
  }

  return (
    <section
      aria-label={`Editing ${filename}`}
      className="flex h-[75dvh] min-h-[30rem] flex-col overflow-hidden rounded-md border border-border"
    >
      {draft.offer && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-3 py-2 text-sm">
          <span className="min-w-0 flex-1">
            <span className="font-medium text-foreground">Restore unsaved changes from {offerTime}?</span>
            {draftIsStale && (
              <span className="block text-muted-foreground">The document changed since this draft; saving will ask you to choose.</span>
            )}
            {typedOverOffer && (
              <span className="block text-muted-foreground">You have typed since opening. Discard the draft to keep your text.</span>
            )}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={typedOverOffer}
            onClick={() => {
              if (!draft.offer) return
              setRestore({ content: draft.offer.text, baseHash: draft.offer.baseHash })
              draft.closeOffer()
            }}
          >
            Restore
          </Button>
          <Button size="sm" variant="outline" onClick={draft.clear}>Discard</Button>
        </div>
      )}
      <DocEditor
        initialContent={initialContent}
        initialHash={initialHash}
        title={filename}
        canEdit
        save={makeWorkItemSave({ projectId, workItemId, filename, contentType, token })}
        loadLatest={loadLatest}
        createNew={makeWorkItemCreate({ projectId, workItemId, filename, contentType, token })}
        onDirtyChange={onDirtyChange}
        onTextChange={onTextChange}
        restore={restore}
        renderSource={isHtmlDocument({ filename, contentType })
          ? ({ value, onChange }) => (
            <ResizableSplit
              storageKey="html_editor_pane_split"
              defaultFraction={0.5}
              min={240}
              mobile="stack"
              left={<HtmlSourceEditor value={value} onChange={onChange} label={`HTML source of ${filename}`} />}
              right={<HtmlPreview html={value} />}
            />
          )
          : undefined}
        onSaved={(saved) => { draft.clear(); onSaved(saved) }}
        onCancel={() => { draft.clear(); onCancel() }}
      />
    </section>
  )
}
