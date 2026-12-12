'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight, Clock, Eye, GitCompare, Link2, Pencil, RotateCcw, X } from 'lucide-react'
import { apiErrorMessage } from '@/lib/api'
import type { RestoreResult, VersionContent, VersionPage, VersionSummary } from '@/lib/document-versions-api'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmModal } from '@/components/ui/confirm-modal'
import { Input } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { Switch } from '@/components/ui/switch'
import { toastError, toastSuccess } from '@/components/ui/toast'
import { EmptyState } from '@/components/ui/empty-state'
import { HistoryListSkeleton } from '@/components/ui/history-list-skeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { groupVersions } from './groupVersions'
import type { HistorySelection } from './historyLink'
import { VersionCompare } from './VersionCompare'

export interface VersionHistoryPanelProps {
  /** One page of versions, newest first; `cursor` is null for the first page. */
  listVersions: (cursor: string | null, namedOnly?: boolean) => Promise<VersionPage>
  readVersion: (number: number) => Promise<VersionContent>
  /** Renders one version's content the way that kind's viewer renders a document, without comments. */
  renderVersion: (read: VersionContent) => React.ReactNode
  onClose: () => void
  /** The document's content type; anything that is not text is not diffed in Compare. */
  contentType?: string | null
  /**
   * Offered only to people who may edit; without it no Restore button is shown. `run` saves the version as a new
   * one against the hash the page holds; `onDone` runs after the document changed (or a conflict showed it had),
   * so the owner can reload the current document.
   */
  restore?: {
    currentHash: string | null | undefined
    run: (number: number, baseContentHash: string) => Promise<RestoreResult>
    onDone: () => void
  }
  /** Shows the "Named only" toggle; `listVersions` must then honour its `namedOnly` argument. */
  namedFilter?: boolean
  /**
   * Offered only to people who may edit; without it no naming UI is shown. Names, renames or clears (empty
   * name) one version and returns it as the server now holds it.
   */
  renameVersion?: (number: number, name: string) => Promise<VersionSummary>
  /**
   * What to open once the list has loaded (from a shared link). Numbers are checked against the list before any
   * version is read; one that does not exist shows a notice and the list instead.
   */
  initialSelection?: HistorySelection | null
  /** Called when the version or compare on screen changes (null when neither is), so the owner can mirror it in its URL. */
  onSelectionChange?: (selection: HistorySelection | null) => void
  /** Turns a selection into the absolute link to copy; without it no Copy link button is shown. */
  linkFor?: (selection: HistorySelection) => string
  /** Called once the initial selection has been acted on (opened, or refused), so the owner stops passing it. */
  onInitialApplied?: () => void
  /** The current document; replaced by the chosen version while one is being viewed. */
  children: React.ReactNode
}

