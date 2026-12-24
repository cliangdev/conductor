'use client'

// COND-173: the document area's state and effects, lifted out of WorkItemDetailView. The Work Item's
// document list, the selected document and its lazily fetched content, `?doc=` / history links, full
// view, upload (and its conflict), and the comment deep link all live here. WorkItemDocumentPane renders
// from what this returns. The caller keeps the active tab: it is shared with Activity, Plan and Details.

import { isEditableTarget } from '@/lib/editableTarget'
import { useCallback, useEffect, useRef, useState } from 'react'
import { applySelection, parseSelection, type HistorySelection } from '@/components/versions/historyLink'
import { apiDelete, apiGet, apiPost, apiPut, apiErrorMessage } from '@/lib/api'
import { toastError, toastSuccess } from '@/components/ui/toast'
import { useCommentDeepLink } from '@/components/comments/useCommentDeepLink'
import { findDocByName, readTabLink, resolveLinkedDoc, writeTabLink, type TabLink } from '@/components/workitems/tabLink'
import { currentFilenameOf } from '@/components/workitems/documentRename'
import { createBlankDocument } from '@/components/workitems/createBlankDocument'
import { isFullViewShortcut } from '@/components/workitems/FullViewToggle'
import { canOpenEditor, isHtmlDocument, isMarkdownDocument, isPrdDocument, withPrdFirst } from '@/lib/documentKind'
import type { Comment } from '@/components/comments/types'
import type { DocumentContentType } from '@/components/workitems/documentUpload'
import type { DetailDocument, DetailIssue } from '@/components/workitems/detailTypes'

const isMarkdown = isMarkdownDocument
const isHtml = isHtmlDocument

/** Mirrors the history panel into the address bar; no selection (or no document) removes the history parameters. */
export function writeHistoryParams(filename: string | null, selection: HistorySelection | null) {
  const url = new URL(window.location.href)
  const before = url.search
  url.searchParams.delete('doc')
  applySelection(url.searchParams, null)
  if (filename && selection) {
    url.searchParams.set('doc', filename)
    applySelection(url.searchParams, selection)
  }
  if (url.search !== before) window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
}

export interface PendingUpload {
  /** The Work Item the upload was started for: a retry only ever goes to this one. */
  projectId: string
  workItemId: string
  filename: string
  content: string
  contentType: DocumentContentType
  /** The document this upload overwrites, when it replaces one: the server refuses a filename that now belongs to another. */
  documentId?: string
}

export interface UploadConflict {
  upload: PendingUpload
  currentHash: string | null
  /** Set when the document was renamed since the page loaded: the name it has now, where "Replace" writes. */
  renamedTo?: string
}

interface Options {
  projectId: string
  issueId: string
  accessToken: string | null | undefined
  issue: DetailIssue | null
  comments: Comment[]
  commentsLoading: boolean
  activeTab: string
  setActiveTab: (tab: string) => void
  /** Whether the editor may open from an `?edit=1` link: can edit, desktop, not a publishing Workflow. */
  editFlagAllowed?: boolean
  /**
   * The document set changed (one was added, saved, restored or deleted): what else on the page depends on it
   * (the status, the reviewers' "Changed since you reviewed" flags, the comment threads) is read again.
   */
  onDocumentsChanged?: () => void
}

