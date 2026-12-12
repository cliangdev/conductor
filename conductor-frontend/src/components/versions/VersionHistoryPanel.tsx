'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight, Clock, Eye, X } from 'lucide-react'
import { apiErrorMessage } from '@/lib/api'
import type { VersionContent, VersionPage, VersionSummary } from '@/lib/document-versions-api'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { HistoryListSkeleton } from '@/components/ui/history-list-skeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { groupVersions } from './groupVersions'

export interface VersionHistoryPanelProps {
  /** One page of versions, newest first; `cursor` is null for the first page. */
  listVersions: (cursor: string | null) => Promise<VersionPage>
  readVersion: (number: number) => Promise<VersionContent>
  /** Renders one version's content the way that kind's viewer renders a document, without comments. */
  renderVersion: (read: VersionContent) => React.ReactNode
  onClose: () => void
  /** The current document; replaced by the chosen version while one is being viewed. */
  children: React.ReactNode
}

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
  listVersions, readVersion, renderVersion, onClose, children,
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
  const [open, setOpen] = useState<Set<number>>(new Set())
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
    listVersions(null)
      .then((page) => { setVersions(page.versions); setNextCursor(page.nextCursor ?? null) })
      .catch((err) => setError(apiErrorMessage(err, 'Couldn’t load the history.')))
      .finally(() => setLoading(false))
  }, [listVersions])

  useEffect(loadFirst, [loadFirst])

  const loadMore = useCallback(() => {
    if (!nextCursor || inFlight.current) return
    inFlight.current = true
    setLoadingMore(true)
    setMoreError(false)
    listVersions(nextCursor)
      .then((page) => { setVersions((all) => [...all, ...page.versions]); setNextCursor(page.nextCursor ?? null) })
      .catch(() => setMoreError(true))
      .finally(() => { inFlight.current = false; setLoadingMore(false) })
  }, [listVersions, nextCursor])

  useEffect(() => {
    const el = sentinel.current
    if (!el || !nextCursor || moreError || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((hits) => { if (hits.some((h) => h.isIntersecting)) loadMore() })
    observer.observe(el)
    return () => observer.disconnect()
  }, [nextCursor, moreError, loadMore, versions.length])

  const view = useCallback((number: number) => {
    setViewing({ number, state: 'loading' })
    readVersion(number)
      .then((read) => setViewing((v) => (v?.number === number ? { number, state: 'ready', read } : v)))
      .catch((err) => setViewing((v) => (v?.number === number
        ? { number, state: 'error', message: apiErrorMessage(err, 'Couldn’t load this version.') } : v)))
  }, [readVersion])

  const currentNumber = versions[0]?.number
  const entries = groupVersions(versions)

  function row(v: VersionSummary) {
    const size = sizeOf(v.sizeBytes)
    return (
      <div key={v.number} className="px-3 py-2 border-b border-border last:border-0">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-bold text-foreground">v{v.number}</span>
          {v.number === currentNumber && <Badge variant="status-done">Current</Badge>}
          {v.name && <Badge variant="outline">{v.name}</Badge>}
        </div>
        <p className="text-[11px] text-foreground-subtle mt-0.5">
          {[v.author.label, timeOf(v.createdAt), size].filter(Boolean).join(' · ')}
        </p>
        <Button size="sm" variant="outline" className="mt-1.5 h-7 px-2 text-xs" onClick={() => view(v.number)}
          aria-label={`View version ${v.number}`}>
          <Eye className="h-3.5 w-3.5 mr-1" />View
        </Button>
      </div>
    )
  }

  const left = viewing ? (
    <div className="flex flex-col min-w-0 flex-1">
      <Alert variant="warning" className="mb-3 items-center">
        <div className="flex flex-1 items-center justify-between gap-3">
          <span>Viewing version {viewing.number}, not current</span>
          <Button size="sm" variant="outline" onClick={() => setViewing(null)}>Back to current</Button>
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
    <div className="min-w-0 flex-1">{children}</div>
  )

  return (
    <div className="flex items-start gap-4 min-w-0">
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
          {!loading && !error && versions.length <= 1 && (
            <EmptyState icon={Clock} title="No earlier versions"
              description="Earlier saves of this document will appear here." className="py-8" />
          )}
          {!loading && !error && versions.length > 0 && entries.map((entry) => {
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
          {nextCursor && !error && (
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