/** Matches the server's limit, so the dialog can refuse before asking. */
const MAX_VERSION_NAME_LENGTH = 100

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function sizeOf(bytes?: number | null): string | null {
  if (bytes == null) return null
  return bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`
}

/**
 * The History column beside a document, shared by every kind of versioned document: the kind passes how to list
 * and read versions and how to render one. Choosing a version swaps the document for it, read-only, under a
 * banner; the current document is never touched.
 */
export function VersionHistoryPanel({
  listVersions, readVersion, renderVersion, onClose, contentType, restore, namedFilter, renameVersion,
  initialSelection, onSelectionChange, linkFor, onInitialApplied, children,
}: VersionHistoryPanelProps) {
  const [versions, setVersions] = useState<VersionSummary[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [moreError, setMoreError] = useState(false)
  const [viewing, setViewing] = useState<
    { number: number; state: 'loading' | 'error' | 'ready'; read?: VersionContent; message?: string } | null
  >(null)
  const [comparing, setComparing] = useState<{ from: number; to: number } | null>(null)
  const [compareState, setCompareState] = useState<{ from: number; to: number; mode: 'source' | 'rendered' } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const initialApplied = useRef(!initialSelection)
  const [open, setOpen] = useState<Set<number>>(new Set())
  const [confirming, setConfirming] = useState<number | null>(null)
  const [restoring, setRestoring] = useState(false)
  const [failedReads, setFailedReads] = useState<ReadonlySet<number>>(new Set())
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [alreadyCurrent, setAlreadyCurrent] = useState(false)
  const [namedOnly, setNamedOnly] = useState(false)
  const [named, setNamed] = useState<{ versions: VersionSummary[]; nextCursor: string | null } | null>(null)
  const [latestNumber, setLatestNumber] = useState<number | undefined>()
  const [naming, setNaming] = useState<VersionSummary | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [nameBusy, setNameBusy] = useState(false)
  const [nameError, setNameError] = useState<string | null>(null)
  const sentinel = useRef<HTMLDivElement>(null)
  const inFlight = useRef(false)
  const panel = useRef<HTMLElement>(null)

  // Focus moves into the panel when it opens; Escape closes it (the owner returns focus to its button).
  useEffect(() => { panel.current?.focus() }, [])
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // Escape in a comment box, editor or popup belongs to it; closing here could drop a draft.
      const target = e.target as HTMLElement | null
      if (target?.closest?.('textarea,input,[contenteditable="true"]')) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const loadFirst = useCallback(() => {
    setLoading(true)
    setError(null)
    setFailedReads(new Set())
    listVersions(null)
      .then((page) => {
        setVersions(page.versions)
        setNextCursor(page.nextCursor ?? null)
        setLatestNumber(page.versions[0]?.number)
        setNamed(null)
      })
      .catch((err) => setError(apiErrorMessage(err, 'Couldn’t load the history.')))
      .finally(() => setLoading(false))
  }, [listVersions])

  useEffect(loadFirst, [loadFirst])

  // The "Named only" list is its own query (filtered in SQL, before paging); the full list stays loaded for Compare.
  const loadNamed = useCallback(() => {
    setLoading(true)
    setError(null)
    listVersions(null, true)
      .then((page) => setNamed({ versions: page.versions, nextCursor: page.nextCursor ?? null }))
      .catch((err) => setError(apiErrorMessage(err, 'Couldn’t load the named versions.')))
      .finally(() => setLoading(false))
  }, [listVersions])

  useEffect(() => { if (namedOnly && !named) loadNamed() }, [namedOnly, named, loadNamed])

  const shown = namedOnly ? named?.versions ?? [] : versions
  const shownCursor = namedOnly ? named?.nextCursor ?? null : nextCursor

  const loadMore = useCallback(() => {
    if (!shownCursor || inFlight.current) return
    inFlight.current = true
    setLoadingMore(true)
    setMoreError(false)
    const onNamed = namedOnly
    const request = onNamed ? listVersions(shownCursor, true) : listVersions(shownCursor)
    request
      .then((page) => {
        if (onNamed) {
          setNamed((n) => n && { versions: [...n.versions, ...page.versions], nextCursor: page.nextCursor ?? null })
        } else {
          setVersions((all) => [...all, ...page.versions])
          setNextCursor(page.nextCursor ?? null)
        }
      })
      .catch(() => setMoreError(true))
      .finally(() => { inFlight.current = false; setLoadingMore(false) })
  }, [listVersions, shownCursor, namedOnly])

  useEffect(() => {
    const el = sentinel.current
    if (!el || !shownCursor || moreError || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((hits) => { if (hits.some((h) => h.isIntersecting)) loadMore() })
    observer.observe(el)
    return () => observer.disconnect()
  }, [shownCursor, moreError, loadMore, shown.length])

  const view = useCallback((number: number) => {
    setNotice(null)
    setComparing(null)
    setViewing({ number, state: 'loading' })
    readVersion(number)
      .then((read) => {
        setFailedReads((s) => { const n = new Set(s); n.delete(number); return n })
        setViewing((v) => (v?.number === number ? { number, state: 'ready', read } : v))
      })
      .catch((err) => {
        setFailedReads((s) => new Set(s).add(number))
        setViewing((v) => (v?.number === number
        ? {
          number, state: 'error',
          message: (err as { status?: number }).status === 404
            ? `Version ${number} not found.` : apiErrorMessage(err, 'Couldn’t load this version.'),
        } : v))
      })
  }, [readVersion])

  const currentNumber = latestNumber

  function startCompare(from: number, to: number, mode: 'source' | 'rendered' = 'source') {
    setNotice(null)
    setViewing(null)
    setComparing({ from, to })
    setCompareState({ from, to, mode })
  }

  // A shared link opens once, after the list says which versions exist; nothing is read for a number that does not.
  useEffect(() => {
    if (initialApplied.current || loading || error || latestNumber === undefined || !initialSelection) return
    initialApplied.current = true
    onInitialApplied?.()
    const numbers = initialSelection.kind === 'version'
      ? [initialSelection.number] : [initialSelection.from, initialSelection.to]
    const missing = numbers.find((n) => n > latestNumber)
    if (missing !== undefined) {
      setNotice(`Version ${missing} not found.`)
      onSelection.current?.(null) // a refresh must not repeat the notice
    } else if (initialSelection.kind === 'version') {
      view(initialSelection.number)
    } else {
      startCompare(initialSelection.from, initialSelection.to, initialSelection.view)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, error, latestNumber, initialSelection])

  const selection: HistorySelection | null = viewing
    ? { kind: 'version', number: viewing.number }
    : comparing && compareState ? { kind: 'compare', from: compareState.from, to: compareState.to, view: compareState.mode } : null
  const selectionKey = selection ? JSON.stringify(selection) : ''
  const onSelection = useRef(onSelectionChange)
  useEffect(() => { onSelection.current = onSelectionChange })
  useEffect(() => {
    if (!initialApplied.current) return
    onSelection.current?.(selectionKey ? JSON.parse(selectionKey) : null)
  }, [selectionKey])

  function copyLink() {
    if (!selection || !linkFor) return
    const failed = () => toastError('Couldn’t copy the link')
    // navigator.clipboard is missing on non-secure pages, and writeText can throw before it returns a promise.
    try {
      const write = navigator.clipboard?.writeText(linkFor(selection))
      if (!write) { failed(); return }
      write.then(() => toastSuccess('Link copied')).catch(failed)
    } catch {
      failed()
    }
  }
  const copyLinkButton = selection && linkFor ? (
    <Button size="sm" variant="outline" onClick={copyLink}
      aria-label={selection.kind === 'version' ? `Copy link to version ${selection.number}` : 'Copy link to this compare'}>
      <Link2 className="h-3.5 w-3.5 mr-1" />Copy link
    </Button>
  ) : null

  async function confirmRestore() {
    if (!restore || confirming === null) return
    const number = confirming
    setRestoring(true)
    setRestoreError(null)
    try {
      const result = await restore.run(number, restore.currentHash ?? '')
      setConfirming(null)
      setViewing(null)
      if (result.alreadyCurrent) {
        setAlreadyCurrent(true)
        return
      }
      setAlreadyCurrent(false)
      toastSuccess(`Restored version ${number} as version ${result.version?.number ?? ''}`.trim())
      setLatestNumber(result.version?.number)
      loadFirst()
      restore.onDone()
    } catch (err) {
      setConfirming(null)
      if ((err as { status?: number }).status === 409) {
        setConflict(true)
      } else {
        setRestoreError(apiErrorMessage(err, 'Couldn’t restore this version.'))
      }
    } finally {
      setRestoring(false)
    }
  }

  function reloadAfterConflict() {
    setConflict(false)
    setViewing(null)
    setComparing(null)
    loadFirst()
    restore?.onDone()
  }

  const unreadable = (number: number) => failedReads.has(number)
    || versions.some((x) => x.number === number && !!x.unavailableReason)
  const restoreButton = (number: number, className = '') => restore && number !== currentNumber && !unreadable(number) ? (
    <Button size="sm" variant="outline" className={`h-7 px-2 text-xs ${className}`} onClick={() => setConfirming(number)}
      aria-label={`Restore version ${number}`}>
      <RotateCcw className="h-3.5 w-3.5 mr-1" />Restore
    </Button>
  ) : null
  const entries = groupVersions(shown)

  function startNaming(v: VersionSummary) {
    setNaming(v)
    setNameDraft(v.name ?? '')
    setNameError(null)
  }

  const draftTooLong = nameDraft.trim().length > MAX_VERSION_NAME_LENGTH

  async function saveName() {
    if (!renameVersion || !naming || draftTooLong) return
    setNameBusy(true)
    setNameError(null)
    try {
      const updated = await renameVersion(naming.number, nameDraft)
      setVersions((all) => all.map((x) => (x.number === updated.number ? { ...x, name: updated.name ?? null } : x)))
      setNamed(null) // refetched when the filter is on, so a new or cleared name moves in or out
      setNaming(null)
    } catch (err) {
      setNameError(apiErrorMessage(err, 'Couldn’t save this name.'))
    } finally {
      setNameBusy(false)
    }
  }

  function row(v: VersionSummary) {
    const size = sizeOf(v.sizeBytes)
    return (
      <div key={v.number} className="px-3 py-2 border-b border-border last:border-0">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-bold text-foreground">v{v.number}</span>
          {v.number === currentNumber && <Badge variant="status-done">Current</Badge>}
          {v.name && <Badge variant="outline" className="max-w-full min-w-0 truncate" title={v.name}>{v.name}</Badge>}
        </div>
        <p className="text-[11px] text-foreground-subtle mt-0.5">
          {[v.author.label, timeOf(v.createdAt), size].filter(Boolean).join(' · ')}
        </p>
        {v.restoredFrom != null && (
          <p className="text-[11px] text-foreground-subtle">Restored from version {v.restoredFrom}</p>
        )}
        {v.unavailableReason ? (
          <p className="text-[11px] font-medium text-foreground-muted mt-1">{v.unavailableReason}</p>
        ) : (
        <div className="mt-1.5 flex gap-1.5">
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => view(v.number)}
            aria-label={`View version ${v.number}`}>
            <Eye className="h-3.5 w-3.5 mr-1" />View
          </Button>
          {v.number !== currentNumber && currentNumber != null && (
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs"
              onClick={() => startCompare(v.number, currentNumber)}
              aria-label={`Compare version ${v.number} with current`}>
              <GitCompare className="h-3.5 w-3.5 mr-1" />Compare
            </Button>
          )}
          {restoreButton(v.number)}
          {renameVersion && (
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => startNaming(v)}
              aria-label={v.name ? `Rename version ${v.number}` : `Name version ${v.number}`}>
              <Pencil className="h-3.5 w-3.5 mr-1" />{v.name ? 'Rename' : 'Name'}
            </Button>
          )}
        </div>
        )}
      </div>
    )
  }

  const notices = (
    <>
      {alreadyCurrent && (
        <Alert variant="info" className="mb-3">That version is the same as the current document, so nothing changed.</Alert>
      )}
      {restoreError && <Alert variant="warning" className="mb-3">{restoreError}</Alert>}
      {notice && <Alert variant="warning" className="mb-3">{notice} Pick a version from the history.</Alert>}
    </>
  )

  const left = comparing ? (
    <div className="flex flex-col min-w-0 flex-1">
      <Alert variant="warning" className="mb-3 items-center">
        <div className="flex flex-1 items-center justify-between gap-3">
          <span>Comparing versions, not current</span>
          <div className="flex gap-2">
            {copyLinkButton}
            <Button size="sm" variant="outline" onClick={() => setComparing(null)}>Back to current</Button>
          </div>
        </div>
      </Alert>
      <VersionCompare key={`${comparing.from}..${comparing.to}`} versions={versions}
        initialMode={compareState?.mode} onChange={setCompareState} initialFrom={comparing.from} initialTo={comparing.to}
        readVersion={readVersion} renderVersion={renderVersion} contentType={contentType} onOpenVersion={view} />
    </div>
  ) : viewing ? (
    <div className="flex flex-col min-w-0 flex-1">
      <Alert variant="warning" className="mb-3 items-center">
        <div className="flex flex-1 items-center justify-between gap-3">
          <span>Viewing version {viewing.number}, not current</span>
          <div className="flex gap-2">
            {copyLinkButton}
            {restoreButton(viewing.number, 'h-8')}
            <Button size="sm" variant="outline" onClick={() => setViewing(null)}>Back to current</Button>
          </div>
        </div>
      </Alert>
      {viewing.state === 'loading' && (
        <div className="space-y-3" aria-busy="true" aria-label="Loading version">
          <Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" />
        </div>
      )}
      {viewing.state === 'error' && (
        <Alert variant="warning">
          <div className="flex items-center justify-between gap-3">
            <span>{viewing.message}</span>
            <Button variant="link" size="sm" className="h-auto p-0" onClick={() => view(viewing.number)}>Retry</Button>
          </div>
        </Alert>
      )}
      {viewing.state === 'ready' && viewing.read && (
        <>
          {renderVersion(viewing.read)}
        </>
      )}
    </div>
  ) : (
    <div className="min-w-0 flex-1">{notices}{children}</div>
  )

  const nextNumber = (currentNumber ?? 0) + 1
  const between = confirming !== null && confirming + 1 < nextNumber
    ? ` Versions ${confirming + 1}${confirming + 2 < nextNumber ? `–${nextNumber - 1}` : ''} stay in history.`
    : ''

  return (
    <div className="flex items-start gap-4 min-w-0">
      {renameVersion && (
        <Modal
          open={naming !== null}
          onOpenChange={(o) => { if (!o && !nameBusy) setNaming(null) }}
          title={naming ? `Name version ${naming.number}` : 'Name version'}
          description="Up to 100 characters. Leave it empty to remove the name. Naming never changes the document."
          footer={(
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setNaming(null)} disabled={nameBusy}>Cancel</Button>
              <Button onClick={() => void saveName()} disabled={nameBusy || draftTooLong}>
                {nameBusy ? 'Saving…' : 'Save'}
              </Button>
            </div>
          )}
        >
          <form onSubmit={(e) => { e.preventDefault(); void saveName() }} className="space-y-2">
            <label htmlFor="version-name" className="text-sm font-medium text-foreground">Name</label>
            <Input id="version-name" value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} autoFocus
              aria-invalid={draftTooLong} placeholder="e.g. Approved for build" />
            {draftTooLong && (
              <p role="alert" className="text-xs text-destructive">
                A name is at most {MAX_VERSION_NAME_LENGTH} characters.
              </p>
            )}
            {nameError && <Alert variant="warning">{nameError}</Alert>}
          </form>
        </Modal>
      )}
      {restore && (
        <>
          <ConfirmModal
            open={confirming !== null}
            title={`Restore version ${confirming ?? ''}?`}
            description={`It becomes version ${nextNumber}.${between}`}
            confirmLabel="Restore"
            busyLabel="Restoring…"
            destructive={false}
            busy={restoring}
            onConfirm={() => void confirmRestore()}
            onCancel={() => { if (!restoring) setConfirming(null) }}
          />
          <ConfirmModal
            open={conflict}
            title="This document changed"
            description="Someone saved a new version after you opened this panel, so nothing was restored. Reload to see the latest version, then restore again if you still want to."
            confirmLabel="Reload"
            cancelLabel="Close"
            destructive={false}
            onConfirm={reloadAfterConflict}
            onCancel={reloadAfterConflict}
          />
        </>
      )}
      {left}
      <aside
        ref={panel}
        tabIndex={-1}
        aria-label="Version history"
        className="w-72 shrink-0 sticky top-0 max-h-[calc(100vh-8rem)] flex flex-col outline-none rounded-lg border border-border bg-surface-raised"
      >
        <header className="flex items-center justify-between px-3 py-2.5 border-b border-border shrink-0">
          <h3 className="text-sm font-semibold text-foreground">Version history</h3>
          <button onClick={onClose} aria-label="Close history"
            className="text-foreground-subtle hover:text-foreground rounded p-0.5">
            <X className="h-4 w-4" />
          </button>
        </header>
        {namedFilter && (
          <label className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border shrink-0 text-xs text-foreground-subtle">
            Named only
            <Switch checked={namedOnly} onCheckedChange={(on) => { setNamedOnly(on); setMoreError(false) }}
              aria-label="Named only" />
          </label>
        )}
        <div className="flex-1 overflow-y-auto" tabIndex={0} aria-label="Versions, newest first">
          {loading && <div role="status" aria-label="Loading history"><HistoryListSkeleton /></div>}
          {error && (
            <div className="p-3">
              <Alert variant="warning">
                <div className="flex items-center justify-between gap-3">
                  <span>{error}</span>
                  <Button variant="link" size="sm" className="h-auto p-0" onClick={loadFirst}>Retry</Button>
                </div>
              </Alert>
            </div>
          )}
          {!loading && !error && namedOnly && shown.length === 0 && (
            <EmptyState icon={Clock} title="No named versions"
              description="Name a version to find it here quickly." className="py-8" />
          )}
          {!loading && !error && !namedOnly && versions.length <= 1 && (
            <EmptyState icon={Clock} title="No earlier versions"
              description="Earlier saves of this document will appear here." className="py-8" />
          )}
          {!loading && !error && shown.length > 0 && entries.map((entry) => {
            if (entry.kind === 'single') return row(entry.version)
            const first = entry.versions[0]!
            const last = entry.versions[entry.versions.length - 1]!
            const expanded = open.has(first.number)
            const toggle = () => setOpen((s) => {
              const next = new Set(s)
              if (!next.delete(first.number)) next.add(first.number)
              return next
            })
            return (
              <div key={`g${first.number}`} className="border-b border-border last:border-0">
                <button onClick={toggle} aria-expanded={expanded}
                  className="flex w-full items-start gap-1.5 px-3 py-2 text-left hover:bg-muted/50">
                  <ChevronRight className={`h-4 w-4 mt-0.5 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-foreground truncate">{first.author.label}</span>
                    <span className="block text-[11px] text-foreground-subtle">
                      {entry.versions.length} saves · {timeOf(last.createdAt)}–{timeOf(first.createdAt)} · v{last.number} to v{first.number}
                    </span>
                  </span>
                </button>
                {expanded && <div className="pl-5 border-t border-border">{entry.versions.map(row)}</div>}
              </div>
            )
          })}
          {shownCursor && !error && (
            <div ref={sentinel} className="px-3 py-3 text-center">
              {moreError ? (
                <Button variant="link" size="sm" onClick={loadMore}>Couldn’t load more. Retry</Button>
              ) : typeof IntersectionObserver === 'undefined' ? (
                <Button variant="link" size="sm" onClick={loadMore} disabled={loadingMore}>Load more</Button>
              ) : (
                <span className="text-[11px] text-foreground-subtle">{loadingMore ? 'Loading…' : ''}</span>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}
