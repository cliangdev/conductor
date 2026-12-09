'use client'

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/contexts/AuthContext'
import { apiGet } from '@/lib/api'
import { useBreakpoint } from '@/lib/useBreakpoint'
import {
  DEFAULT_WORKFLOW_SLUG,
  useSidebarWorkNav,
  useWorkflowViewsSettled,
  workItemDetailPath,
  type WorkNavEntry,
} from '@/lib/workflows'
import type { WorkflowView } from '@/types/workItem'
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

const isMine = (i: IssueWithReviewers, userId: string) =>
  !!i.reviewers?.some((r) => r.userId === userId && !r.reviewVerdict) || i.assignee?.userId === userId

/** True when the item's status is terminal in its Workflow; the fixed name list only covers a missing definition. */
export function isClosed(item: IssueWithReviewers, views: Record<string, WorkflowView>): boolean {
  const status = views[item.workflow ?? DEFAULT_WORKFLOW_SLUG]?.statuses.find((s) => s.id === item.status)
  if (status) return status.category === 'terminal' || !!status.terminal
  return CLOSED_STATUSES.has(item.status.toUpperCase())
}

/** The user's pending reviews first, then items assigned to them, skipping closed work. */
export function pickMine(
  items: IssueWithReviewers[],
  userId: string,
  views: Record<string, WorkflowView> = {},
): MineRow[] {
  const open = items.filter((i) => !isClosed(i, views))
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
  const [items, setItems] = useState<IssueWithReviewers[] | null>(null)
  const [failed, setFailed] = useState(false)

  const active = mounted && isMobile

  useEffect(() => {
    if (mounted && !isMobile) router.replace(fallbackHref)
  }, [mounted, isMobile, router, fallbackHref])

  useEffect(() => {
    if (!active || !accessToken || !user) return
    let cancelled = false
    apiGet<IssueWithReviewers[]>(`/api/v2/projects/${projectId}/work-items`, accessToken)
      .then((all) => {
        if (!cancelled) setItems(all)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [active, accessToken, user, projectId])

  const slugs = useMemo(
    () => [...new Set((items ?? []).filter((i) => user && isMine(i, user.id)).map((i) => i.workflow ?? DEFAULT_WORKFLOW_SLUG))],
    [items, user],
  )
  const { views, settled } = useWorkflowViewsSettled(projectId, slugs, accessToken)
  const rows = useMemo(
    () => (items && user && settled ? pickMine(items, user.id, views) : null),
    [items, user, settled, views],
  )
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
