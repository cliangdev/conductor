'use client'

// COND-177: the Markdown editor for a Work Item document. DocEditor (the Project Docs editor) does the
// editing; this supplies the Work Item calls: a save is a PUT naming the hash the editor opened, and
// "latest" is a read of the same document by id.

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { DocEditor, type DocVersion } from '@/components/docs/DocEditor'
import { ResizableSplit } from '@/components/ui/ResizableSplit'
import { HtmlPreview } from './HtmlPreview'
import { HtmlSourceEditor } from '@/components/workitems/HtmlSourceEditor'
import { useEditorChrome } from '@/contexts/EditorChromeContext'
import { apiGet, apiPut, type ApiError } from '@/lib/api'
import { isHtmlDocument } from '@/lib/documentKind'
import { toastSuccess } from '@/components/ui/toast'
import { currentFilenameOf } from './documentRename'
import { DraftOffer } from './DraftOffer'
import { removeSavedDraft, useDocumentDraft } from './useDocumentDraft'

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
  /** The document an overwrite means; the server refuses a filename that now belongs to another one. Never sent when creating. */
  documentId?: string
}

/** The content type a save of the document sends: HTML documents are `text/html`, the rest Markdown. */
export function editContentType({ filename, contentType }: Pick<Target, 'filename' | 'contentType'>): 'text/html' | 'text/markdown' {
  return isHtmlDocument({ filename, contentType }) ? 'text/html' : 'text/markdown'
}

function withCurrentHash(err: unknown): unknown {
  const current = (err as Partial<ApiError>).extensions?.currentContentHash
  if (typeof current === 'string' && current) (err as SaveError).currentContentHash = current
  return err
}

/**
 * A save is a PUT naming the hash the editor opened. When the document was renamed meanwhile, the server refuses the
 * old name with a 409 that names the current one and writes nothing; the save is then sent once more to that name with
 * the same base hash, so it lands on the renamed document (and an ordinary conflict still applies if the text changed).
 * A second rename in between is not followed again: the error names the current filename and nothing is lost, as the
 * editor keeps the text. `onRenamed` is told the name the save landed on, and later saves go there.
 */
export function makeWorkItemSave(
  { projectId, workItemId, filename, contentType, token, documentId }: Target,
  onRenamed?: (filename: string, landed: boolean) => void,
) {
  const put = (name: string, value: string, baseHash: string) =>
    apiPut<{ contentHash?: string | null }>(
      `/api/v2/projects/${projectId}/work-items/${workItemId}/documents/${encodeURIComponent(name)}`,
      // Always named, even when empty: the server holds a web save to the base hash and refuses one without it.
      { content: value, contentType: editContentType({ filename: name, contentType }), baseContentHash: baseHash, ...(documentId ? { documentId } : {}) },
      token,
      { 'X-Conductor-Client': 'web' }
    )
  return async function save(value: string, baseHash: string): Promise<DocVersion> {
    try {
      const saved = await put(filename, value, baseHash)
      return { content: value, hash: saved?.contentHash ?? '' }
    } catch (err) {
      const renamed = currentFilenameOf(err)
      if (!renamed) throw withCurrentHash(err)
      // From here on the editor's writes go to the new name, even if this retry meets an ordinary conflict.
      onRenamed?.(renamed, false)
      try {
        const saved = await put(renamed, value, baseHash)
        onRenamed?.(renamed, true)
        return { content: value, hash: saved?.contentHash ?? '' }
      } catch (retryErr) {
        const again = currentFilenameOf(retryErr)
        if (!again) throw withCurrentHash(retryErr)
        // No status: the editor treats it as a failed save (toast, text kept), not as a conflict or a deletion.
        const detail = `${filename} was renamed again, to ${again}. Your changes were not saved and are still here. Copy them, then open ${again}.`
        throw Object.assign(new Error(detail), { detail })
      }
    }
  }
}

