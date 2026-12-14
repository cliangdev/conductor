'use client'

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, Clock, Link2 } from 'lucide-react'
import { apiErrorMessage } from '@/lib/api'
import type { RestoreResult, VersionContent, VersionPage, VersionSummary } from '@/lib/document-versions-api'
import { useIsDesktop } from '@/lib/useBreakpoint'
import { cn } from '@/lib/utils'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ConfirmModal } from '@/components/ui/confirm-modal'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { EmptyState } from '@/components/ui/empty-state'
import { HistoryListSkeleton } from '@/components/ui/history-list-skeleton'
import { Input } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { Select } from '@/components/ui/select'
import { Sheet } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { toastError, toastSuccess } from '@/components/ui/toast'
import { readDiffLayout, readShowChanges, readViewMode, saveDiffLayout, saveShowChanges, saveViewMode, type DiffLayout } from './compareGuard'
import { groupVersions } from './groupVersions'
import type { HistorySelection } from './historyLink'
import { stampOf, timeOf } from './historyFormat'
import { sectionsText } from './inlineChanges/changedSections'
import { VersionCompare } from './VersionCompare'
import { VersionList } from './VersionList'
import type { VersionActions } from './VersionMenu'
import { VersionViewMenu } from './VersionViewMenu'

export interface VersionHistoryPanelProps {
  /** One page of versions, newest first; `cursor` is null for the first page. */
  listVersions: (cursor: string | null, namedOnly?: boolean) => Promise<VersionPage>
  readVersion: (number: number) => Promise<VersionContent>
  /** Renders one version's content the way that kind's viewer renders a document, without comments. */
  renderVersion: (read: VersionContent) => React.ReactNode
  /**
   * Renders a version with what changed since the one before it marked inline. `previous` is the nearest older
   * listed version (null for the oldest). Report how many edits there are through `ctl.onCount` (from an effect, not
   * during render); `ctl.activeChange`
   * is the one the reader stepped to. Without it there is no Show changes option and no count.
   */
  renderChanges?: (
    previous: VersionContent | null,
    current: VersionContent,
    ctl: { activeChange?: number; onCount: (n: number) => void },
  ) => React.ReactNode
  /**
   * Which headings changed between a version and the one before it (empty when unknown). When given, the list says
   * what each version edited; the panel computes it from versions it has read anyway, plus a small background
   * prefetch for the newest ones. Wrappers that cannot draw inline changes leave it out.
   */
  summarizeChanges?: (previous: VersionContent | null, current: VersionContent) => string[]
  /** Leaves history mode (the ← in the top bar, Done, or Escape). */
  onClose: () => void
  /** The document's name, shown in the top bar so it is always clear which document's history this is. */
  documentName: string
  /** What kind of document it is (a chip beside the name); no chip when absent. */
  documentKind?: string
  /** The documents history can switch between; with more than one, the name becomes a dropdown. */
  documents?: { id: string; name: string; kind?: string }[]
  /** Called with the chosen document's id; the owner switches and keeps history open on it. */
  onSwitchDocument?: (id: string) => void
  /** The document's content type; anything that is not text is not diffed in Compare. */
  contentType?: string | null
  /**
   * Offered only to people who may edit; without it no Restore is shown. `run` saves the version as a new
   * one against the hash the page holds; `onDone` runs after the document changed (or a conflict showed it had),
   * so the owner can reload the current document.
   */
  restore?: {
    currentHash: string | null | undefined
    /** The current version's number, for kinds that identify it by number rather than hash (it wins over the hash). */
    currentNumber?: number
    run: (number: number, baseContentHash: string) => Promise<RestoreResult>
    onDone: () => void
  }
  /** Shows the All versions / Named versions filter; `listVersions` must then honour its `namedOnly` argument. */
  namedFilter?: boolean
  /**
   * Offered only to people who may edit; without it no naming UI is shown. Names, renames or clears (empty
   * name) one version and returns it as the server now holds it.
   */
  renameVersion?: (number: number, name: string) => Promise<VersionSummary>
  /**
   * What to open once the list has loaded (from a shared link). Numbers are checked against the list before any
   * version is read; one that does not exist shows a notice and the current version instead.
   */
  initialSelection?: HistorySelection | null
  /** Called when the version or compare on screen changes (null when neither is), so the owner can mirror it in its URL. */
  onSelectionChange?: (selection: HistorySelection | null) => void
  /** Turns a selection into the absolute link to copy; without it no Copy link is shown. */
  linkFor?: (selection: HistorySelection) => string
  /** Called once the initial selection has been acted on (opened, or refused), so the owner stops passing it. */
  onInitialApplied?: () => void
  /** Sizing from the owner (history mode fills the box it is given; the default is its parent's height). */
  className?: string
}

const EARLIER_FAILED = 'Couldn’t load earlier versions'

/** Matches the server's limit, so the dialog can refuse before asking. */
const MAX_VERSION_NAME_LENGTH = 100

/** How many of the newest listed versions get their changed sections worked out in the background. */
const PREFETCH_COUNT = 10

/** Versions bigger than this (or of unknown size) get no changed-sections summary in the background. */
const MAX_SUMMARY_BYTES = 200 * 1024

/** Lets the browser paint between two heavy diffs. */
const yieldToMain = () => new Promise<void>((resolve) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 200 })
  else setTimeout(resolve, 0)
})

