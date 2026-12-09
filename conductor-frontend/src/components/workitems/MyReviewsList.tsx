'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/contexts/AuthContext'
import { apiGet } from '@/lib/api'
import { useBreakpoint } from '@/lib/useBreakpoint'
import { useSidebarWorkNav, workItemDetailPath, type WorkNavEntry } from '@/lib/workflows'
import { timeAgo } from '@/lib/format'
import type { IssueWithReviewers } from '@/components/workitems/listTypes'

const CLOSED_STATUSES = new Set([
  'DONE', 'PUBLISHED', 'CLOSED', 'CANCELLED', 'CANCELED', 'ARCHIVED', 'REJECTED', 'REVOKED', 'COMPLETED',
])

const noopSubscribe = () => () => {}

type Reason = 'review' | 'assigned'
interface MineRow {
  item: IssueWithReviewers
  reason: Reason
}

/** The user's pending reviews first, then items assigned to them, skipping closed work. */
export function pickMine(items: IssueWithReviewers[], userId: string): MineRow[] {
  const open = items.filter((i) => !CLOSED_STATUSES.has(i.status.toUpperCase()))
  const reviews = open
    .filter((i) => i.reviewers?.some((r) => r.userId === userId && !r.reviewVerdict))
    .map((item): MineRow => ({ item, reason: 'review' }))
  const reviewIds = new Set(reviews.map((r) => r.item.id))
  const assigned = open
    .filter((i) => i.assignee?.userId === userId && !reviewIds.has(i.id))
    .map((item): MineRow => ({ item, reason: 'assigned' }))
  return [...reviews, ...assigned]
}

function hrefFor(projectId: string, item: IssueWithReviewers, nav: WorkNavEntry[]): string {
  const entry = nav.find((e) => e.slug.toUpperCase() === (item.workflow ?? 'ENGINEERING').toUpperCase())
  if (entry && item.displayId) return workItemDetailPath(projectId, entry.area, entry.noun, item.displayId)
  return `/app/projects/${projectId}/issues/${item.id}`
}

/**
 * Workspace home below md: the signed-in user's pending reviews and assigned items. On desktop, or when
 * there is nothing for the user (or the load fails), it sends them on to the normal home.
 */
export function MyReviewsList({ projectId, fallbackHref }: { projectId: string; fallbackHref: string }) {
  const router = useRouter()
  const { user, accessToken } = useAuth()
  const { isMobile } = useBreakpoint()
  const { entries: nav } = useSidebarWorkNav(projectId, accessToken)
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false)
  const [rows, setRows] = useState<MineRow[] | null>(null)
  const [failed, setFailed] = useState(false)

  const active = mounted && isMobile

  useEffect(() => {
    if (mounted && !isMobile) router.replace(fallbackHref)
  }, [mounted, isMobile, router, fallbackHref])

  useEffect(() => {
    if (!active || !accessToken || !user) return
    let cancelled = false
    apiGet<IssueWithReviewers[]>(`/api/v2/projects/${projectId}/work-items`, accessToken)
      .then((items) => {
        if (!cancelled) setRows(pickMine(items, user.id))
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [active, accessToken, user, projectId])

  const empty = rows !== null && rows.length === 0
  useEffect(() => {
    if (active && (empty || failed)) router.replace(fallbackHref)
  }, [active, empty, failed, router, fallbackHref])

  if (!active || rows === null || rows.length === 0) return <div aria-busy="true" />

  return (
    <div className="px-4 py-4" data-testid="my-reviews">
      <h1 className="text-lg font-semibold text-text-primary mb-3">Waiting on you</h1>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {rows.map(({ item, reason }) => (
          <li key={item.id}>
            <Link
              href={hrefFor(projectId, item, nav)}
              className="flex min-h-11 flex-col justify-center gap-0.5 px-3 py-2"
            >
              <span className="text-sm text-text-primary">{item.title}</span>
              <span className="text-xs text-text-muted">
                {reason === 'review' ? 'Needs your review' : 'Assigned to you'}
                {item.displayId ? ` · ${item.displayId}` : ''} · {timeAgo(item.updatedAt)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}