/** Creates `filename` with `value` and no base hash: what "Save as a new document" does after a deletion. */
export function makeWorkItemCreate({ projectId, workItemId, filename, contentType, token }: Target) {
  return async function create(value: string): Promise<DocVersion> {
    const saved = await apiPut<{ id?: string; contentHash?: string | null }>(
      `/api/v2/projects/${projectId}/work-items/${workItemId}/documents/${encodeURIComponent(filename)}`,
      { content: value, contentType: editContentType({ filename, contentType }) },
      token,
      { 'X-Conductor-Client': 'web' }
    )
    return { content: value, hash: saved?.contentHash ?? '', documentId: saved?.id }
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
  /** Filled with a function that drops this editor's stored draft and stops a pending write, for a confirmed Discard. */
  discardDraftRef?: MutableRefObject<(() => void) | null>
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
  discardDraftRef,
}: WorkItemDocumentEditorProps) {
  // Leaving the editor must not leave the app's fullscreen on (it hides the sidebar, and the page never navigates).
  const { fullscreen, setFullscreen } = useEditorChrome()
  const fullscreenRef = useRef(fullscreen)
  useEffect(() => { fullscreenRef.current = fullscreen }, [fullscreen])
  useEffect(() => () => {
    if (fullscreenRef.current) setFullscreen(false)
  }, [setFullscreen])

  // The name a save landed on after the document was renamed; later saves (a conflict's "Replace with mine") go there.
  const renamedTo = useRef<string | null>(null)
  // Read when a save runs, not when the editor renders: the name can change between two saves with no render.
  const targetNow = (): Target => ({ projectId, workItemId, filename: renamedTo.current ?? filename, contentType, token })
  useEffect(() => { renamedTo.current = null }, [filename])
  const handleRenamed = useCallback((newName: string, landed: boolean) => {
    renamedTo.current = newName
    if (landed) toastSuccess(`${filename} was renamed to ${newName}. Your changes were saved there.`)
  }, [filename])

  const saveRunning = useRef(false)
  async function whileSaving<T>(run: () => Promise<T>): Promise<T> {
    saveRunning.current = true
    try { return await run() } finally { saveRunning.current = false }
  }
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const draft = useDocumentDraft(userId, documentId)
  const [restore, setRestore] = useState<{ content: string; baseHash: string } | null>(null)
  // Typing before choosing leaves the offered draft untouched; Restore would replace that typing, so it waits for Discard.
  const [typedOverOffer, setTypedOverOffer] = useState(false)
  const { track } = draft
  const { clear: clearDraft } = draft
  useEffect(() => {
    if (!discardDraftRef) return
    // While a save runs the draft is the only copy if the save then fails, so a Discard leaves it to be offered again.
    discardDraftRef.current = () => { if (!saveRunning.current) clearDraft() }
    return () => { discardDraftRef.current = null }
  }, [discardDraftRef, clearDraft])
  const onTextChange = useCallback((text: string, baseHash: string, dirty: boolean) => {
    setTypedOverOffer(dirty)
    track(text, baseHash, dirty)
  }, [track])
  const draftIsStale = !!draft.offer && draft.offer.baseHash !== initialHash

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
      <DraftOffer
        offer={draft.offer}
        staleText={draftIsStale ? 'The document changed since this draft; saving will ask you to choose.' : undefined}
        typedOver={typedOverOffer}
        onRestore={(offer) => {
          // Already what the document says: there is nothing to bring back, and nothing to keep offering.
          if (offer.text === initialContent) return draft.clear()
          setRestore({ content: offer.text, baseHash: offer.baseHash })
          draft.closeOffer()
        }}
        onDiscard={draft.discardOffer}
      />
      <DocEditor
        initialContent={initialContent}
        initialHash={initialHash}
        title={filename}
        canEdit
        save={(value, baseHash) => whileSaving(() => makeWorkItemSave({ ...targetNow(), documentId }, handleRenamed)(value, baseHash))}
        loadLatest={loadLatest}
        createNew={(value) => whileSaving(() => makeWorkItemCreate(targetNow())(value))}
        onDirtyChange={onDirtyChange}
        onTextChange={onTextChange}
        restore={restore}
        renderSource={isHtmlDocument({ filename, contentType })
          ? ({ value, onChange, readOnly }) => (
            <ResizableSplit
              storageKey="html_editor_pane_split"
              defaultFraction={0.5}
              min={240}
              mobile="stack"
              left={<HtmlSourceEditor value={value} onChange={onChange} label={`HTML source of ${filename}`} readOnly={readOnly} />}
              right={<HtmlPreview html={value} />}
            />
          )
          : undefined}
        // After leaving mid-save the stored draft may belong to a newer editing session: it goes only if it is this text.
        onSaved={(saved) => {
          if (mounted.current) draft.saved()
          else removeSavedDraft(userId, documentId, saved.content)
          onSaved(saved)
        }}
        // Cancelling an untouched editor must not delete a draft that was only being offered; typed text that was
        // confirmed away (or a draft the editor wrote itself) goes.
        onCancel={() => { if (!draft.offer || typedOverOffer) draft.clear(); onCancel() }}
      />
    </section>
  )
}