/** Settled version texts a panel keeps; older ones are read again if asked for. */
const MAX_SETTLED_READS = 24

/** Version reads kept for the life of the panel: one read per number, a failed read is forgotten so Retry reads again. */
function makeReader(readVersion: (number: number) => Promise<VersionContent>) {
  const pending = new Map<number, Promise<VersionContent>>()
  const settled = new Map<number, VersionContent>()
  let pinned: ReadonlySet<number> = new Set()
  return {
    read(number: number): Promise<VersionContent> {
      let hit = pending.get(number)
      if (!hit) {
        hit = readVersion(number)
        pending.set(number, hit)
        hit.then((r) => {
          if (pending.get(number) !== hit) return
          settled.set(number, r)
          // Keep memory bounded: forget the oldest settled reads. A read still in flight is never in `settled`.
          for (const old of settled.keys()) {
            if (settled.size <= MAX_SETTLED_READS) break
            if (old !== number && !pinned.has(old)) { settled.delete(old); pending.delete(old) }
          }
        }, () => { if (pending.get(number) === hit) pending.delete(number) })
      }
      return hit
    },
    /** The content when it has already arrived, so the screen can draw it without a loading state. */
    peek: (number: number): VersionContent | undefined => settled.get(number),
    /** Reads that must stay (the version on screen and the one it is compared with); eviction skips them. */
    pin(numbers: ReadonlyArray<number | null | undefined>) { pinned = new Set(numbers.filter((n): n is number => n != null)) },
    clear() { pending.clear(); settled.clear() },
  }
}

/**
 * History mode, shared by every kind of versioned document: the kind passes how to list and read versions and
 * how to render one. It takes over the document area: the chosen version (the current one to start with) is
 * drawn read-only at reading width with the list in a right column; on a phone it is full screen with the list
 * in a sheet. The current document is never touched.
 */
