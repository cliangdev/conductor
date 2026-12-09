'use client'

// "What's working" — a structured reading of every published Post's `post_metrics` snapshot: totals,
// engagement rate by platform/format/hour/weekday, the best and worst destinations, and how this
// window compares with the one before it. See openapi-v2 `getMarketingInsights`.

import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { TrendingUpIcon } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { EmptyState } from '@/components/ui/empty-state'
import { Select } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { useAuth } from '@/contexts/AuthContext'
import { apiErrorMessage } from '@/lib/api'
import { compactCount, count } from '@/components/marketing/destinations/DestinationMetrics'
import { humanizeId, findPostsNavEntry, useSidebarWorkNav, workItemDetailPath, workItemListPath } from '@/lib/workflows'
import { InsightsGroupTable } from './InsightsGroupTable'
import { InsightsAudienceSection } from './InsightsAudience'
import { InsightsBestTimes } from './InsightsBestTimes'
import { InsightsHelp, InsightsHelpToggle } from './InsightsHelp'
import { InsightsPostList } from './InsightsPostList'
import { TopCreativesList } from './TopCreativesList'
import {
  DEFAULT_INSIGHTS_WINDOW,
  INSIGHTS_WINDOWS,
  engagementRateLabel,
  getMarketingInsights,
  medianViewsLabel,
  moverDeltaLabel,
  type CreativePerformanceEntry,
  type InsightsMover,
  type InsightsPost,
  type InsightsWindowValue,
  type MarketingInsightsResponse,
} from './types'

function isInsightsWindow(value: string | null): value is InsightsWindowValue {
  return INSIGHTS_WINDOWS.includes(value as InsightsWindowValue)
}

function moverFor(movers: InsightsMover[], metric: string): InsightsMover | undefined {
  return movers.find((m) => m.metric === metric)
}

function StatTile({
  label,
  value,
  mover,
  windowLabel,
}: {
  label: string
  value: string
  mover?: InsightsMover
  windowLabel: string
}) {
  const delta = moverDeltaLabel(mover?.deltaPct)
  return (
    <div className="min-w-0">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{value}</p>
      {mover &&
        (delta === '—' ? (
          <p className="mt-0.5 text-xs text-muted-foreground">No prior {windowLabel} to compare</p>
        ) : (
          <p className="mt-0.5 text-xs text-muted-foreground">
            <span className={delta.startsWith('-') ? 'text-status-failed' : 'text-status-done'}>{delta}</span>
            {` vs prior ${windowLabel}`}
          </p>
        ))}
    </div>
  )
}

function PanelSkeleton() {
  return (
    <div className="space-y-4" aria-hidden>
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-32 w-full" />
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  )
}

