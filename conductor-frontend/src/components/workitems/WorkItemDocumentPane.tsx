'use client'

// COND-173: the Work Item's document area — the tab strip (documents, Plan, Activity, Details), the main
// tab panel with the selected document, the full-view overlay, History mode and the upload conflict
// dialog. State and effects come from useWorkItemDocuments; the page around it hands in the parts that
// are not documents (Activity/Plan content, the notices above the panel, the Post/description cards
// below it, the properties aside) as slots, so the DOM and the layout are exactly what they were.

import { useRef, useState } from 'react'
import { useIsDesktop } from '@/lib/useBreakpoint'
import { SCROLL_FADE_CLASS, useScrollFade } from '@/lib/useScrollFade'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmModal } from '@/components/ui/confirm-modal'
import { Clock, FilePlus, Minimize2, Pencil } from 'lucide-react'
import { WorkItemDocumentHistory } from '@/components/versions/WorkItemDocumentHistory'
import { CommentableDocument } from '@/components/comments/CommentableDocument'
import { CommentableHtmlDocument } from '@/components/markdown/CommentableHtmlDocument'
import {
  TOO_LARGE_TO_EDIT,
  WorkItemDocumentEditor,
  tooLargeToEdit,
} from '@/components/workitems/WorkItemDocumentEditor'
import { useUnsavedGuard } from '@/components/workitems/useUnsavedGuard'
import { NewDocumentDialog } from '@/components/workitems/NewDocumentDialog'
import { initialDocumentContent } from '@/components/workitems/documentNames'
import { contentTypeForFilename } from '@/components/workitems/documentUpload'
import { removeDocumentDraft } from '@/components/workitems/useDocumentDraft'
import { DocumentEmptyState } from '@/components/workitems/DocumentEmptyState'
import { DocumentUploadButton } from '@/components/workitems/DocumentUploadButton'
import { FullViewToggle } from '@/components/workitems/FullViewToggle'
import {
  DocumentTabs,
  TAB_CLASSES,
  commentSuffix,
  handleTabListKeyDown,
  tabCommentCount,
  tabStateClasses,
  type DocumentTab,
} from '@/components/workitems/DocumentTabs'
import { writeHistoryParams, type WorkItemDocuments } from '@/components/workitems/useWorkItemDocuments'
import { canOpenEditor, isHtmlDocument, isMarkdownDocument } from '@/lib/documentKind'
import { findDocByName } from '@/components/workitems/tabLink'
import { cn } from '@/lib/utils'
import { commentsIn } from '@/components/comments/commentCount'
import type { Comment, PendingCommentDraft, TextQuoteAnchor } from '@/components/comments/types'
import type { MemberRole } from '@/types'

const isMarkdown = isMarkdownDocument
const isHtml = isHtmlDocument

/** Open comments on one document, replies included: what its tab's 💬 shows, matching "Comments · N". */
function unresolvedCountForDocument(comments: Comment[], documentId: string): number {
  return comments
    .filter((c) => c.documentId === documentId && !c.resolvedAt)
    .reduce((n, c) => n + commentsIn(c), 0)
}

/** Comments on the item itself rather than a line of one of its documents — these live in Activity. */
function unresolvedItemLevelCount(comments: Comment[]): number {
  return comments.filter((c) => c.lineNumber == null && !c.resolvedAt).reduce((n, c) => n + commentsIn(c), 0)
}

/**
 * The stand-in tab for a Work Item with no documents yet.
 *
 * Not a document and not a real panel of its own — it selects the same main panel the document viewer
 * uses, which is where the caption, media and accounts live. It exists so the tab bar is never a
 * one-way trip into Activity.
 */
const CONTENT_TAB = 'content'

// ARIA tabs pattern ids — the same tab id (a document id, 'activity', or 'details') derives both the
// tab button's id and the panel it controls, so the two stay in sync without a second id map.
export function tabButtonId(tabId: string): string {
  return `wi-tab-${tabId}`
}

