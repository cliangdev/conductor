'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { useAuth } from '@/contexts/AuthContext'
import { markPageReady } from '@/lib/perf'
import { getDoc, setDocTaskState } from '@/lib/docs-api'
import type { ProjectDoc } from '@/lib/docs-api'
import { apiErrorMessage } from '@/lib/api'
import { useCan, usePermissions } from '@/contexts/PermissionsContext'
import { DocViewer } from '@/components/docs/DocViewer'
import { useCommentDeepLink } from '@/components/comments/useCommentDeepLink'
import { ProjectDocHistory } from '@/components/versions/ProjectDocHistory'
import { applySelection, parseSelection, type HistorySelection } from '@/components/versions/historyLink'
import { Button, buttonVariants } from '@/components/ui/button'
import { toastError } from '@/components/ui/toast'
import { toggleTaskLine } from '@/lib/task-list'
import { cn } from '@/lib/utils'
import { ChevronLeft, History, Pencil } from 'lucide-react'

export const dynamic = 'force-dynamic'

/** Mirrors the history panel's selection into the address bar (`?version=7`, `?compare=3..9&view=source`). */
function writeHistoryParams(selection: HistorySelection | null) {
  const url = new URL(window.location.href)
  const before = url.search
  applySelection(url.searchParams, selection)
  if (url.search !== before) window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
}