export function VersionHistoryPanel({
  listVersions, readVersion, renderVersion, renderChanges, summarizeChanges, onClose, documentName, documentKind, documents,
  onSwitchDocument, contentType, restore, namedFilter, renameVersion,
  initialSelection, onSelectionChange, linkFor, onInitialApplied, className,
}: VersionHistoryPanelProps) {
  const isDesktop = useIsDesktop()
  const [versions, setVersions] = useState<VersionSummary[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Which list a failed (or fruitless) page load belongs to, so one list's failure never reads as the other's.
  const [moreFailed, setMoreFailed] = useState<'full' | 'named' | null>(null)
  const [viewing, setViewing] = useState<
    { number: number; state: 'loading' | 'error' | 'ready'; read?: VersionContent; message?: string } | null
  >(null)
  const [comparing, setComparing] = useState<{ from: number; to: number } | null>(null)
  // "Compare two": the list is picking the older version, then the newer (`from` is null until the first click).
  const [picking, setPicking] = useState<{ from: number | null } | null>(null)
  const [layout, setLayout] = useState<DiffLayout>('side-by-side')
  const [roomForTwo, setRoomForTwo] = useState(true)
  const [notice, setNotice] = useState<string | null>(null)
  const initialApplied = useRef(!initialSelection)
  // The state twin of `initialApplied`: the default selection waits for it, so it never races a link's selection.
  const [ready, setReady] = useState(!initialSelection)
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
  const [showChanges, setShowChanges] = useState(true)
  // The single version's view is a per-browser choice; a compare has its own, so neither changes the other.
  const [view, setView] = useState<'rendered' | 'source'>('rendered')
  const [compareView, setCompareView] = useState<'rendered' | 'source'>('rendered')
  const [pickNote, setPickNote] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  // The renderer's count, tagged with the version it was reported for: a count never outlives its version.
  const [counted, setCounted] = useState<{ key: string; count: number } | null>(null)
  const [activeChange, setActiveChange] = useState<number | undefined>()
  // The previous version failed to read, so the selected one is shown plain (keyed by number; cleared on every select).
  const [previousFailed, setPreviousFailed] = useState<number | null>(null)
  // The last version drawn with everything it needs; it stays on screen, dimmed, while the next one loads.
  const [lastShown, setLastShown] = useState<
    { number: number; read: VersionContent; previousNumber: number | null; previous: VersionContent | null } | null
  >(null)
  const [, bump] = useReducer((n: number) => n + 1, 0)
  // Each version is read once per panel: reads are shared (Compare, previous-version and select all go through it).
  const reader = useMemo(() => makeReader(readVersion), [readVersion])
  const sentinel = useRef<HTMLDivElement>(null)
  const inFlight = useRef(false)
  const root = useRef<HTMLElement>(null)

  // Read after mount so the server and first client render agree.
  useEffect(() => { setShowChanges(readShowChanges()); setLayout(readDiffLayout()); setView(readViewMode()) }, [])
  function chooseViewMode(next: 'rendered' | 'source') {
    setView(next)
    saveViewMode(next)
  }
  function chooseShowChanges(on: boolean) {
    setShowChanges(on)
    saveShowChanges(on)
  }
  function chooseLayout(next: DiffLayout) {
    setLayout(next)
    saveDiffLayout(next)
  }

  const pickingRef = useRef(false)
  useEffect(() => { pickingRef.current = picking !== null }, [picking])
  const dialogOpen = confirming !== null || conflict || naming !== null || sheetOpen
  // Focus moves into history mode when it opens; Escape leaves it (the owner returns focus to its button).
  useEffect(() => { root.current?.focus() }, [])
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented || dialogOpen) return
      // Escape in a comment box, editor or popup belongs to it; closing here could drop a draft.
      const target = e.target as HTMLElement | null
      if (target?.closest?.('textarea,input,[contenteditable="true"],[role="menu"]')) return
      if (pickingRef.current) { setPicking(null); return }
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, dialogOpen])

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

  // The "Named versions" list is its own query (filtered in SQL, before paging); the full list stays loaded for Compare.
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
  const moreError = moreFailed === (namedOnly ? 'named' : 'full')

  const fetchMore = useCallback((onNamed: boolean) => {
    const cursor = onNamed ? named?.nextCursor : nextCursor
    if (!cursor || inFlight.current) return
    inFlight.current = true
    setLoadingMore(true)
    setMoreFailed(null)
    const failed = onNamed ? 'named' : 'full'
    const request = onNamed ? listVersions(cursor, true) : listVersions(cursor)
    request
      .then((page) => {
        // A page with no rows and the same cursor would be asked for again forever: treat it as a failed load.
        if (page.versions.length === 0 && (page.nextCursor ?? null) === cursor) { setMoreFailed(failed); return }
        if (onNamed) {
          setNamed((n) => n && { versions: [...n.versions, ...page.versions], nextCursor: page.nextCursor ?? null })
        } else {
          setVersions((all) => [...all, ...page.versions])
          setNextCursor(page.nextCursor ?? null)
        }
      })
      .catch(() => setMoreFailed(failed))
      .finally(() => { inFlight.current = false; setLoadingMore(false) })
  }, [listVersions, nextCursor, named])
  const loadMore = useCallback(() => fetchMore(namedOnly), [fetchMore, namedOnly])

  useEffect(() => {
    const el = sentinel.current
    if (!el || !shownCursor || moreError || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((hits) => { if (hits.some((h) => h.isIntersecting)) loadMore() })
    observer.observe(el)
    return () => observer.disconnect()
  }, [shownCursor, moreError, loadMore, shown.length, isDesktop, sheetOpen])

  const select = useCallback((number: number) => {
    setComparing(null)
    setPicking(null)
    setActiveChange(undefined)
    setPreviousFailed(null)
    const cached = reader.peek(number)
    if (cached) {
      setFailedReads((s) => { if (!s.has(number)) return s; const n = new Set(s); n.delete(number); return n })
      setViewing({ number, state: 'ready', read: cached })
      return
    }
    setViewing({ number, state: 'loading' })
    reader.read(number)
      .then((read) => {
        setFailedReads((s) => { const n = new Set(s); n.delete(number); return n })
        setViewing((v) => (v?.number === number ? { number, state: 'ready', read } : v))
      })
      .catch((err) => {
        setFailedReads((s) => new Set(s).add(number))
        setLastShown(null) // after an error the content is replaced, and a Retry starts from a skeleton
        setViewing((v) => (v?.number === number
        ? {
          number, state: 'error',
          message: (err as { status?: number }).status === 404
            ? `Version ${number} not found.` : apiErrorMessage(err, 'Couldn’t load this version.'),
        } : v))
      })
  }, [reader])

  // The current version is the one whose content is the document's. A save of empty text records no version, so the
  // newest listed one can be older than the document: then none is current. Without a hash to compare (a read-only
  // viewer, or a list that carries none) the newest listed version stands in.
  const currentNumber = (() => {
    const newest = versions[0]?.number ?? latestNumber
    if (restore?.currentNumber != null) return restore.currentNumber
    if (!restore?.currentHash || !versions.some((v) => v.contentHash)) return newest
    return versions.find((v) => v.contentHash === restore.currentHash)?.number
  })()
  // Compare with current: the document's own text is not a version when none matches, so the newest listed one is used.
  // shortcut: that is the closest saved text, not the document itself; compare the live text once it can be read here.
  const compareBase = currentNumber ?? latestNumber

  // The pair is always shown older to newer, however it was asked for.
  function startCompare(a: number, b: number, mode: 'source' | 'rendered' = renderChanges ? 'rendered' : 'source') {
    setNotice(null)
    setSheetOpen(false)
    setPicking(null)
    setActiveChange(undefined)
    setCompareView(mode)
    setComparing({ from: Math.min(a, b), to: Math.max(a, b) })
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
      select(initialSelection.number)
    } else {
      startCompare(initialSelection.from, initialSelection.to, initialSelection.view)
    }
    setReady(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, error, latestNumber, initialSelection])

  // With nothing chosen, the current version is on screen (also after a restore or a reload, which clear the choice).
  useEffect(() => {
    if (!ready || loading || error || latestNumber === undefined || viewing || comparing) return
    select(latestNumber)
  }, [ready, loading, error, latestNumber, viewing, comparing, select])

  // A version inside a folded group opens its group, so the highlighted row is never hidden.
  const selectedNumber = comparing ? comparing.to : viewing?.number ?? null
  useEffect(() => {
    if (selectedNumber === null) return
    const group = groupVersions(shown).find((e) => e.kind === 'group' && e.versions.some((x) => x.number === selectedNumber))
    if (group?.kind === 'group') setOpen((s) => (s.has(group.versions[0]!.number) ? s : new Set(s).add(group.versions[0]!.number)))
  }, [selectedNumber, shown])

  // Rendered compare needs the host's inline-changes renderer; without it the pair is a source diff.
  const inlineAvailable = !!renderChanges
  const compareMode: 'rendered' | 'source' = inlineAvailable ? compareView : 'source'
  const selection: HistorySelection | null = comparing
    ? { kind: 'compare', from: comparing.from, to: comparing.to, view: compareMode }
    : viewing ? { kind: 'version', number: viewing.number } : null
  const selectionKey = selection ? JSON.stringify(selection) : ''
  const onSelection = useRef(onSelectionChange)
  useEffect(() => { onSelection.current = onSelectionChange })
  useEffect(() => {
    if (!initialApplied.current) return
    onSelection.current?.(selectionKey ? JSON.parse(selectionKey) : null)
  }, [selectionKey])

  function copyLink(target: HistorySelection | null) {
    if (!target || !linkFor) return
    const failed = () => toastError('Couldn’t copy the link')
    // navigator.clipboard is missing on non-secure pages, and writeText can throw before it returns a promise.
    try {
      const write = navigator.clipboard?.writeText(linkFor(target))
      if (!write) { failed(); return }
      write.then(() => toastSuccess('Link copied')).catch(failed)
    } catch {
      failed()
    }
  }

  async function confirmRestore() {
    if (!restore || confirming === null) return
    const number = confirming
    setRestoring(true)
    setRestoreError(null)
    try {
      const result = await restore.run(number, restore.currentHash ?? '')
      setConfirming(null)
      setViewing(null)
      setLastShown(null)
      if (result.alreadyCurrent) {
        setAlreadyCurrent(true)
        return
      }
      setAlreadyCurrent(false)
      toastSuccess(`Restored version ${number} as version ${result.version?.number ?? ''}`.trim())
      reader.clear()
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
    reader.clear()
    setViewing(null)
    setLastShown(null)
    setComparing(null)
    loadFirst()
    restore?.onDone()
  }

  const summaries = [...versions, ...(named?.versions ?? [])]
  const unreadable = (number: number) => failedReads.has(number)
    || summaries.some((x) => x.number === number && !!x.unavailableReason)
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

  const actions: VersionActions = {
    currentNumber,
    compareBase,
    canCompareWithCurrent: (v) => v.number !== compareBase || summaries.some((x) => x.number < v.number && !x.unavailableReason),
    canRestore: (v) => !unreadable(v.number),
    restore: restore ? (v) => setConfirming(v.number) : undefined,
    compareWithCurrent: (v) => {
      if (compareBase == null) return
      // When no version is the document's, the newest listed one stands in; compared with itself it would show nothing.
      const older = v.number === compareBase ? summaries.find((x) => x.number < v.number && !x.unavailableReason) : undefined
      if (older) startCompare(older.number, v.number)
      else startCompare(v.number, compareBase)
    },
    rename: renameVersion ? startNaming : undefined,
    copyLink: linkFor ? (v) => copyLink({ kind: 'version', number: v.number }) : undefined,
  }

  // ── The version on screen ──────────────────────────────────────────────────────────────────────────
  const summaryOf = (n: number) => summaries.find((x) => x.number === n)
  const selectedSummary = viewing ? summaryOf(viewing.number) ?? viewing.read?.version : undefined
  const selectedIsCurrent = viewing?.number === currentNumber
  const canRestoreSelected = !!restore && viewing?.state === 'ready' && !selectedIsCurrent && !unreadable(viewing.number)

  // The nearest older LISTED version. When the loaded pages hold none but more pages exist, the next page is loaded
  // first: the number just below may be a hidden (empty) version, so it is never guessed.
  const olderListed = viewing ? versions.find((x) => x.number < viewing.number && !x.unavailableReason) : undefined
  const previousNumber = olderListed?.number ?? null
  const previousStatus: 'known' | 'none' | 'pending' | 'unknown' = !viewing ? 'none'
    : olderListed ? 'known' : !nextCursor ? 'none' : moreFailed === 'full' ? 'unknown' : 'pending'
  useEffect(() => {
    if (previousStatus === 'pending' && !loadingMore) fetchMore(false)
  }, [previousStatus, loadingMore, fetchMore, versions.length])
  const inlineChanges = !!renderChanges && showChanges && view === 'rendered'
  const viewingNumber = viewing?.number
  const compareFrom = comparing?.from
  const compareTo = comparing?.to
  useEffect(() => {
    reader.pin([viewingNumber, previousNumber, compareFrom, compareTo])
  }, [reader, viewingNumber, previousNumber, compareFrom, compareTo])

  // Starts with the selected read, not after it; both come from the shared cache.
  useEffect(() => {
    if (!inlineChanges || viewingNumber === undefined || previousNumber === null || reader.peek(previousNumber)) return
    let live = true
    reader.read(previousNumber)
      .then(() => live && bump())
      .catch(() => live && setPreviousFailed(previousNumber))
    return () => { live = false }
  }, [inlineChanges, viewingNumber, previousNumber, reader])

  // A compare of two shows in the same highlighted view; both reads come from the shared cache.
  const compareKey = comparing ? `${comparing.from}..${comparing.to}` : null
  const compareRendered = !!comparing && compareMode === 'rendered'
  const [pairAttempt, setPairAttempt] = useState(0)
  const [pair, setPair] = useState<{ key: string; from?: VersionContent; to?: VersionContent; error?: string } | null>(null)
  useEffect(() => {
    if (compareFrom === undefined || compareTo === undefined || !compareRendered) return
    let live = true
    const key = `${compareFrom}..${compareTo}`
    Promise.all([reader.read(compareFrom), reader.read(compareTo)])
      .then(([from, to]) => live && setPair({ key, from, to }))
      .catch((err) => live && setPair({ key, error: apiErrorMessage(err, 'Couldn’t load these versions.') }))
    return () => { live = false }
  }, [reader, compareFrom, compareTo, compareRendered, pairAttempt])
  const comparedPair = pair && pair.key === compareKey ? pair : null

  const countKey = compareKey ?? String(viewingNumber)
  const changeCount = counted && counted.key === countKey ? counted.count : null
  const onCount = useCallback((count: number) => {
    setCounted((c) => (c && c.key === countKey && c.count === count ? c : { key: countKey, count }))
  }, [countKey])
  function step(delta: number) {
    if (changeCount === null || changeCount <= 0) return
    setActiveChange((a) => (a === undefined ? (delta > 0 ? 0 : changeCount - 1) : (a + delta + changeCount) % changeCount))
  }

  const previousRead = previousNumber !== null ? reader.peek(previousNumber) : undefined
  const viewingRead = viewing?.state === 'ready' ? viewing.read : undefined
  const pairReady = !!viewingRead && previousStatus !== 'pending' && (
    !inlineChanges || previousNumber === null || !!previousRead || previousFailed === previousNumber)
  useEffect(() => {
    if (!pairReady || !viewing || !viewingRead) return
    const previous = previousRead ?? null
    setLastShown((s) => (s && s.number === viewing.number && s.read === viewingRead
      && s.previousNumber === previousNumber && s.previous === previous
      ? s : { number: viewing.number, read: viewingRead, previousNumber, previous }))
  }, [pairReady, viewing, viewingRead, previousNumber, previousRead])
  const stale = !!viewing && viewing.state !== 'error' && !pairReady && !!lastShown
  const noCount = useCallback(() => {}, [])

  // ── What each version changed (the list's second line) ─────────────────────────────────────────────
  // Kept apart from the read cache, so evicting a read never loses a summary. Computed from reads the panel already
  // holds, and for the newest few in the background (two reads at a time, never blocking, failures leave none).
  const sectionMap = useRef(new Map<number, string[]>())
  const [, bumpSections] = useReducer((n: number) => n + 1, 0)
  const summarizer = useRef(summarizeChanges)
  useEffect(() => { summarizer.current = summarizeChanges })
  const canSummarize = !!summarizeChanges
  const sizeOf = (number: number, read: VersionContent | undefined) =>
    versions.find((x) => x.number === number)?.sizeBytes ?? (read ? read.content.length : undefined)
  // Numbers the background prefetch has asked for, once each: a failed read is never asked for again, and a
  // new selection only queues numbers not yet tried.
  const tried = useRef(new Set<number>())
  const summarize = useCallback((number: number, strictSize: boolean) => {
    const run = summarizer.current
    if (!run || sectionMap.current.has(number)) return
    const before = versions.find((x) => x.number < number && !x.unavailableReason)
    if (!before) return
    const cur = reader.peek(number)
    const prev = reader.peek(before.number)
    if (!cur || !prev) return
    // The prefetch trusts only sizes the list reported; the viewed pair may fall back to the text it holds.
    const sizes = strictSize
      ? [versions.find((x) => x.number === number)?.sizeBytes, before.sizeBytes]
      : [sizeOf(number, cur), sizeOf(before.number, prev)]
    if (sizes.some((n) => n == null || n > MAX_SUMMARY_BYTES)) return
    try {
      sectionMap.current.set(number, run(prev, cur))
      bumpSections()
    } catch { /* no summary for this one */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versions, reader])
  useEffect(() => {
    if (!pairReady || viewingNumber === undefined) return
    let live = true
    void yieldToMain().then(() => { if (live) summarize(viewingNumber, false) })
    return () => { live = false }
  }, [pairReady, viewingNumber, summarize])

  const prefetchable = pairReady && !loading && !error
  useEffect(() => {
    if (!canSummarize || !prefetchable) return
    const small = (n: VersionSummary | undefined) => !!n && n.sizeBytes != null && n.sizeBytes <= MAX_SUMMARY_BYTES
    const targets = versions.filter((x) => !x.unavailableReason).slice(0, PREFETCH_COUNT).filter((t) => {
      const before = versions.find((x) => x.number < t.number && !x.unavailableReason)
      return !sectionMap.current.has(t.number) && small(t) && small(before)
    })
    const queue: number[] = []
    for (const t of targets) {
      const before = versions.find((x) => x.number < t.number && !x.unavailableReason)!
      for (const n of [t.number, before.number]) if (!queue.includes(n) && !tried.current.has(n) && !reader.peek(n)) queue.push(n)
    }
    let live = true
    async function summarizeReady() {
      for (const t of targets) {
        if (!live) return
        const before = versions.find((x) => x.number < t.number && !x.unavailableReason)
        if (sectionMap.current.has(t.number) || !reader.peek(t.number) || !before || !reader.peek(before.number)) continue
        await yieldToMain()
        if (live) summarize(t.number, true)
      }
    }
    async function worker() {
      for (let n = queue.shift(); live && n !== undefined; n = queue.shift()) {
        tried.current.add(n)
        await reader.read(n).catch(() => undefined)
        await summarizeReady()
      }
    }
    void summarizeReady().then(() => Promise.all([worker(), worker()]))
    return () => { live = false }
  }, [canSummarize, prefetchable, versions, reader, summarize])

  const sectionsFor = (vs: VersionSummary[]): string | undefined => {
    if (!canSummarize) return undefined
    const union: string[] = []
    for (const v of vs) for (const h of sectionMap.current.get(v.number) ?? []) if (!union.includes(h)) union.push(h)
    return sectionsText(union)
  }

  const loadingSkeleton = (label: string) => (
    <div className="space-y-3" aria-busy="true" aria-label={label}>
      <Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" />
    </div>
  )

  // Phones always draw the source diff inline; desktops use the saved choice (the compare area may still force inline).
  const diffLayout: DiffLayout = isDesktop ? layout : 'inline'
  const shownLayout: DiffLayout = diffLayout === 'side-by-side' && !roomForTwo ? 'inline' : diffLayout

  const documentBody = (() => {
    if (comparing) {
      if (compareMode === 'source') {
        return (
          <VersionCompare key={compareKey!} versions={versions} hideControls
            initialFrom={comparing.from} initialTo={comparing.to} readVersion={reader.read}
            contentType={contentType} onOpenVersion={select} layout={diffLayout} onRoomChange={setRoomForTwo} />
        )
      }
      if (!comparedPair) return loadingSkeleton('Loading versions')
      if (comparedPair.error || !comparedPair.from || !comparedPair.to) {
        return (
          <Alert variant="warning">
            <div className="flex items-center justify-between gap-3">
              <span>{comparedPair.error}</span>
              <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setPairAttempt((n) => n + 1)}>Retry</Button>
            </div>
          </Alert>
        )
      }
      return showChanges && renderChanges
        ? renderChanges(comparedPair.from, comparedPair.to, { activeChange, onCount })
        : renderVersion(comparedPair.to)
    }
    if (!viewing) return null
    if (viewing.state === 'error' || (viewing.state === 'ready' && !viewing.read)) {
      return (
        <Alert variant="warning">
          <div className="flex items-center justify-between gap-3">
            <span>{viewing.message}</span>
            <Button variant="link" size="sm" className="h-auto p-0" onClick={() => select(viewing.number)}>Retry</Button>
          </div>
        </Alert>
      )
    }
    if (!pairReady || !viewing.read) {
      if (!lastShown) return loadingSkeleton('Loading version')
      // The version before this one stays on screen, with its changes, until the new pair has arrived.
      return (
        <div className="opacity-60 transition-opacity" data-testid="stale-version">
          {renderChanges && showChanges && lastShown.previous
            ? renderChanges(lastShown.previous, lastShown.read, { onCount: noCount })
            : renderVersion(lastShown.read)}
        </div>
      )
    }
    if (previousStatus === 'unknown') {
      return (
        <>
          <p className="mb-3 text-sm text-foreground-subtle">{EARLIER_FAILED}</p>
          {renderVersion(viewing.read)}
        </>
      )
    }
    if (view === 'source') {
      return previousNumber === null ? (
        <p className="text-sm text-foreground-subtle">This is the first version, so there is nothing to compare it with.</p>
      ) : (
        <VersionCompare key={`${previousNumber}..${viewing.number}`} versions={versions} hideControls
          initialFrom={previousNumber} initialTo={viewing.number} readVersion={reader.read}
          contentType={contentType} onOpenVersion={select} layout={diffLayout} onRoomChange={setRoomForTwo} />
      )
    }
    if (renderChanges && showChanges) {
      if (previousNumber === null) return renderChanges(null, viewing.read, { activeChange, onCount })
      if (previousRead) return renderChanges(previousRead, viewing.read, { activeChange, onCount })
    }
    return renderVersion(viewing.read)
  })()

  // ── Pieces of the screen ───────────────────────────────────────────────────────────────────────────
  const switchable = !!documents && documents.length > 1 && !!onSwitchDocument
  const nameButton = switchable ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`${documentName}, switch document`}
          className="inline-flex min-w-0 items-center gap-1 rounded text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11">
          <span className="truncate">{documentName}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-[20rem]">
        {documents.map((d) => (
          <DropdownMenuItem key={d.id} className="max-md:min-h-11 cursor-pointer justify-between gap-3"
            onSelect={() => { if (d.name !== documentName) onSwitchDocument(d.id) }}>
            <span className="truncate">{d.name}</span>
            {d.kind && <span className="shrink-0 text-xs text-foreground-subtle">{d.kind}</span>}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : <span className="truncate">{documentName}</span>

  const back = (
    <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0 max-md:h-11 max-md:w-11"
      aria-label={comparing ? 'Back to version' : 'Exit history'}
      onClick={comparing ? () => setComparing(null) : onClose}>
      <ArrowLeft className="h-4 w-4" />
    </Button>
  )

  const topBar = (
    <header className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2 max-md:py-1">
      {back}
      {documentKind && <Badge variant="outline" className="shrink-0">{documentKind}</Badge>}
      <h2 className="flex min-w-0 items-center text-base font-semibold text-foreground">{nameButton}</h2>
      <span className="hidden shrink-0 text-sm text-foreground-subtle md:inline">Version history</span>
      <span className="flex-1" />
      {isDesktop && linkFor && selection && (
        <Button size="sm" variant="outline" onClick={() => copyLink(selection)}
          aria-label={comparing ? 'Copy link to this compare' : 'Copy link to this version'}>
          <Link2 className="h-3.5 w-3.5 mr-1" />Copy link
        </Button>
      )}
      <Button size="sm" className="max-md:min-h-11" onClick={onClose}>Done</Button>
    </header>
  )

  // The change bar: which version (or pair) is on screen and what changed, with the controls that act on the page.
  const showBar = comparing
    ? true
    : !!viewing && viewing.state !== 'error' && (pairReady || stale)
  const previousReady = previousNumber !== null && !!reader.peek(previousNumber)
  const editsText = (n: number) => `${n} ${n === 1 ? 'edit' : 'edits'}`
  const barInline = comparing ? compareRendered && showChanges : inlineChanges
  const canStep = barInline && !(!comparing && previousNumber === null) && changeCount !== null && changeCount >= 0

  const barSummary = comparing ? undefined : stale && lastShown ? summaryOf(lastShown.number) ?? lastShown.read.version : selectedSummary
  const fromSummary = comparing ? summaryOf(comparing.from) : undefined
  const toSummary = comparing ? summaryOf(comparing.to) : undefined
  const sinceSummary = previousNumber !== null ? summaryOf(previousNumber) : undefined
  const since = sinceSummary ? timeOf(sinceSummary.createdAt) : previousNumber !== null ? `v${previousNumber}` : ''

  // Two saves in the same minute: the times can't tell them apart, so line 1 names the versions instead (and line 2 doesn't repeat them).
  const sameMinute = !!fromSummary && !!toSummary && timeOf(fromSummary.createdAt) === timeOf(toSummary.createdAt)
  const barLine1 = comparing ? (
    <span>
      {sameMinute && toSummary
        ? `Comparing v${comparing.from} → v${comparing.to} · ${timeOf(toSummary.createdAt)}`
        : `Comparing ${fromSummary ? timeOf(fromSummary.createdAt) : `v${comparing.from}`} → ${toSummary ? timeOf(toSummary.createdAt) : `v${comparing.to}`}`}
    </span>
  ) : barSummary ? (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="truncate">{stampOf(barSummary.createdAt)} · {barSummary.author.label}</span>
      {barSummary.name && <Badge variant="outline" className="min-w-0 truncate" title={barSummary.name}>{barSummary.name}</Badge>}
    </span>
  ) : null

  const compareEdits = barInline && changeCount !== null && changeCount > 0 ? editsText(changeCount) : ''
  const compareLine2 = comparing
    ? (sameMinute ? compareEdits : `v${comparing.from} → v${comparing.to}${compareEdits ? ` · ${compareEdits}` : ''}`)
    : null
  const sinceLine = (() => {
    if (previousStatus === 'unknown') return EARLIER_FAILED
    if (previousNumber === null) return 'First version'
    if (inlineChanges && previousReady && changeCount === 0) return `No changes since ${since}`
    if (inlineChanges && previousReady && changeCount !== null && changeCount > 0) return `${editsText(changeCount)} since ${since}`
    return `Changes since ${since}`
  })()
  const barLine2 = comparing ? compareLine2 : stale && viewing ? (
    <span role="status">Loading v{viewing.number}…</span>
  ) : viewing ? (
    <>
      v{viewing.number} · {sinceLine}
      {previousStatus === 'unknown' && (
        <> <Button variant="link" size="sm" className="h-auto p-0" onClick={() => fetchMore(false)}>Retry</Button></>
      )}
    </>
  ) : null

  const stepButtons = canStep && (
    <span className="flex items-center">
      <Button variant="ghost" size="icon" className="h-8 w-8 max-md:h-11 max-md:w-11" aria-label="Previous change"
        disabled={!changeCount} onClick={() => step(-1)}><ArrowUp className="h-4 w-4" /></Button>
      <Button variant="ghost" size="icon" className="h-8 w-8 max-md:h-11 max-md:w-11" aria-label="Next change"
        disabled={!changeCount} onClick={() => step(1)}><ArrowDown className="h-4 w-4" /></Button>
    </span>
  )

  const canSource = comparing ? true : previousNumber !== null && previousStatus !== 'unknown'
  const viewMenu = (
    <VersionViewMenu
      view={comparing ? compareMode : view} onView={comparing ? setCompareView : chooseViewMode} canSource={canSource}
      showLayout={isDesktop} layout={shownLayout} onLayout={chooseLayout} roomForTwo={roomForTwo}
      highlight={renderChanges ? { on: showChanges, onChange: chooseShowChanges } : undefined} />
  )

  const restoreButton = canRestoreSelected && viewing && !comparing ? (
    <Button size="sm" variant="outline" className="max-md:min-h-11" aria-label="Restore this version"
      onClick={() => setConfirming(viewing.number)}>Restore</Button>
  ) : null

  const changeBar = showBar && (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-2 md:px-8">
      <div className={cn('min-w-0 flex-1', stale && 'opacity-60')}>
        <div className="text-sm font-semibold text-foreground">{barLine1}</div>
        <div className="text-xs text-foreground-subtle">{barLine2}</div>
      </div>
      {isDesktop && stepButtons}
      {viewMenu}
      {isDesktop && !comparing && viewing && (
        selectedIsCurrent ? <span className="text-sm text-foreground-subtle">Current version</span> : restoreButton
      )}
    </div>
  )

  const phoneBar = !isDesktop && (
    <div className="flex shrink-0 items-center gap-1 border-t border-border bg-background px-2 pb-safe">
      {stepButtons || (
        <span className="flex items-center">
          <Button variant="ghost" size="icon" className="max-md:h-11 max-md:w-11" aria-label="Previous change" disabled><ArrowUp className="h-4 w-4" /></Button>
          <Button variant="ghost" size="icon" className="max-md:h-11 max-md:w-11" aria-label="Next change" disabled><ArrowDown className="h-4 w-4" /></Button>
        </span>
      )}
      <Button variant="ghost" className="min-h-11 flex-1" onClick={() => setSheetOpen(true)}>Versions</Button>
      {restoreButton}
    </div>
  )

  const wideDocument = contentType?.split(';')[0]!.trim().toLowerCase() === 'text/html'
  const documentArea = (
    <div className="min-w-0 flex-1 overflow-y-auto">
      <div aria-busy={stale || undefined}
        className={cn('px-4 py-6 md:px-8', (comparing && compareMode === 'source') || wideDocument ? '' : 'mx-auto max-w-[48rem]')}>
        {alreadyCurrent && (
          <Alert variant="info" className="mb-3">That version is the same as the current document, so nothing changed.</Alert>
        )}
        {restoreError && <Alert variant="warning" className="mb-3">{restoreError}</Alert>}
        {notice && <Alert variant="warning" className="mb-3">{notice} Showing the current version.</Alert>}
        {documentBody}
      </div>
    </div>
  )

  const filter = namedFilter && (
    <Select aria-label="Show versions" value={namedOnly ? 'named' : 'all'}
      onChange={(e) => { setNamedOnly(e.target.value === 'named') }}>
      <option value="all">All versions</option>
      <option value="named">Named versions</option>
    </Select>
  )

  const marks = new Map<number, 'From' | 'To'>()
  if (picking?.from != null) marks.set(picking.from, 'From')
  if (comparing) { marks.set(comparing.from, 'From'); marks.set(comparing.to, 'To') }

  // Compare two: the first click is the older version, the second the newer; then the pair opens.
  const pick = (n: number) => {
    setNotice(null)
    if (picking) {
      if (picking.from === null) setPicking({ from: n })
      else if (picking.from === n) setPickNote(true)
      else { setPickNote(false); startCompare(picking.from, n) }
      return
    }
    select(n)
    setSheetOpen(false)
  }

  const compareTwo = picking ? (
    <div className="space-y-1.5">
      <p role="status" className="text-xs text-foreground-subtle">Pick the older version, then the newer</p>
      {pickNote && <p className="text-xs text-foreground-subtle">Pick a different version</p>}
      <Button size="sm" variant="outline" className="max-md:min-h-11" onClick={() => { setPicking(null); setPickNote(false) }}>Cancel</Button>
    </div>
  ) : (
    <Button size="sm" variant="outline" className="max-md:min-h-11" disabled={versions.length < 2}
      onClick={() => { setPickNote(false); setPicking({ from: null }) }}>Compare two</Button>
  )

  const listBody = (
    <>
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
      {!loading && !error && shown.length > 0 && (
        <VersionList entries={entries} selected={selectedNumber} currentNumber={currentNumber} expanded={open}
          onToggleGroup={(n) => setOpen((s) => { const next = new Set(s); if (!next.delete(n)) next.add(n); return next })}
          onSelect={pick} actions={actions} marks={marks} picking={!!picking} sectionsText={sectionsFor} />
      )}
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
    </>
  )

  const nextNumber = (latestNumber ?? 0) + 1
  const between = confirming !== null && confirming + 1 < nextNumber
    ? ` Versions ${confirming + 1}${confirming + 2 < nextNumber ? `–${nextNumber - 1}` : ''} stay in history.`
    : ''

  const dialogs = (
    <>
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
    </>
  )

  return (
    <section
      ref={root}
      tabIndex={-1}
      aria-label="Document history"
      // z-35: above the navbar (z-30), below dialogs and their backdrops (z-40/50), so a restore confirm dims it.
      className={cn(
        'flex min-w-0 flex-col bg-background outline-none',
        isDesktop ? 'h-full min-h-0 overflow-hidden rounded-lg border border-border' : 'fixed inset-0 z-[35] pt-safe',
        className,
      )}
    >
      {dialogs}
      {topBar}
      {changeBar}
      {comparing && compareMode === 'rendered' && !showChanges && (
        <p className="shrink-0 border-b border-border px-4 py-1.5 text-xs text-foreground-subtle md:px-8">
          Highlights are off — showing the newer version
        </p>
      )}
      <div className="flex min-h-0 flex-1">
        {documentArea}
        {isDesktop && (
          <aside aria-label="Version history" className="flex w-[280px] shrink-0 flex-col border-l border-border">
            <div className="shrink-0 space-y-2 px-4 pt-4 pb-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">Versions</h3>
                {!picking && compareTwo}
              </div>
              {picking && compareTwo}
              {filter}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto" aria-label="Versions, newest first">{listBody}</div>
          </aside>
        )}
      </div>
      {phoneBar}
      {!isDesktop && (
        <Sheet open={sheetOpen} onOpenChange={setSheetOpen} side="bottom" title="Versions" showClose>
          <div className="space-y-3">
            {compareTwo}
            {filter}
            <div className="-mx-4">{listBody}</div>
          </div>
        </Sheet>
      )}
    </section>
  )
}