function fullViewTabId(documentId: string): string {
  return `wi-fullview-tab-${documentId}`
}

export interface WorkItemDocumentPaneProps {
  documents: WorkItemDocuments
  projectId: string
  workItemId: string
  displayId?: string | null
  token: string
  userId: string
  userName?: string
  roles: MemberRole[]
  canEdit: boolean
  /** The Work Item's Workflow publishes (a Post): no upload, and the document list may be empty by design. */
  publishing: boolean
  /** Noun naming the Content tab when there are no documents. */
  noun?: string
  comments: Comment[]
  fetchComments: () => Promise<void>
  activeTab: string
  setActiveTab: (tab: string) => void
  showPlan: boolean
  /** The Activity or Plan content when one of those tabs is open; otherwise null. */
  tabContent: React.ReactNode
  reviewMode: boolean
  reviewBar: React.ReactNode
  pendingComments: PendingCommentDraft[]
  onAddPendingComment: (documentId: string, anchor: TextQuoteAnchor, text: string, documentHash?: string) => void
  onEditPendingComment: (localId: string, content: string) => void
  onRemovePendingComment: (localId: string) => void
  /** Notices at the top of the main panel. */
  mainHeader: React.ReactNode
  /** Cards below the document in the main panel; hidden by the page while History is showing. */
  renderMainFooter: (state: { historyMode: boolean }) => React.ReactNode
  /** The properties panel beside the main panel. */
  renderAside: (state: { historyMode: boolean }) => React.ReactNode
}