export function useWorkItemDocuments({
  projectId,
  issueId,
  accessToken,
  issue,
  comments,
  commentsLoading,
  activeTab,
  setActiveTab,
  editFlagAllowed = false,
  onDocumentsChanged,
}: Options) {
  const [documents, setDocuments] = useState<DetailDocument[]>([])
  const [documentsLoading, setDocumentsLoading] = useState(true)
  const [documentsError, setDocumentsError] = useState(false)
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null)
  // An upload refused because its target changed since this page loaded; waits for the user's choice.
  const [uploadConflict, setUploadConflict] = useState<UploadConflict | null>(null)
  const [uploadConflictBusy, setUploadConflictBusy] = useState(false)
  if (
    uploadConflict &&
    (uploadConflict.upload.projectId !== projectId || uploadConflict.upload.workItemId !== issueId)
  ) {
    // Another Work Item is on screen: the pending upload was for the previous one, so drop it.
    setUploadConflict(null)
  }
  // The tab (and `?edit=1`) the address bar asked for on arrival, so a shared link opens that tab. Read in an
  // effect, not during render: after a client-side navigation (router.push) the address bar still shows the
  // previous page during the first render and only changes once the route commits. Effects run after that, and
  // this one is declared before every other that reads the refs.
  const initialLinkRef = useRef<TabLink | null>(null)
  const editFlagRef = useRef<boolean | null>(null)
  useEffect(() => {
    initialLinkRef.current = readTabLink(window.location.search)
    editFlagRef.current = new URLSearchParams(window.location.search).get('edit') === '1'
  }, [])
  // The selected document shown on its own, over the whole window.
  const [fullView, setFullView] = useState(false)
  // Set once full view has been closed, so the page's Full view button takes back the focus it had.
  const [fullViewClosed, setFullViewClosed] = useState(false)
  // The document the editor was opened on (by id, so a later rename or delete can be followed).
  const [editingDocId, setEditingDocId] = useState<string | null>(null)
  // One number per opening of the editor: a save that returns after its editor was left must not close a newer one.
  const [editSession, setEditSession] = useState(0)
  // What the page put off so the open editor would not be unmounted under the person's text; done when it closes.
  const putOff = useRef<{ docId: string; gone: boolean } | null>(null)

  // The latest list and selection, for work that finishes after the render it started in (a delete).
  const latest = useRef({ documents, selectedDocId, activeTab, editingDocId, editSession, onDocumentsChanged })
  latest.current = { documents, selectedDocId, activeTab, editingDocId, editSession, onDocumentsChanged }

  const fetchDocuments = useCallback(async (): Promise<DetailDocument[]> => {
    if (!accessToken) return []
    const docs = await apiGet<DetailDocument[]>(
      `/api/v2/projects/${projectId}/work-items/${issueId}/documents`,
      accessToken
    )
    const visible = withPrdFirst(docs.filter((d) => d.filename !== 'tasks.json'))
    // The document open in the editor stays even when someone deleted it: dropping it would close the editor on the
    // person's text. Their save then says it was deleted and offers to save a new document.
    const editedId = latest.current.editingDocId
    const editedGone = editedId !== null && !docs.some((d) => d.id === editedId)
    if (editedGone) putOff.current = { docId: editedId, gone: true }
    else if (putOff.current?.gone) putOff.current = { docId: putOff.current.docId, gone: false } // restored since
    // The list carries summaries only (no content); keep any body already fetched for a document.
    setDocuments((prev) => {
      const known = new Map(prev.map((d) => [d.id, d]))
      const kept = editedGone ? known.get(editedId) : undefined
      // The hash travels with the content it describes: a kept body keeps its own hash, so a comment
      // is stamped with the version the reader was actually looking at.
      return visible.map((d) => (known.get(d.id)?.content !== undefined && d.content === undefined
        ? { ...d, content: known.get(d.id)!.content, contentHash: known.get(d.id)!.contentHash }
        : d)).concat(kept ? [kept] : [])
    })
    setSelectedDocId((prev) => {
      if (prev) return prev
      const linked = resolveLinkedDoc(visible, initialLinkRef.current?.doc ?? null)
      if (linked) return linked.id
      const preferred = visible.find(isPrdDocument) ?? docs.find(isMarkdown)
      return preferred?.id ?? docs[0]?.id ?? null
    })
    return visible
  }, [accessToken, projectId, issueId])

  const loadDocuments = useCallback(() => {
    setDocumentsLoading(true)
    fetchDocuments()
      .then(() => setDocumentsError(false))
      .catch(() => setDocumentsError(true))
      .finally(() => setDocumentsLoading(false))
  }, [fetchDocuments])

  // Starts with the page's other sections, in parallel with the primary load.
  useEffect(() => {
    if (!accessToken) return
    loadDocuments()
  }, [accessToken, loadDocuments])

  // Default the active tab to the initially-selected document, once — doesn't fight the user's own
  // later tab clicks (activeTab is only empty before the first load). A `?tab=activity|plan` link opens
  // that tab instead; Plan only on an item that has one, so it waits for the item to know.
  useEffect(() => {
    if (activeTab) return
    const linkedTab = initialLinkRef.current?.tab
    if (linkedTab === 'activity') {
      setActiveTab('activity')
      return
    }
    if (linkedTab === 'plan') {
      if (!issue) return
      if ((issue.childCount ?? 0) > 0 || issue.type === 'PRD') {
        setActiveTab('plan')
        return
      }
    }
    if (selectedDocId) setActiveTab(selectedDocId)
  }, [activeTab, selectedDocId, issue, setActiveTab])

  // The open tab goes in the address bar (replaced, not pushed: Back still leaves the Work Item), so the
  // URL can be shared. Not while documents load, so an unresolved `?doc=` is not overwritten. The Content
  // tab has no link of its own, so it clears the parameters; the mobile Details tab names the document
  // still selected under it, which is what the page shows again on a wider screen.
  useEffect(() => {
    if (documentsLoading || !activeTab) return
    if (activeTab === 'activity' || activeTab === 'plan') {
      writeTabLink({ tab: activeTab })
      return
    }
    const docId = activeTab === 'details' ? selectedDocId : activeTab
    const doc = documents.find((d) => d.id === docId)
    writeTabLink(doc ? { doc: doc.filename } : null)
  }, [activeTab, selectedDocId, documents, documentsLoading])

  const selectedDoc = documents.find((d) => d.id === selectedDocId) ?? null
  // History is open for one document; choosing another tab closes it.
  const [historyDocId, setHistoryDocId] = useState<string | null>(null)
  const historyOpen = !!selectedDoc && historyDocId === selectedDoc.id
  const fullViewOpen = fullView && !!selectedDoc && activeTab === selectedDoc.id
  // A markdown or HTML document is on screen, so it can go full view (F, or its corner button).
  const documentReadable = !!selectedDoc && activeTab === selectedDoc.id && selectedDoc.content != null
    && (isMarkdown(selectedDoc) || isHtml(selectedDoc))
  // Full view draws the document in another place on the page, so entering or leaving it would restart an open
  // editor and drop what was typed: neither happens while the document is being edited.
  const editorOpen = !!selectedDoc && editingDocId === selectedDoc.id

  useEffect(() => {
    if (!documentReadable || fullViewOpen || editorOpen) return
    function onKeyDown(e: KeyboardEvent) {
      if (!isFullViewShortcut(e)) return
      e.preventDefault()
      setFullView(true)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [documentReadable, fullViewOpen, editorOpen])

  // Full view: Escape closes it, and the page behind does not scroll.
  useEffect(() => {
    if (!fullViewOpen) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    function onKeyDown(e: KeyboardEvent) {
      // History mode inside full view takes the first Escape (it leaves history, back to full view).
      if (e.key !== 'Escape' || e.defaultPrevented || historyOpen || editorOpen) return
      const target = e.target as HTMLElement | null
      if (isEditableTarget(target)) return
      setFullView(false)
      setFullViewClosed(true)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [fullViewOpen, historyOpen, editorOpen])

  // ── History links: `?doc=<filename>&version=7` or `?doc=<filename>&compare=3..9&view=source` ──────
  // Read once on arrival, applied when the documents have loaded (access is the page's own: a member who cannot
  // load the item or its documents never reaches this). Afterwards the panel's selection is mirrored into the
  // address with history.replaceState, as the comment deep link does, so clicking around adds no history entries.
  const [historyLink, setHistoryLink] = useState<{ doc: string; selection: HistorySelection | null } | null>(null)
  useEffect(() => {
    const p = new URLSearchParams(window.location.search)
    const doc = p.get('doc')
    const selection = parseSelection(p)
    // A notification's comment link wins: it needs the current document on screen, not an old version.
    if (doc && selection && !p.get('comment')) setHistoryLink({ doc, selection })
  }, [])
  const historyLinkApplied = useRef(false)
  const clearHistoryLink = useCallback(() => setHistoryLink(null), [])
  // History left open on a document the reader moved off: its parameters no longer describe the page.
  useEffect(() => {
    if (historyDocId !== null && !historyOpen) writeHistoryParams(null, null)
  }, [historyDocId, historyOpen])
  useEffect(() => {
    if (!historyLink || historyLinkApplied.current || documentsLoading) return
    historyLinkApplied.current = true
    // The documentId an existing link carries is accepted too; a filename is what Copy link writes.
    const doc = documents.find((d) => d.id === historyLink.doc) ?? findDocByName(documents, historyLink.doc)
    if (doc && (isMarkdown(doc) || isHtml(doc))) {
      setSelectedDocId(doc.id)
      setActiveTab(doc.id)
      setHistoryDocId(doc.id)
    } else {
      writeHistoryParams(null, null)
      setHistoryLink(null)
    }
  }, [historyLink, documents, documentsLoading, setActiveTab])

  const historyLinkFor = useCallback((filename: string) => (selection: HistorySelection) => {
    const url = new URL(window.location.href)
    url.search = ''
    url.hash = ''
    url.searchParams.set('doc', filename)
    applySelection(url.searchParams, selection)
    return url.toString()
  }, [])

  const closeHistory = useCallback(() => {
    setHistoryDocId(null)
    writeHistoryParams(null, null)
    // The button the panel was opened from is a new element once the document is back; focus it there.
    setTimeout(() => document.getElementById('wi-history-button')?.focus(), 0)
  }, [])

  // The switcher in history mode's top bar: another document, with history still open on it. (Choosing a tab
  // outside history closes it, as before.)
  const switchHistoryDoc = useCallback((id: string) => {
    setSelectedDocId(id)
    setActiveTab(id)
    setHistoryDocId(id)
    setHistoryLink(null)
  }, [setActiveTab])

  function closeFullView() {
    if (editorOpen) return
    setFullView(false)
    setFullViewClosed(true)
  }

  // Content is fetched on demand for the selected document (the list endpoint omits it).
  const requestedContentRef = useRef(new Set<string>())
  useEffect(() => {
    if (!accessToken || !selectedDoc) return
    if (!(isMarkdown(selectedDoc) || isHtml(selectedDoc))) return
    if (selectedDoc.content !== undefined && selectedDoc.content !== null) return
    if (requestedContentRef.current.has(selectedDoc.id)) return
    requestedContentRef.current.add(selectedDoc.id)
    const docId = selectedDoc.id
    apiGet<DetailDocument>(
      `/api/v2/projects/${projectId}/work-items/${issueId}/documents/${docId}`,
      accessToken
    )
      .then((full) => {
        setDocuments((prev) =>
          prev.map((d) =>
            d.id === docId ? { ...d, content: full.content ?? '', contentHash: full.contentHash ?? d.contentHash } : d
          )
        )
      })
      .catch(() => {
        requestedContentRef.current.delete(docId)
      })
  }, [accessToken, projectId, issueId, selectedDoc])

  /**
   * Saves an uploaded file as a document, then shows it. A same-named document is replaced only if it is
   * still the version this page loaded: the hash the page holds goes with the file, and a document that
   * changed (or appeared) since is left alone and the user is asked first.
   */
  async function uploadDocument(filename: string, content: string, contentType: DocumentContentType) {
    if (!accessToken) return
    const existing = documents.find((d) => d.filename === filename)
    const held = existing?.contentHash ?? undefined
    await putDocument(
      { projectId, workItemId: issueId, filename, content, contentType, ...(held && existing ? { documentId: existing.id } : {}) },
      held
    )
  }

  /**
   * Creates a blank document (a PUT with no base hash) and selects it. A name already in use comes back as 409 or
   * 428 and is rejected as `{ nameTaken: true }`. Resolves with the new document's id.
   */
  async function createDocument(filename: string, content: string, contentType: DocumentContentType): Promise<string> {
    if (!accessToken) throw new Error('Not signed in')
    try {
      await createBlankDocument(projectId, issueId, filename, accessToken, content, contentType)
    } catch (err) {
      const status = (err as { status?: number }).status
      if (status === 409 || status === 428) throw Object.assign(new Error('That name is taken'), { nameTaken: true })
      toastError(apiErrorMessage(err, `Could not create ${filename}`))
      throw err
    }
    try {
      const docs = await fetchDocuments()
      const created = docs.find((d) => d.filename === filename)
      if (!created) throw new Error('The new document is not in the list')
      // We know its text, so the editor can open without a read.
      requestedContentRef.current.add(created.id)
      setDocuments((prev) => prev.map((d) => (d.id === created.id ? { ...d, content } : d)))
      setSelectedDocId(created.id)
      setActiveTab(created.id)
      onDocumentsChanged?.()
      return created.id
    } catch (err) {
      toastError(apiErrorMessage(err, `Could not open ${filename}`))
      throw err
    }
  }

  /**
   * Renames a document by id and reads the list again; the document keeps its id, so it stays the open tab and
   * the address bar's `?doc=` follows its new name. A name in use comes back as 409 and is rejected as
   * `{ nameTaken: true }`.
   */
  async function renameDocument(docId: string, filename: string): Promise<void> {
    if (!accessToken) throw new Error('Not signed in')
    try {
      await apiPost(
        `/api/v2/projects/${projectId}/work-items/${issueId}/documents/${docId}/rename`,
        { filename },
        accessToken,
        { 'X-Conductor-Client': 'web' }
      )
    } catch (err) {
      if ((err as { status?: number }).status === 409) {
        throw Object.assign(new Error('That name is taken'), { nameTaken: true })
      }
      toastError(apiErrorMessage(err, 'Could not rename the document'))
      throw err
    }
    try {
      await fetchDocuments()
    } catch (err) {
      toastError(apiErrorMessage(err, 'Renamed, but could not reload the documents'))
    }
    // The reviewers' "Changed since you reviewed" flags name documents by filename: read them again under the new one.
    onDocumentsChanged?.()
  }

  /**
   * Deletes a document to the Workspace Trash and reads the list again. A 404 means someone else already did, so it is
   * treated as gone (and the user told) when the list agrees. When it was the open tab the neighbour in the list as it
   * is now opens (the one after it, else the one before); with none left the content tab returns the empty state and
   * the address bar is cleared. `gone` says whether the list confirms the document is no longer there.
   */
  async function deleteDocument(docId: string): Promise<{ nextId: string | null; gone: boolean }> {
    if (!accessToken) throw new Error('Not signed in')
    const before = latest.current
    const filename = before.documents.find((d) => d.id === docId)?.filename ?? 'The document'
    let alreadyGone = false
    try {
      await apiDelete(`/api/v2/projects/${projectId}/work-items/${issueId}/documents/${docId}`, accessToken)
    } catch (err) {
      if ((err as { status?: number }).status !== 404) {
        toastError(apiErrorMessage(err, 'Could not delete the document'))
        throw err
      }
      alreadyGone = true
    }
    let fresh: DetailDocument[]
    try {
      fresh = await fetchDocuments()
    } catch {
      // The delete worked; only the re-read failed. Drop the document from the list we hold rather than leave a dead tab.
      fresh = latest.current.documents.filter((d) => d.id !== docId)
      setDocuments(fresh)
    }
    const gone = !fresh.some((d) => d.id === docId)
    if (alreadyGone && !gone) {
      toastError('Could not delete the document')
      throw new Error('Not found, but still listed')
    }
    if (alreadyGone) toastSuccess(`${filename} was already deleted`)
    onDocumentsChanged?.()
    if (latest.current.selectedDocId !== docId) return { nextId: latest.current.selectedDocId, gone }
    const oldIds = before.documents.map((d) => d.id)
    const at = oldIds.indexOf(docId)
    const live = new Set(fresh.map((d) => d.id))
    const next = oldIds.slice(at + 1).find((id) => live.has(id))
      ?? oldIds.slice(0, Math.max(at, 0)).reverse().find((id) => live.has(id))
      ?? fresh[0]?.id
      ?? null
    openInstead(next, docId)
    return { nextId: next, gone }
  }

  /** The upload's target was renamed: read the list for the document's hash under its new name, then ask. */
  async function askAboutRenamed(upload: PendingUpload, renamedTo: string) {
    let currentHash: string | null = null
    try {
      const fresh = await fetchDocuments()
      currentHash = fresh.find((d) => d.filename === renamedTo)?.contentHash ?? null
    } catch {
      // The dialog still opens; "Replace" reads the list again for the hash.
    }
    setUploadConflict({ upload, currentHash, renamedTo })
  }

  async function putDocument(upload: PendingUpload, baseContentHash: string | undefined, hadHash = baseContentHash !== undefined) {
    const { filename, content, contentType } = upload
    try {
      await apiPut(
        `/api/v2/projects/${upload.projectId}/work-items/${upload.workItemId}/documents/${encodeURIComponent(filename)}`,
        {
          content,
          contentType,
          ...(baseContentHash ? { baseContentHash } : {}),
          ...(upload.documentId ? { documentId: upload.documentId } : {}),
        },
        accessToken!,
        // Tells the server this client sends the base hash on every overwrite (it is held to it).
        { 'X-Conductor-Client': 'web' }
      )
    } catch (err) {
      const status = (err as { status?: number }).status
      const renamedTo = currentFilenameOf(err)
      if (renamedTo) {
        // Never create the old name again unasked: say the document was renamed and let the user choose.
        await askAboutRenamed(upload, renamedTo)
        return
      }
      if (status === 409 || status === 428) {
        const current = (err as { extensions?: { currentContentHash?: unknown } }).extensions?.currentContentHash
        if (typeof current === 'string' && current) {
          setUploadConflict({ upload, currentHash: current })
          return
        }
        if (status === 409 && hadHash) {
          // The document was deleted since the page loaded: there is nothing left to overwrite, so
          // the upload simply creates it, which is what the user asked for.
          // Creating is not overwriting: no document id, or the server would refuse the name for a document that is gone.
          await putDocument({ ...upload, documentId: undefined }, undefined, false)
          return
        }
        // Created by someone else since the page loaded: a 428 carries no hash, so ask for it fresh.
        setUploadConflict({ upload, currentHash: null })
        return
      }
      toastError(apiErrorMessage(err, `Could not upload ${filename}`))
      throw err
    }
    try {
      const docs = await fetchDocuments()
      const saved = docs.find((d) => d.filename === filename)
      if (saved) {
        // A replaced document's body is stale; drop it so the selected-document effect reads the new one.
        dropBody(saved.id, saved.contentHash)
        // Someone who started editing while the upload ran stays in their editor.
        if (latest.current.editingDocId === null) {
          setSelectedDocId(saved.id)
          setActiveTab(saved.id)
        }
      }
      // onDocumentsChanged reads the comments again: they report `outdated` against the document as it now is.
      onDocumentsChanged?.()
      toastSuccess(`Uploaded ${filename}`)
    } catch (err) {
      toastError(apiErrorMessage(err, `Could not upload ${filename}`))
      throw err
    }
  }

  /** The body held for a document is out of date: read it again, or once the editor closes if it is open there. */
  function dropBody(docId: string, contentHash: string | null | undefined) {
    if (latest.current.editingDocId === docId) {
      putOff.current = { docId, gone: false }
      return
    }
    requestedContentRef.current.delete(docId)
    setDocuments((prev) => prev.map((d) => (d.id === docId ? { ...d, content: undefined, contentHash: contentHash ?? d.contentHash } : d)))
  }

  /** The editor closed without a save: do what was put off while it was open. */
  function settlePutOff() {
    const waiting = putOff.current
    putOff.current = null
    latest.current = { ...latest.current, editingDocId: null }
    if (!waiting) return
    if (!waiting.gone) {
      dropBody(waiting.docId, undefined)
      return
    }
    const left = latest.current.documents.filter((d) => d.id !== waiting.docId)
    setDocuments((prev) => prev.filter((d) => d.id !== waiting.docId))
    if (latest.current.selectedDocId === waiting.docId) openInstead(left[0]?.id ?? null, waiting.docId)
  }

  /** Selects `nextId` in place of a document that is no longer there; its tab moves too when it was the open one. */
  function openInstead(nextId: string | null, goneId: string) {
    setSelectedDocId(nextId)
    if (latest.current.activeTab === goneId) setActiveTab(nextId ?? '')
    if (nextId) return
    writeTabLink(null)
    // Not the tab the page was opened on: with no document left the content tab shows, with New document and Upload.
    initialLinkRef.current = null
  }

  /** A restore changed the document (or a conflict showed it had changed): read it and its comments again. */
  async function refreshAfterRestore(docId: string) {
    try {
      const docs = await fetchDocuments()
      const saved = docs.find((d) => d.id === docId)
      if (saved) dropBody(saved.id, saved.contentHash)
      onDocumentsChanged?.()
    } catch (err) {
      toastError(apiErrorMessage(err, 'Could not reload the document'))
    }
  }

  // Focus goes back to Edit once the document is on screen again: the button is a new element after the
  // editor closes, and may not exist until the saved text has rendered, so an effect waits for it.
  const focusEditPending = useRef(false)
  const focusEditButton = () => { focusEditPending.current = true }
  useEffect(() => {
    if (!focusEditPending.current || editingDocId !== null) return
    const button = document.getElementById('wi-edit-button')
    if (!button) return
    button.focus()
    focusEditPending.current = false
  })

  function startEdit(docId: string) {
    putOff.current = null
    setEditSession((n) => n + 1)
    setEditingDocId(docId)
  }

  function closeEditor() {
    abandonEditor()
    focusEditButton()
  }

  function abandonEditor() {
    setEditingDocId(null)
    settlePutOff()
  }

  /** The editor saved: show the saved text and hash, then refresh the list and the comments' `outdated` marks. */
  async function finishEdit(docId: string, saved: { content: string; hash: string; documentId?: string }, session: number) {
    // The person left this editor while it was saving. The save is in; whatever they are editing now stays open.
    const left = latest.current.editingDocId !== docId || latest.current.editSession !== session
    if (left) {
      dropBody(docId, saved.hash || undefined)
      try {
        await fetchDocuments()
        onDocumentsChanged?.()
      } catch { /* the save itself worked; the next load shows it */ }
      return
    }
    putOff.current = null
    latest.current = { ...latest.current, editingDocId: null }
    setEditingDocId(null)
    // A response without the new hash would leave the old one for the next edit's base: read it back by id.
    if (saved.hash) requestedContentRef.current.add(docId)
    else requestedContentRef.current.delete(docId)
    setDocuments((prev) =>
      prev.map((d) => (d.id === docId
        ? (saved.hash ? { ...d, content: saved.content, contentHash: saved.hash } : { ...d, content: undefined, contentHash: undefined })
        : d))
    )
    focusEditButton()
    try {
      const fresh = await fetchDocuments()
      if (!fresh.some((d) => d.id === docId)) {
        // "Save as a new document" gave the text a new id: show that one, not the deleted document's.
        const created = fresh.find((d) => d.id === saved.documentId) ?? null
        if (created) {
          requestedContentRef.current.add(created.id)
          setDocuments((prev) => prev.map((d) => (d.id === created.id ? { ...d, content: saved.content } : d)))
        }
        if (latest.current.selectedDocId === docId) openInstead(created?.id ?? fresh[0]?.id ?? null, docId)
      }
      onDocumentsChanged?.()
    } catch (err) {
      toastError(apiErrorMessage(err, 'Could not reload the documents'))
    }
  }

  async function replaceCurrentVersion() {
    const conflict = uploadConflict
    if (!conflict) return
    setUploadConflict(null)
    if (conflict.upload.projectId !== projectId || conflict.upload.workItemId !== issueId) return
    setUploadConflictBusy(true)
    try {
      // A renamed document is replaced under the name it has now; the old name is never written.
      const upload = conflict.renamedTo ? { ...conflict.upload, filename: conflict.renamedTo } : conflict.upload
      let hash = conflict.currentHash
      let target = upload
      if (!hash) {
        const fresh = await fetchDocuments()
        const found = fresh.find((d) => d.filename === upload.filename)
        hash = found?.contentHash ?? null
        if (hash && found && !upload.documentId) target = { ...upload, documentId: found.id }
      }
      await putDocument(target, hash ?? undefined, hash !== null)
    } catch {
      // putDocument has already told the user why.
    } finally {
      setUploadConflictBusy(false)
    }
  }

  function selectDocument(doc: DetailDocument) {
    if (isMarkdown(doc) || isHtml(doc)) {
      setSelectedDocId(doc.id)
      setActiveTab(doc.id)
    } else if (doc.storageUrl) {
      window.open(doc.storageUrl, '_blank', 'noopener,noreferrer')
    }
  }

  // ── Tabs: Arrow keys are handled on each tablist (handleTabListKeyDown), which activates by id ─────
  function activateTab(tabId: string) {
    const doc = documents.find((d) => d.id === tabId)
    if (doc) selectDocument(doc)
    else setActiveTab(tabId)
  }

  // ── Deep link: `?comment=<id>` (and `?doc=<documentId>`) from a notification ───────────────────
  const { focusCommentId, clear: clearDeepLink } = useCommentDeepLink({
    docs: documents,
    docsLoading: documentsLoading,
    comments,
    commentsLoading,
    selectedDocId,
    activeTab,
    selectDocument,
  })

  // The selected document changed under the reader (an `@agent` finished, a suggestion was accepted):
  // fetch its text and hash again.
  const reloadSelectedDocument = useCallback(async () => {
    if (!accessToken || !selectedDocId) return
    const docId = selectedDocId
    try {
      const full = await apiGet<DetailDocument>(
        `/api/v2/projects/${projectId}/work-items/${issueId}/documents/${docId}`,
        accessToken
      )
      setDocuments((prev) =>
        prev.map((d) =>
          d.id === docId ? { ...d, content: full.content ?? '', contentHash: full.contentHash ?? d.contentHash } : d
        )
      )
      latest.current.onDocumentsChanged?.()
    } catch {
      // Non-fatal: the next visit loads it afresh.
    }
  }, [accessToken, projectId, issueId, selectedDocId])

  // `?edit=1` (set by the New Work Item dialog) opens the editor on the document `?doc=` names, once, and only
  // where the Edit control would show. The flag is then dropped so a reload does not reopen the editor.
  useEffect(() => {
    if (!editFlagRef.current || documentsLoading) return
    const linked = resolveLinkedDoc(documents, initialLinkRef.current?.doc ?? null)
    const done = () => {
      editFlagRef.current = false
      const url = new URL(window.location.href)
      url.searchParams.delete('edit')
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
    }
    if (!linked || !(isMarkdown(linked) || isHtml(linked))) return done()
    if (!editFlagAllowed || selectedDocId !== linked.id || !canOpenEditor(linked)) return
    setEditSession((n) => n + 1)
    setEditingDocId(linked.id)
    done()
  }, [documents, documentsLoading, selectedDocId, editFlagAllowed])

  return {
    documents,
    documentsLoading,
    documentsError,
    loadDocuments,
    selectedDocId,
    selectedDoc,
    activateTab,
    selectDocument,
    uploadDocument,
    createDocument,
    renameDocument,
    deleteDocument,
    uploadConflict,
    uploadConflictBusy,
    dismissUploadConflict: () => setUploadConflict(null),
    replaceCurrentVersion,
    historyOpen,
    openHistory: () => setHistoryDocId(selectedDoc?.id ?? null),
    closeHistory,
    switchHistoryDoc,
    historyLink,
    clearHistoryLink,
    historyLinkFor,
    refreshAfterRestore,
    fullViewOpen,
    fullViewClosed,
    openFullView: () => setFullView(true),
    closeFullView,
    focusCommentId,
    clearDeepLink,
    reloadSelectedDocument,
    editingDocId,
    editSession,
    startEdit,
    closeEditor,
    abandonEditor,
    finishEdit,
  }
}

export type WorkItemDocuments = ReturnType<typeof useWorkItemDocuments>