export function WhatsWorkingPanel({ projectId }: { projectId: string }) {
  const { accessToken } = useAuth()
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()

  const windowParam = searchParams.get('window')
  const activeWindow: InsightsWindowValue = isInsightsWindow(windowParam) ? windowParam : DEFAULT_INSIGHTS_WINDOW
  const activePlatform = searchParams.get('platform') ?? ''

  const [data, setData] = useState<MarketingInsightsResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The server narrows coverage.platforms to the active filter, so keep the unfiltered list to stay
  // switchable (otherwise picking one platform leaves it as the only option).
  const [allPlatforms, setAllPlatforms] = useState<string[]>([])
  const [helpOpen, setHelpOpen] = useState(false)
  const helpId = useId()

  const { entries } = useSidebarWorkNav(projectId, accessToken)
  const postWorkflow = useMemo(
    () => findPostsNavEntry(entries),
    [entries],
  )

  const load = useCallback(() => {
    if (!accessToken) return
    setError(null)
    getMarketingInsights(projectId, accessToken, activeWindow, activePlatform || undefined)
      .then((res) => {
        setData(res)
        if (!activePlatform) setAllPlatforms(res.coverage.platforms)
      })
      .catch((err) => {
        setData(null)
        setError(apiErrorMessage(err, 'Could not load insights — please try again.'))
      })
  }, [projectId, accessToken, activeWindow, activePlatform])

  useEffect(() => {
    void load()
  }, [load])

  function updateQuery(next: { window?: InsightsWindowValue; platform?: string }) {
    const sp = new URLSearchParams(searchParams.toString())
    if (next.window !== undefined) {
      if (next.window === DEFAULT_INSIGHTS_WINDOW) sp.delete('window')
      else sp.set('window', next.window)
    }
    if (next.platform !== undefined) {
      if (!next.platform) sp.delete('platform')
      else sp.set('platform', next.platform)
    }
    const qs = sp.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname)
  }

  function hrefForPost(post: InsightsPost): string | null {
    if (!post.displayId) return null
    // Prefer the destination's own workflow (a second Marketing workflow would otherwise be
    // misrouted to whichever entry happens to be first). Fall back to the first-Marketing-workflow
    // guess only when the contract hasn't told us which workflow this post belongs to.
    const workflow = post.workflowSlug
      ? entries.find((e) => e.slug.toLowerCase() === post.workflowSlug!.toLowerCase())
      : undefined
    const resolved = workflow ?? postWorkflow
    if (!resolved) return null
    return workItemDetailPath(projectId, resolved.area, resolved.noun, post.displayId)
  }

  function hrefForCreative(creative: CreativePerformanceEntry): string {
    return `/app/projects/${projectId}/marketing/creatives/${creative.creativeId}`
  }

  const platformOptions = activePlatform && !allPlatforms.includes(activePlatform)
    ? [...allPlatforms, activePlatform]
    : allPlatforms

  const windowLabel = activeWindow
  const loading = data === null && !error

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        {/* A segmented control, not underline Tabs: the panel sits under the list's own tab row. */}
        <div role="radiogroup" aria-label="Time window" className="inline-flex rounded-md border border-border bg-muted p-0.5">
          {INSIGHTS_WINDOWS.map((w) => (
            <button
              key={w}
              type="button"
              role="radio"
              aria-checked={w === activeWindow}
              onClick={() => updateQuery({ window: w })}
              className={cn(
                'rounded px-2.5 py-1 text-xs font-medium tabular-nums transition-colors',
                w === activeWindow ? 'bg-surface text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {w}
            </button>
          ))}
        </div>
        <Select
          aria-label="Platform"
          className="w-auto max-w-full"
          value={activePlatform}
          onChange={(e) => updateQuery({ platform: e.target.value })}
        >
          <option value="">All platforms</option>
          {platformOptions.map((p) => (
            <option key={p} value={p}>
              {humanizeId(p)}
            </option>
          ))}
        </Select>
        <InsightsHelpToggle open={helpOpen} controls={helpId} onToggle={() => setHelpOpen((o) => !o)} />
      </div>

      <InsightsHelp id={helpId} hidden={!helpOpen} />

      {error && <Alert variant="destructive">{error}</Alert>}

      {loading ? (
        <PanelSkeleton />
      ) : !data ? null : data.totals.posts === 0 ? (
        <EmptyState
          icon={TrendingUpIcon}
          title="No published Posts in this window yet"
          description="Once a Post publishes and Conductor reads its counters, its performance shows up here."
          action={
            postWorkflow && (
              <Link prefetch={false}
                href={workItemListPath(projectId, postWorkflow.area, postWorkflow.noun)}
                className="text-sm font-medium text-primary hover:underline"
              >
                Go to Posts
              </Link>
            )
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-6 rounded-lg border border-border bg-surface p-4 sm:grid-cols-4">
            <StatTile
              label="Posts"
              value={count(data.totals.posts)}
              mover={moverFor(data.movers, 'posts')}
              windowLabel={windowLabel}
            />
            <StatTile
              label="Views"
              value={compactCount(data.totals.views)}
              mover={moverFor(data.movers, 'views')}
              windowLabel={windowLabel}
            />
            <StatTile
              label="Engagement rate"
              value={engagementRateLabel(data.totals.engagementRate)}
              mover={moverFor(data.movers, 'engagementRate')}
              windowLabel={windowLabel}
            />
            <StatTile
              label="Median views"
              value={medianViewsLabel(data.totals.medianViews)}
              windowLabel={windowLabel}
            />
          </div>

          <div className="rounded-lg border border-border bg-surface p-4">
            <InsightsGroupTable
              title="By platform"
              groups={data.byPlatform}
              rowKind="platform"
              emptyMessage="No platform breakdown for this window."
            />
          </div>

          <div className="rounded-lg border border-border bg-surface p-4">
            <InsightsGroupTable
              title="By format"
              groups={data.byFormat}
              rowKind="format"
              emptyMessage="No format breakdown for this window."
            />
          </div>

          {data.audience && (
            <div className="rounded-lg border border-border bg-surface p-4">
              <InsightsAudienceSection audience={data.audience} />
            </div>
          )}

          <div className="rounded-lg border border-border bg-surface p-4">
            <InsightsBestTimes byHour={data.byHour} byWeekday={data.byWeekday} />
          </div>

          {data.topPosts.length > 0 && (
            <div className="rounded-lg border border-border bg-surface p-4">
              <InsightsPostList title="Top posts" posts={data.topPosts} hrefFor={hrefForPost} />
            </div>
          )}

          {data.bottomPosts.length > 0 && (
            <div className="rounded-lg border border-border bg-surface p-4">
              <InsightsPostList title="Needs a rethink" posts={data.bottomPosts} hrefFor={hrefForPost} />
            </div>
          )}

          {data.creatives.length > 0 && (
            <div className="rounded-lg border border-border bg-surface p-4">
              <TopCreativesList creatives={data.creatives} hrefFor={hrefForCreative} />
            </div>
          )}

          {data.coverage.notes.length > 0 && (
            <ul className="space-y-1 text-xs text-muted-foreground">
              {data.coverage.notes.map((note, i) => (
                <li key={i}>{note}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  )
}