export function WorkItemDocumentPane({
  documents: doc,
  projectId,
  workItemId,
  displayId,
  token,
  userId,
  userName,
  roles,
  canEdit,
  publishing,
  noun,
  comments,
  fetchComments,
  activeTab,
  setActiveTab,
  showPlan,
  tabContent,
  reviewMode,
  reviewBar,
  pendingComments,
  onAddPendingComment,
  onEditPendingComment,
  onRemovePendingComment,
  mainHeader,
  renderMainFooter,
  renderAside,
}: WorkItemDocumentPaneProps) {
  const {
    documents,
    documentsLoading,
    documentsError,
    selectedDoc,
    selectedDocId,
    fullViewOpen,
    historyOpen,
  } = doc
  const onPlan = showPlan && activeTab === 'plan'
  const tabStripRef = useRef<HTMLDivElement>(null)
  const [menuHost, setMenuHost] = useState<HTMLDivElement | null>(null)
  const tabStripFade = useScrollFade(tabStripRef, [documents.length, activeTab])

  // Lives in the document's top-right corner: Full view on the page, Exit full view inside it.
  // Edit shows where upload does, for Markdown and HTML documents.
  // The control is desktop-only; a window shrunk below 768px while the editor is open leaves the editor open
  // (typed text is never dropped) and only hides the Edit control and its caption.
  const isDesktop = useIsDesktop()
  const editable = canEdit && !publishing && !!selectedDoc && canOpenEditor(selectedDoc)
  const showEdit = editable && isDesktop
  const editTooLarge = showEdit && tooLargeToEdit(selectedDoc?.content)
  const editing = editable && !!selectedDoc && doc.editingDocId === selectedDoc.id
  const editSession = doc.editSession
  // Unsaved editor text is asked about before a tab switch, History, a link to another page or leaving the page.
  const [editorDirty, setEditorDirty] = useState(false)
  const discardDraftRef = useRef<(() => void) | null>(null)
  const unsaved = useUnsavedGuard(editorDirty, () => { if (editing) doc.abandonEditor() }, () => discardDraftRef.current?.())
  const leaveEditor = (proceed: () => void) => unsaved.guard(() => {
    if (editing) doc.abandonEditor()
    proceed()
  })
  const [newDocOpen, setNewDocOpen] = useState(false)
  async function createAndEditDocument(filename: string) {
    const id = await doc.createDocument(filename, initialDocumentContent(filename), contentTypeForFilename(filename)!)
    // Opens in the editor when the pane can edit that kind of document (Markdown today); startEdit is inert otherwise.
    doc.startEdit(id)
  }
  // Delete, like Rename, waits while the document is open in the editor (simpler than routing it through the unsaved guard).
  async function deleteDocument(docId: string) {
    const { nextId, gone } = await doc.deleteDocument(docId)
    if (gone) removeDocumentDraft(userId, docId)
    // The menu that held focus is gone: focus the tab that opened, or New document in the empty state.
    requestAnimationFrame(() => {
      document.getElementById(nextId ? tabButtonId(nextId) : 'wi-new-document-button')?.focus()
    })
  }
  const goToTab = (tab: string) => leaveEditor(() => setActiveTab(tab))
  const activateTab = (tab: string) => leaveEditor(() => doc.activateTab(tab))
  const fullViewToggle = (
    <div className="flex items-center gap-1.5">
      {showEdit && (
        <>
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 bg-background text-muted-foreground hover:text-foreground"
            id="wi-edit-button"
            disabled={editTooLarge}
            aria-describedby={editTooLarge ? 'wi-edit-reason' : undefined}
            title={editTooLarge ? TOO_LARGE_TO_EDIT : undefined}
            onClick={() => doc.startEdit(selectedDoc!.id)}
          >
            <Pencil className="h-4 w-4" />
            Edit
          </Button>
          {editTooLarge && (
            <span id="wi-edit-reason" className="max-w-[14rem] text-xs leading-tight text-muted-foreground">
              {TOO_LARGE_TO_EDIT}
            </span>
          )}
        </>
      )}
      <Button
        variant="outline"
        size="sm"
        className="h-8 gap-1.5 bg-background text-muted-foreground hover:text-foreground"
        id="wi-history-button"
        aria-expanded={historyOpen}
        onClick={() => {
          if (historyOpen) {
            doc.closeHistory()
            return
          }
          leaveEditor(doc.openHistory)
        }}
      >
        <Clock className="h-4 w-4" />
        History
      </Button>
      <FullViewToggle
        open={fullViewOpen}
        onToggle={() => (fullViewOpen ? doc.closeFullView() : doc.openFullView())}
        claimFocus={fullViewOpen || doc.fullViewClosed}
      />
    </div>
  )

  let mainContent: React.ReactNode
  // The empty state carries Upload and New document itself, so the tab bar does not repeat them while it shows.
  let emptyStateShown = false
  // A document gets the full width of the main column rather than the 45rem reading cap: documents are
  // the thing being reviewed, and an HTML document brings its own layout and a comment rail.
  let documentShown = false
  if (activeTab === 'activity' || onPlan) {
    mainContent = tabContent
  } else if (documentsLoading) {
    mainContent = (
      <div className="space-y-3" aria-busy="true" aria-label="Loading documents">
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    )
  } else if (documentsError) {
    mainContent = (
      <Alert variant="warning">
        <div className="flex items-center justify-between gap-3">
          <span>Couldn&rsquo;t load the documents.</span>
          <Button variant="link" size="sm" className="h-auto p-0" onClick={doc.loadDocuments}>
            Retry
          </Button>
        </div>
      </Alert>
    )
  } else if (documents.length === 0) {
    emptyStateShown = !publishing
    mainContent = (
      <DocumentEmptyState
        canEdit={canEdit}
        publishing={publishing}
        isDesktop={isDesktop}
        onNewDocument={() => setNewDocOpen(true)}
        onUpload={doc.uploadDocument}
      />
    )
  } else if (selectedDoc && isMarkdown(selectedDoc) && selectedDoc.content) {
    documentShown = true
    mainContent = (
      <CommentableDocument
        paned
        fullView={fullViewOpen}
        toolbarAction={fullViewToggle}
        content={selectedDoc.content}
        target={{ projectId, workItemId, documentId: selectedDoc.id }}
        onCommentsChanged={fetchComments}
        onDocumentChanged={doc.reloadSelectedDocument}
        canAcceptSuggestions={roles.length > 0 ? canEdit : undefined}
        focusCommentId={doc.focusCommentId}
        onFocusHandled={doc.clearDeepLink}
        token={token}
        currentUserId={userId}
        currentUserName={userName}
        isAdmin={roles.includes('ADMIN')}
        onDocumentNavigate={(filename) => {
          const target = findDocByName(documents, filename)
          if (target) doc.selectDocument(target)
        }}
        reviewMode={reviewMode}
        pendingComments={pendingComments}
        contentHash={selectedDoc.contentHash}
        onAddPendingComment={(anchor, text, documentHash) =>
          onAddPendingComment(selectedDoc.id, anchor, text, documentHash)}
        onEditPendingComment={onEditPendingComment}
        onRemovePendingComment={onRemovePendingComment}
      />
    )
  } else if (selectedDoc && (isMarkdown(selectedDoc) || isHtml(selectedDoc))
    && selectedDoc.content == null) {
    mainContent = <p className="text-sm text-muted-foreground">Loading document…</p>
  } else if (selectedDoc && isHtml(selectedDoc) && selectedDoc.content) {
    documentShown = true
    mainContent = (
      <CommentableHtmlDocument
        fullView={fullViewOpen}
        toolbarAction={fullViewToggle}
        content={selectedDoc.content}
        documentId={selectedDoc.id}
        issueId={workItemId}
        projectId={projectId}
        onCommentsChanged={fetchComments}
        onDocumentChanged={doc.reloadSelectedDocument}
        canAcceptSuggestions={roles.length > 0 ? canEdit : undefined}
        focusCommentId={doc.focusCommentId}
        onFocusHandled={doc.clearDeepLink}
        token={token}
        currentUserId={userId}
        currentUserName={userName}
        isAdmin={roles.includes('ADMIN')}
        reviewMode={reviewMode}
        pendingComments={pendingComments}
        contentHash={selectedDoc.contentHash}
        onAddPendingComment={(anchor, text, documentHash) =>
          onAddPendingComment(selectedDoc.id, anchor, text, documentHash)}
        onEditPendingComment={onEditPendingComment}
        onRemovePendingComment={onRemovePendingComment}
      />
    )
  } else if (selectedDoc && (isMarkdown(selectedDoc) || isHtml(selectedDoc))) {
    // Empty: still a document, so it keeps its Edit, History and Full view controls.
    documentShown = true
    mainContent = (
      <div className="space-y-3">
        <div className="flex justify-end">{fullViewToggle}</div>
        <p className="text-sm text-muted-foreground">Document content is empty.</p>
      </div>
    )
  } else {
    mainContent = <p className="text-sm text-muted-foreground">Select a document to view its contents.</p>
  }

  if (editing && selectedDoc && documentShown && !historyOpen) {
    mainContent = (
      <WorkItemDocumentEditor
        key={selectedDoc.id}
        projectId={projectId}
        workItemId={workItemId}
        documentId={selectedDoc.id}
        userId={userId}
        filename={selectedDoc.filename}
        contentType={selectedDoc.contentType}
        token={token}
        initialContent={selectedDoc.content ?? ''}
        initialHash={selectedDoc.contentHash ?? ''}
        onSaved={(saved) => void doc.finishEdit(selectedDoc.id, saved, editSession)}
        onCancel={doc.closeEditor}
        onDirtyChange={setEditorDirty}
        discardDraftRef={discardDraftRef}
      />
    )
  }

  // History mode takes over the document area, in full view too: leaving it returns to where it was opened.
  const historyMode = documentShown && historyOpen && !!selectedDoc
  if (historyMode && selectedDoc) {
    mainContent = (
      <WorkItemDocumentHistory
        key={selectedDoc.id}
        projectId={projectId}
        workItemId={workItemId}
        documentId={selectedDoc.id}
        filename={selectedDoc.filename}
        documents={documents.filter((d) => (isMarkdown(d) || isHtml(d)) && (d.content !== '' || d.id === selectedDoc.id))}
        onSwitchDocument={doc.switchHistoryDoc}
        isHtml={isHtml(selectedDoc)}
        token={token}
        onClose={doc.closeHistory}
        initialSelection={doc.historyLink?.selection}
        onInitialApplied={doc.clearHistoryLink}
        onSelectionChange={(selection) => writeHistoryParams(selectedDoc.filename, selection)}
        linkFor={doc.historyLinkFor(selectedDoc.filename)}
        restore={canEdit ? { currentHash: selectedDoc.contentHash, onDone: () => void doc.refreshAfterRestore(selectedDoc.id) } : undefined}
        className={fullViewOpen ? 'rounded-none border-0' : 'md:h-[calc(100dvh-11rem)] md:min-h-[30rem]'}
      />
    )
  }

  // With no documents there are no document tabs, so Activity used to be the only one on the bar —
  // and clicking it was a dead end: the media, caption and accounts all hide on Activity, and there was
  // nothing left to click to bring them back. A content tab stands in for the documents that are not
  // there yet, so the bar always offers a way back. 'details' is a mobile-only alias that reveals the
  // properties panel rather than changing the main content, so the main content panel's
  // aria-labelledby tracks the last content-bearing tab instead of it.
  const showContentTab = documents.length === 0 && !documentsLoading
  const documentTabs: DocumentTab[] = documents.map((d) => ({
    id: d.id,
    filename: d.filename,
    commentCount: unresolvedCountForDocument(comments, d.id),
    external: !isMarkdown(d) && !isHtml(d),
  }))
  const activeDocumentId = documents.some((d) => d.id === activeTab) ? activeTab : null
  const itemLevelCommentCount = unresolvedItemLevelCount(comments)
  const contentTabId = activeTab === 'details' || activeTab === '' ? (selectedDocId ?? 'activity') : activeTab

  return (
    <>
      {/* Document tabs + Activity (+ Details on mobile). TODO: not migrated to the shared <Tabs>
          primitive (src/components/ui/tabs.tsx) — the tab set is dynamic (one per document, plus
          Activity, plus a mobile-only Details tab with its own tabpanel/aria-controls), and the
          "Details" tab reveals a second panel rather than swapping the same one, which the primitive
          doesn't model. Revisit if Tabs grows multi-panel support.
          Documents that don't fit collapse into a "+N more" tab (DocumentTabs); Activity is pinned
          after them so it never scrolls out of sight, and the actions sit behind a divider. */}
      {!historyMode && (
      <div className="flex items-stretch mb-4">
      <div className="relative flex flex-1 min-w-0">
      <div
        ref={tabStripRef}
        onScroll={tabStripFade.onScroll}
        role="tablist"
        aria-label="Work item content"
        onKeyDown={(e) => handleTabListKeyDown(e, activateTab)}
        className={cn(
          'flex flex-1 min-w-0 items-center gap-1 border-b border-border max-md:overflow-x-auto max-md:overflow-y-hidden max-md:[scrollbar-width:none] max-md:[&::-webkit-scrollbar]:hidden',
          tabStripFade.moreRight && SCROLL_FADE_CLASS,
        )}
      >
        {showContentTab && (
          <button
            id={tabButtonId(CONTENT_TAB)}
            role="tab"
            data-tab-id={CONTENT_TAB}
            aria-selected={activeTab !== 'activity' && !onPlan}
            aria-controls="wi-tabpanel-main"
            tabIndex={activeTab !== 'activity' && !onPlan ? 0 : -1}
            onClick={() => goToTab(CONTENT_TAB)}
            className={cn(TAB_CLASSES, tabStateClasses(activeTab !== 'activity' && !onPlan))}
          >
            {noun ?? 'Content'}
          </button>
        )}
        {documentsLoading && <Skeleton className="h-5 w-24 mx-3 my-2.5" aria-hidden="true" />}
        <DocumentTabs
          documents={documentTabs}
          activeId={activeDocumentId}
          keepVisibleId={selectedDocId}
          onSelect={activateTab}
          tabId={tabButtonId}
          panelId="wi-tabpanel-main"
          // Rename is an editing action: where New document is offered (not on a phone, not on a Post).
          onRename={canEdit && isDesktop && !publishing ? doc.renameDocument : undefined}
          onDelete={canEdit && isDesktop && !publishing ? deleteDocument : undefined}
          renameBlockedId={editing ? selectedDoc?.id : null}
          menuHost={menuHost}
        />
        {documentTabs.length > 0 && <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border" />}
        {showPlan && (
          <button
            id={tabButtonId('plan')}
            role="tab"
            data-tab-id="plan"
            aria-selected={onPlan}
            aria-controls="wi-tabpanel-main"
            tabIndex={onPlan ? 0 : -1}
            onClick={() => goToTab('plan')}
            className={cn(TAB_CLASSES, 'shrink-0', tabStateClasses(onPlan))}
          >
            Plan
          </button>
        )}
        <button
          id={tabButtonId('activity')}
          role="tab"
          data-tab-id="activity"
          aria-selected={activeTab === 'activity'}
          aria-controls="wi-tabpanel-main"
          tabIndex={activeTab === 'activity' ? 0 : -1}
          onClick={() => goToTab('activity')}
          className={cn(TAB_CLASSES, 'shrink-0', tabStateClasses(activeTab === 'activity'))}
          title={itemLevelCommentCount > 0 ? `Activity${commentSuffix(itemLevelCommentCount)}` : undefined}
          aria-label={itemLevelCommentCount > 0 ? `Activity${commentSuffix(itemLevelCommentCount)}` : undefined}
        >
          Activity
          {tabCommentCount(itemLevelCommentCount, activeTab === 'activity')}
        </button>
        <button
          id={tabButtonId('details')}
          role="tab"
          data-tab-id="details"
          aria-selected={activeTab === 'details'}
          aria-controls="wi-tabpanel-details"
          tabIndex={activeTab === 'details' ? 0 : -1}
          onClick={() => goToTab('details')}
          className={cn(TAB_CLASSES, 'shrink-0 lg:hidden', tabStateClasses(activeTab === 'details'))}
        >
          Details
        </button>
      </div>
      {/* Tab menu triggers are drawn here, over the tabs: a tablist may only own tabs. */}
      <div ref={setMenuHost} className="pointer-events-none absolute inset-0" />
      </div>
      {canEdit && !publishing && !documentsLoading && (
        <div className={cn('flex shrink-0 items-center gap-1', !emptyStateShown && 'border-b border-border')}>
          {!emptyStateShown && <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />}
          {!emptyStateShown && (
            <DocumentUploadButton
              existingFilenames={documents.map((d) => d.filename)}
              onUpload={doc.uploadDocument}
              // Like Rename and Delete: an upload opens the uploaded document, which would close the editor.
              disabledReason={editing ? 'Save or cancel your edits before uploading' : undefined}
            />
          )}
          {isDesktop && (
            <>
              {!emptyStateShown && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8"
                  onClick={() => leaveEditor(() => setNewDocOpen(true))}
                >
                  <FilePlus className="h-3.5 w-3.5 mr-1.5" />
                  New document
                </Button>
              )}
              <NewDocumentDialog
                open={newDocOpen}
                existingFilenames={documents.map((d) => d.filename)}
                onCreate={createAndEditDocument}
                onClose={() => setNewDocOpen(false)}
              />
            </>
          )}
        </div>
      )}
      </div>
      )}

      <div className="flex gap-6 items-start max-md:pb-[var(--fixed-bar-h,0px)]">
        <div
          id="wi-tabpanel-main"
          role="tabpanel"
          {...(historyMode ? { 'aria-label': 'Document history view' } : { 'aria-labelledby': tabButtonId(contentTabId) })}
          className={cn('flex-1 min-w-0', activeTab === 'details' ? 'hidden lg:block' : 'block')}
        >
          <div className={cn('mx-auto space-y-6', documentShown ? 'max-w-none' : 'max-w-[45rem]')}>
            {mainHeader}
            {fullViewOpen ? (
              <p className="text-sm text-muted-foreground">
                {selectedDoc!.filename} is open in full view.{' '}
                {!editing && (
                  <Button variant="link" size="sm" className="h-auto p-0" onClick={doc.closeFullView}>
                    Close it
                  </Button>
                )}
              </p>
            ) : (
              mainContent
            )}
            {renderMainFooter({ historyMode })}
          </div>
        </div>

        {renderAside({ historyMode })}
      </div>

      {reviewMode && !fullViewOpen && !historyMode && reviewBar}

      {fullViewOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedDoc!.filename}, full view`}
          className="fixed inset-0 z-50 flex flex-col bg-background"
        >
          {!historyMode && (
          <div className="flex items-stretch gap-3 border-b border-border px-4">
            <span className="self-center text-sm text-muted-foreground shrink-0">{displayId}</span>
            <div
              role="tablist"
              aria-label="Documents"
              onKeyDown={(e) => handleTabListKeyDown(e, activateTab)}
              className="flex flex-1 min-w-0 items-center"
            >
              <DocumentTabs
                documents={documentTabs}
                activeId={selectedDoc!.id}
                onSelect={activateTab}
                tabId={fullViewTabId}
                panelId="wi-fullview-panel"
              />
            </div>
            {/* The document's corner holds Exit once it renders; until then (loading) it's here. */}
            {!documentShown && (
              <Button
                variant="ghost"
                size="sm"
                className="self-center shrink-0"
                onClick={doc.closeFullView}
                aria-label="Exit full view"
                title="Exit full view (Esc)"
              >
                <Minimize2 className="h-4 w-4 sm:mr-1.5" />
                <span className="hidden sm:inline">Exit full view</span>
              </Button>
            )}
          </div>
          )}
          <div
            id="wi-fullview-panel"
            role="tabpanel"
            {...(historyMode ? { 'aria-label': 'Document history view' } : { 'aria-labelledby': fullViewTabId(selectedDoc!.id) })}
            className={cn('flex-1 overflow-y-auto', historyMode ? 'min-h-0' : 'px-4 md:px-8 py-6')}
          >
            {mainContent}
            {reviewMode && !historyMode && reviewBar}
          </div>
        </div>
      )}

      <ConfirmModal
        open={unsaved.prompting}
        title="Discard unsaved changes?"
        description="This can't be undone."
        cancelLabel="Keep editing"
        confirmLabel="Discard"
        onConfirm={unsaved.leave}
        onCancel={unsaved.stay}
      >
        <p className="text-sm text-muted-foreground">
          Your changes to &ldquo;{selectedDoc?.filename}&rdquo; will be lost.
        </p>
      </ConfirmModal>

      <ConfirmModal
        open={doc.uploadConflict !== null}
        title={`${doc.uploadConflict?.renamedTo ?? doc.uploadConflict?.upload.filename ?? 'This document'} changed`}
        confirmLabel="Replace current version"
        busyLabel="Replacing…"
        cancelLabel="Keep current version"
        busy={doc.uploadConflictBusy}
        onConfirm={() => void doc.replaceCurrentVersion()}
        onCancel={doc.dismissUploadConflict}
      >
        {doc.uploadConflict?.renamedTo && (
          <p className="mb-2 text-sm text-foreground">
            {doc.uploadConflict.upload.filename} was renamed to {doc.uploadConflict.renamedTo}. Replacing writes your file over {doc.uploadConflict.renamedTo}; nothing is created under the old name.
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          This document changed since you opened this page, so your upload was not saved. Replacing swaps in your file and drops what they changed. Keeping the current version leaves the
          document as it is now.
        </p>
      </ConfirmModal>
    </>
  )
}