export default function DocDetailPage() {
  const { projectId, docId } = useParams<{ projectId: string; docId: string }>()
  const { accessToken, user } = useAuth()

  const [doc, setDoc] = useState<ProjectDoc | null>(null)
  // Read-only until the role resolves: it only decides whether checkboxes are interactive.
  const canEditDoc = useCan('doc.edit')
  const { roles } = usePermissions()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const [restoreEpoch, setRestoreEpoch] = useState(0)
  // A shared link opens History on that version or compare; read once on arrival.
  const [historyLink, setHistoryLink] = useState<HistorySelection | null>(null)
  // Reads the address once on arrival, as the Work Item page does for its history links.
  useEffect(() => {
    const selection = parseSelection(new URLSearchParams(window.location.search))
    if (selection) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of the URL on arrival
      setHistoryLink(selection)
      setShowHistory(true)
    }
  }, [])
  const clearHistoryLink = useCallback(() => setHistoryLink(null), [])
  const closeHistory = useCallback(() => {
    setShowHistory(false)
    writeHistoryParams(null)
  }, [])
  const historyLinkFor = useCallback((selection: HistorySelection) => {
    const url = new URL(window.location.href)
    url.search = ''
    url.hash = ''
    applySelection(url.searchParams, selection)
    return url.toString()
  }, [])
  // Toggles are numbered as they are sent, so a slow reply to an earlier one never overwrites the hash
  // that a later reply already set.
  const toggleSeq = useRef({ sent: 0, applied: 0 })
  // `?comment=<id>` from a notification: focus that thread once, then drop the parameter.
  const { focusCommentId, clear: handleFocusHandled } = useCommentDeepLink()
  // An `@agent` finished or a suggestion was accepted: the doc's text and hash changed under us.
  const handleDocumentChanged = useCallback(() => {
    if (!accessToken) return
    getDoc(projectId, docId, accessToken)
      .then(setDoc)
      .catch(() => {})
  }, [accessToken, projectId, docId])

  // Bumped by a restore: remounts the viewer so its comments reload and re-anchor. Not tied to the hash, which a
  // checkbox tick also changes and which must not reset the reader's scroll.
  const handleRestored = useCallback(() => {
    setRestoreEpoch((n) => n + 1)
    handleDocumentChanged()
  }, [handleDocumentChanged])
  useEffect(() => { if (!loading && doc) markPageReady('project-doc') }, [loading, doc])

  useEffect(() => {
    if (!accessToken) return

    getDoc(projectId, docId, accessToken)
      .then(setDoc)
      .catch((err) => setError(apiErrorMessage(err, 'Failed to load doc')))
      .finally(() => setLoading(false))
  }, [accessToken, projectId, docId])


  const handleToggleTask = useCallback(
    async (lineNumber: number, checked: boolean) => {
      if (!accessToken) return

      // Applied inside the updater so it always reads the latest content: clicking two boxes in quick
      // succession must not have the second click compute from a snapshot taken before the first.
      const flip = (state: boolean) => (current: ProjectDoc | null) => {
        if (!current?.content) return current
        const next = toggleTaskLine(current.content, lineNumber, state)
        return next === null ? current : { ...current, content: next }
      }

      setDoc(flip(checked))
      const seq = ++toggleSeq.current.sent

      try {
        const saved = await setDocTaskState(projectId, docId, lineNumber, checked, accessToken)
        // Deliberately not adopting the response's content: two quick toggles on different lines race,
        // and the first reply predates the second flip, so applying it would undo a box just ticked.
        // Its `contentHash` is adopted, though (newest reply wins): the text changed, so a comment
        // written now must carry the new hash or it would be reported as written on an older version.
        if (saved?.contentHash && seq > toggleSeq.current.applied) {
          toggleSeq.current.applied = seq
          setDoc((current) => (current ? { ...current, contentHash: saved.contentHash } : current))
        }
      } catch (err) {
        // Revert by flipping this one line back rather than restoring a whole-content snapshot — the
        // inverse only touches the failed line, leaving any toggle that landed meanwhile intact.
        setDoc(flip(!checked))
        toastError(apiErrorMessage(err, 'Failed to update the checklist item'))
      }
    },
    [accessToken, projectId, docId]
  )

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground">
        Loading...
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-64 text-destructive">
        Error: {error}
      </div>
    )
  }

  if (!doc) return null

  const current = (
    <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-6">
      <div className="max-w-6xl mx-auto">
        {doc.content ? (
          <DocViewer
            key={`${doc.id}:${restoreEpoch}`}
            doc={doc}
            projectId={projectId}
            token={accessToken!}
            currentUserId={user?.id ?? ''}
            currentUserName={user?.displayName || user?.name}
            isAdmin={roles.includes('ADMIN')}
            onToggleTask={handleToggleTask}
            tasksReadOnly={!canEditDoc}
            onDocumentChanged={handleDocumentChanged}
            canAcceptSuggestions={canEditDoc}
            focusCommentId={focusCommentId}
            onFocusHandled={handleFocusHandled}
          />
        ) : (
          <p className="text-muted-foreground text-sm">No content yet.</p>
        )}
      </div>
    </div>
  )

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="border-b border-border bg-background px-4 sm:px-6 lg:px-8 py-4 shrink-0">
        <div className="max-w-6xl mx-auto flex items-center gap-3">
          <Link
            href={`/app/projects/${projectId}/docs`}
            className="shrink-0 text-muted-foreground hover:text-foreground transition-colors"
            title="Back to docs"
          >
            <ChevronLeft className="h-5 w-5" />
          </Link>
          <h1 className="text-xl sm:text-2xl font-semibold text-foreground flex-1 min-w-0 truncate">
            {doc.title}
          </h1>
          <div className="flex items-center gap-2 shrink-0">
            <Button variant="outline" size="sm" onClick={() => setShowHistory(true)}>
              <History className="h-3.5 w-3.5 md:mr-1.5" />
              <span className="max-md:sr-only">History</span>
            </Button>
            <Link
              href={`/app/projects/${projectId}/docs/${docId}/edit`}
              className={cn(buttonVariants({ variant: 'outline', size: 'sm' }))}
            >
              <Pencil className="h-3.5 w-3.5 md:mr-1.5" />
              <span className="max-md:sr-only">Edit</span>
            </Link>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 relative overflow-hidden">
        {showHistory ? (
          <ProjectDocHistory
            key={docId}
            projectId={projectId}
            docId={docId}
            title={doc.title}
            token={accessToken!}
            onClose={closeHistory}
            initialSelection={historyLink}
            onInitialApplied={clearHistoryLink}
            onSelectionChange={writeHistoryParams}
            linkFor={historyLinkFor}
            restore={canEditDoc ? { currentHash: doc.contentHash, onDone: handleRestored } : undefined}
            className="rounded-none border-0"
          />
        ) : current}
      </div>
    </div>
  )
}
