'use client'

// COND-22: the generic Work Item list view, scoped to one Workflow slug. This is the migrated Issues
// list — title, status filter, and type filter all derive from the bound Workflow's view metadata, and
// the Work Items are fetched scoped to the slug (GET /issues?workflow=<slug>). It is mounted at the
// canonical /{projectId}/{area}/{noun} route (e.g. /engineering/issues).
//
// Redesigned (design-system.md) as a Linear-style grouped row list — see WorkItemRow/WorkItemGroup for
// row anatomy, useWorkItemListState for filter/sort/selection/keyboard state.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { CalendarDaysIcon, CheckCircle2, Inbox, LayoutDashboardIcon, LayoutGridIcon, ListIcon, Plus, SearchX } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { apiGet, apiPatch, apiErrorMessage } from '@/lib/api'
import { markPageReady } from '@/lib/perf'
import { Badge } from '@/components/ui/badge'
import { Alert } from '@/components/ui/alert'
import { Button, buttonVariants } from '@/components/ui/button'
import { CommentCount } from '@/components/ui/comment-count'
import { EmptyState } from '@/components/ui/empty-state'
import { Tabs, type TabItem } from '@/components/ui/tabs'
import { toastError } from '@/components/ui/toast'
import { StatusDropdown } from '@/components/issues/StatusDropdown'
import { PageContainer } from '@/components/layout/PageContainer'
import { PageHeader, type Crumb } from '@/components/layout/PageHeader'
import { VerdictIcon } from '@/components/reviews/verdict'
import { timeAgo } from '@/lib/format'
import { clearPersisted, readPersisted, readPersistedFlag, writePersisted } from '@/lib/persisted'
import {
  categoriesForView,
  fetchMembersCached,
  getMembersCacheEntry,
  humanizeId,
  pluralizeNoun,
  statusMeta,
  useWorkflowViewSettled,
  workItemDetailPath,
  workItemListPath,
} from '@/lib/workflows'
import { WorkItemBoardView } from '@/components/workitems/WorkItemBoardView'
import { WorkItemCalendarView } from '@/components/workitems/WorkItemCalendarView'
import { WorkItemListSkeleton } from '@/components/workitems/WorkItemListSkeleton'
import { CreateWorkItemModal } from '@/components/workitems/CreateWorkItemModal'
import { workflowProperties } from '@/lib/workflowProperties'
import { workflowDeclaresPublishTargets } from '@/components/marketing/destinations/publishState'
import { PendingConsentNotice } from '@/components/marketing/consent/PendingConsentNotice'
import { WorkItemGridView } from '@/components/workitems/WorkItemGridView'
import { WorkItemGroup } from '@/components/workitems/WorkItemGroup'
import { OverviewPanel } from '@/components/overview/OverviewPanel'
import { RoadmapPanel } from '@/components/roadmap/RoadmapPanel'
import { WhatsWorkingPanel } from '@/components/marketing/insights/WhatsWorkingPanel'
import { ListToolbar } from '@/components/workitems/ListToolbar'
import { BulkActionBar } from '@/components/workitems/BulkActionBar'
import { PostBulkActions } from '@/components/workitems/PostBulkActions'
import { UserAvatar } from '@/components/workitems/UserAvatar'
import { useWorkItemListState } from '@/components/workitems/useWorkItemListState'
import type {
  IssueAssignee,
  IssueReviewer,
  IssueWithReviewers,
  ListView,
  Member,
} from '@/components/workitems/listTypes'
import type { MemberRole } from '@/types'
import { can, memberRoles } from '@/lib/permissions'

/** The built-in Partners Workflow (internal id kept from when the page was called Creators). */
const PARTNERS_SLUG = 'CREATORS'

/** Non-list tabs, selected through the same `?view=` param: Plans / Roadmap on a PRD Workflow,
 *  What's working on a publishing (Posts) Workflow. */
type PanelView = 'plans' | 'roadmap' | 'insights'

type DisplayMode = 'list' | 'board' | 'calendar' | 'grid'

/** The one place the set of display modes is enumerated — used for URL, localStorage, and the
 *  Workflow's own `defaultView`, all of which carry the mode as an untrusted string. */
function isDisplayMode(value: string): value is DisplayMode {
  return value === 'list' || value === 'board' || value === 'calendar' || value === 'grid'
}

/**
 * The list (grouped rows / board) view of a Workflow's Work Items, scoped to one slug. Title, status
 * options, and type options all derive from the Workflow view; the fetch is always workflow-scoped.
 */
export function WorkItemListView({
  projectId,
  slug,
  noun,
}: {
  projectId: string
  slug: string
  noun: string
}) {
  const { accessToken, user } = useAuth()
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()

  // "Posts using this Creative / Media": the Creative and Media pages link here with one of these set.
  const creativeFilter = searchParams.get('creativeId')
  const mediaFilter = searchParams.get('mediaId')
  const viewParam = searchParams.get('view')
  const view: ListView = viewParam === 'done' || viewParam === 'all' ? viewParam : 'active'
  const requestedPanel: PanelView | null = viewParam === 'plans' || viewParam === 'roadmap' || viewParam === 'insights' ? viewParam : null

  // Display mode: list (default), board, or calendar. Priority: URL param > explicit localStorage >
  // workflow defaultView.
  const modeKey = `wv_mode_${projectId}_${slug}`
  const modeExplicitKey = `wv_mode_explicit_${projectId}_${slug}`
  const [rawMode, setMode] = useState<DisplayMode>(() => {
    const p = searchParams.get('mode')
    if (p && isDisplayMode(p)) return p
    return readPersisted<DisplayMode>(modeKey, isDisplayMode, 'list')
  })

  function setDisplayMode(next: DisplayMode) {
    setMode(next)
    writePersisted(modeKey, next)
    writePersisted(modeExplicitKey, '1')
  }

  const [issues, setIssues] = useState<IssueWithReviewers[]>([])

  // Seed members synchronously from the shared two-tier cache (module → localStorage) so that
  // the assignee dropdown and role-gated UI don't flash empty on revisit or cross-component mount.
  const [members, setMembers] = useState<Member[]>(() => getMembersCacheEntry(projectId) ?? [])
  const [roles, setRoles] = useState<MemberRole[]>(() => {
    const cached = getMembersCacheEntry(projectId)
    return memberRoles(cached?.find((m) => m.userId === user?.id))
  })
  // Readers (REVIEWER-only or no role) can't mutate Work Items — gates the assignee control, bulk
  // selection, and the palette's Selection group. Computed here (not after the loading/error early
  // returns) since it feeds the useWorkItemListState hook call below, and hooks can't follow a
  // conditional return.
  const canEdit = can(roles, 'issue.edit')
  const [creating, setCreating] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { if (!loading && !error) markPageReady('work-item-list') }, [loading, error])

  // The bound Workflow's display metadata — the single source of status labels/colors/categories and
  // the allowed status/type option lists.
  const { view: workflowView, settled: workflowSettled, fresh: workflowFresh } = useWorkflowViewSettled(projectId, slug, accessToken)

  // Apply workflow's defaultView once it loads — only if no URL param or explicit user preference.
  useEffect(() => {
    const wfDefault = workflowView?.defaultView
    if (!wfDefault || !isDisplayMode(wfDefault)) return
    const p = searchParams.get('mode')
    if (p && isDisplayMode(p)) return
    if (readPersistedFlag(modeExplicitKey)) return
    setMode(wfDefault)
  }, [workflowView?.defaultView, modeExplicitKey, searchParams])

  // Plans / Roadmap are views over the PRDs of a Workflow; without a PRD type the param is ignored.
  // Optimistic while the Workflow view is unknown, so a deep link does not flash the list first.
  const hasPrdType = workflowView ? (workflowView.types ?? []).includes('PRD') : requestedPanel === 'plans' || requestedPanel === 'roadmap'
  // What's working is a view over published Posts, so it needs a Workflow that declares publish targets.
  const hasInsights = workflowView ? workflowDeclaresPublishTargets(workflowView) : requestedPanel === 'insights'
  const panelAllowed = requestedPanel === 'insights' ? hasInsights : hasPrdType
  const panel: PanelView | null = panelAllowed ? requestedPanel : null

  const independentReviewerStatuses = useMemo(
    () =>
      new Set(
        (workflowView?.transitions ?? [])
          .filter((t) => t.requiresReview && t.requireIndependentReviewer)
          .map((t) => t.from)
      ),
    [workflowView]
  )

  const title = pluralizeNoun(noun)
  const lowerNoun = title.toLowerCase()

  function setView(next: ListView | PanelView) {
    if (next === (requestedPanel ?? view)) return
    const sp = new URLSearchParams(searchParams.toString())
    if (next === 'active') sp.delete('view')
    else sp.set('view', next)
    const qs = sp.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname)
  }

  const loadIssues = useCallback(async () => {
    if (!accessToken) return
    try {
      const [issueData, memberData] = await Promise.all([
        // Always workflow-scoped — this page renders exactly one Workflow's Work Items.
        apiGet<IssueWithReviewers[]>(
          `/api/v2/projects/${projectId}/work-items?workflow=${slug}&enrich=true` +
            (creativeFilter ? `&creativeId=${encodeURIComponent(creativeFilter)}` : '') +
            (mediaFilter ? `&mediaId=${encodeURIComponent(mediaFilter)}` : ''),
          accessToken
        ),
        // Shared cache: deduplicates the concurrent fetch from PermissionsContext.
        fetchMembersCached(projectId, accessToken),
      ])
      setMembers(memberData)
      const currentMember = memberData.find((m) => m.userId === user?.id)
      if (currentMember) setRoles(memberRoles(currentMember))
      // Reviewers come embedded in each list row (one batched read server-side), so there is no
      // per-row follow-up call.
      setIssues(issueData.map((issue) => ({ ...issue, reviewers: issue.reviewers ?? [] })))
      setLoading(false)
    } catch (err) {
      setError(apiErrorMessage(err, `Failed to load ${title.toLowerCase()}`))
      setLoading(false)
    }
  }, [accessToken, projectId, slug, user?.id, title, creativeFilter, mediaFilter])

  useEffect(() => {
    void loadIssues()
  }, [loadIssues])

  function updateIssueStatus(issueId: string, newStatus: string) {
    setIssues((prev) => prev.map((i) => (i.id === issueId ? { ...i, status: newStatus } : i)))
  }

  function updateIssueAssignee(issueId: string, assignee: IssueAssignee | null) {
    setIssues((prev) => prev.map((i) => (i.id === issueId ? { ...i, assignee } : i)))
  }

  function updateIssueReviewers(issueId: string, reviewers: IssueReviewer[]) {
    setIssues((prev) => prev.map((i) => (i.id === issueId ? { ...i, reviewers } : i)))
  }

  // The status's lane category (open | in_progress | terminal), resolved via the bound Workflow.
  function categoryOf(issue: IssueWithReviewers): string {
    return statusMeta(workflowView, issue.status).category
  }

  function isInView(issue: IssueWithReviewers, target: ListView): boolean {
    if (target === 'all') return true
    return (categoriesForView(target) as string[]).includes(categoryOf(issue))
  }

  let activeCount = 0
  let doneCount = 0
  for (const issue of issues) {
    if (isInView(issue, 'active')) activeCount++
    else if (isInView(issue, 'done')) doneCount++
  }
  const counts = { active: activeCount, done: doneCount, all: issues.length }

  const issuesInView = issues.filter((issue) => isInView(issue, view))

  // Type filter options: the Workflow's allowed types (falling back to the types that actually appear
  // on Work Items until the view loads).
  const typeSet = new Set<string>()
  for (const t of workflowView?.types ?? []) typeSet.add(t)
  if (typeSet.size === 0) for (const i of issues) typeSet.add(i.type)
  const typeOptions = [...typeSet]
  // Tags are whatever people typed, so the options are exactly the ones in use on the loaded items —
  // there is no registry to read, and offering a tag nothing carries would filter to an empty list.
  const tagOptions = [...new Set(issues.flatMap((i) => i.tags ?? []))].sort()
  // Milestones are named on the items themselves, so the options are the ones in use here.
  const milestoneMap = new Map<string, string>()
  for (const i of issues) if (i.milestoneId) milestoneMap.set(i.milestoneId, i.milestoneName ?? i.milestoneId)
  const milestoneOptions = [...milestoneMap].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))

  // Status filter options: the Workflow's statuses whose category belongs to the active tab, labelled
  // via the Workflow view.
  const statusCats = categoriesForView(view) as string[]
  const statusOptions: { id: string; label: string }[] = []
  const seenStatus = new Set<string>()
  for (const s of workflowView?.statuses ?? []) {
    if (statusCats.includes(s.category) && !seenStatus.has(s.id)) {
      seenStatus.add(s.id)
      statusOptions.push({ id: s.id, label: s.label ?? humanizeId(s.id) })
    }
  }

  const detailArea = workflowView?.area ?? slug
  // A publishing Workflow composes on its own page (caption, media, destinations and schedule laid out
  // like the Post's); everything else keeps the generic title-and-description modal.
  const opensComposePage = workflowDeclaresPublishTargets(workflowView)
  // Row selection and the bulk bar are off for Posts for now: nobody asked for the Post-specific bulk actions,
  // and they have not been tried against real data. Other workflows keep selection (status, assign).
  const canSelect = canEdit && !opensComposePage
  // Grid (thumbnail cards) is for publishing Workflows only; a stored/URL 'grid' elsewhere falls back to list.
  // Calendar is offered only where items carry a schedule (or the Workflow publishes, or opens on it); a stale URL or
  // saved preference asking for it elsewhere falls back to the list.
  // While the view is still loading, calendar stays allowed (stored/URL/default mode is honoured, so MARKETING never
  // shows list first). Once settled the rule applies and a stale stored preference is cleared below, so a flash on a
  // Workflow that disallows calendar can happen at most once.
  const calendarAllowed = !workflowFresh || !workflowView || opensComposePage || workflowProperties(workflowView).has('schedule') || workflowView.defaultView === 'calendar'
  const mode: DisplayMode =
    rawMode === 'grid' && !opensComposePage ? 'list' : rawMode === 'calendar' && !calendarAllowed ? 'list' : rawMode
  // Once the server confirms the Workflow does not allow calendar, drop a stale *stored* preference (never a URL
  // mode, never one judged from the localStorage seed) so the flash cannot recur, and show the right mode instead.
  useEffect(() => {
    if (!workflowFresh || !workflowView || calendarAllowed || rawMode !== 'calendar') return
    const urlMode = searchParams.get('mode')
    if (urlMode && isDisplayMode(urlMode)) return
    if (readPersisted<DisplayMode>(modeKey, isDisplayMode, 'list') !== 'calendar') return
    clearPersisted(modeKey)
    clearPersisted(modeExplicitKey)
    const wfDefault = workflowView.defaultView
    setMode(wfDefault && isDisplayMode(wfDefault) && wfDefault !== 'calendar' ? wfDefault : 'list')
  }, [workflowFresh, workflowView, calendarAllowed, rawMode, modeKey, modeExplicitKey, searchParams])
  const composePath = `${workItemListPath(projectId, detailArea, noun)}/new`
  const startCreating = () => (opensComposePage ? router.push(composePath) : setCreating(true))

  const [bulkResult, setBulkResult] = useState<{ done: number; failed: number; message?: string; reasons?: string[]; note?: string; retry?: () => Promise<void> } | null>(null)
  const bulkStatusTriggerRef = useRef<HTMLButtonElement>(null)
  const bulkAssignTriggerRef = useRef<HTMLButtonElement>(null)

  const listState = useWorkItemListState({
    storageKeyPrefix: `${projectId}_${slug}`,
    view,
    issuesInView,
    workflowView,
    canEdit: canSelect,
    bulkStatusTriggerRef,
    bulkAssignTriggerRef,
  })

  // One shared bulk helper (bulkChangeStatus/bulkAssign were near-identical clones): runs `mutate`
  // over `ids` concurrently (Promise.allSettled, not sequential awaits — one slow/failing item can't
  // block the rest), skips items already at the target value, keeps only the failed ids selected on
  // partial failure (so the user can retry just those), and refetches once at the end either way.
  async function runBulkMutation(ids: string[], mutate: (id: string) => Promise<unknown>, failure: string, note?: string) {
    if (ids.length === 0) {
      // Nothing ran, so nothing is deselected: a selection hidden by a filter must survive. Say so instead.
      setBulkResult({ done: 0, failed: 0, message: note ? `Nothing to change. ${note}.` : 'Nothing to change.' })
      return
    }
    listState.setBulkInFlight(true)
    try {
      const results = await Promise.allSettled(ids.map((id) => mutate(id)))
      const failedIds = ids.filter((_, i) => results[i].status === 'rejected')
      // The server's own words for why (a time too soon, a post already live...), once each.
      const reasons = [
        ...new Set(
          results.flatMap((r) => (r.status === 'rejected' ? [apiErrorMessage(r.reason, '').trim()] : [])).filter(Boolean),
        ),
      ].slice(0, 3)
      // `failure` is a full phrase per action ("to change status", "to delete"), so the toast reads naturally.
      if (failedIds.length > 0) {
        toastError(
          `${failedIds.length} of ${ids.length} Work Items failed ${failure}${reasons.length ? `: ${reasons.join('; ')}` : ''}`
        )
      }
      listState.settleSelection(ids, failedIds)
      // The per-item result line ("7 done, 1 failed") with a retry for just the failures.
      setBulkResult({
        done: ids.length - failedIds.length,
        failed: failedIds.length,
        reasons,
        note,
        retry: failedIds.length > 0 ? () => runBulkMutation(failedIds, mutate, failure) : undefined,
      })
      await loadIssues()
    } finally {
      listState.setBulkInFlight(false)
    }
  }

  async function bulkChangeStatus(newStatus: string) {
    const ids = listState.visibleSelectedIds.filter((id) => issues.find((i) => i.id === id)?.status !== newStatus)
    await runBulkMutation(
      ids,
      (id) => apiPatch(`/api/v2/projects/${projectId}/work-items/${id}`, { status: newStatus }, accessToken!),
      'to change status'
    )
  }

  async function bulkAssign(member: Member | null) {
    const targetId = member?.userId ?? null
    const ids = listState.visibleSelectedIds.filter((id) => (issues.find((i) => i.id === id)?.assignee?.userId ?? null) !== targetId)
    await runBulkMutation(
      ids,
      (id) => apiPatch(`/api/v2/projects/${projectId}/work-items/${id}`, { assigneeId: member ? member.userId : '' }, accessToken!),
      'to change assignee'
    )
  }

  // A panel does not depend on the list fetch, so it renders without waiting for it.
  if (loading && !panel) {
    return (
      <PageContainer>
        <PageHeader title={title} />
        <WorkItemListSkeleton />
      </PageContainer>
    )
  }

  if (error && !panel) {
    return (
      <PageContainer>
        <PageHeader title={title} />
        <div className="flex items-center justify-center h-64 text-destructive">Error: {error}</div>
      </PageContainer>
    )
  }

  const tabItems: TabItem[] = [
    { value: 'active', label: 'Active', count: counts.active },
    { value: 'done', label: 'Done', count: counts.done },
    { value: 'all', label: 'All', count: counts.all },
    ...(hasPrdType ? [{ value: 'plans', label: 'Plans' }, { value: 'roadmap', label: 'Roadmap' }] : []),
    ...(hasInsights ? [{ value: 'insights', label: "What's working" }] : []),
  ]

  // Breadcrumb trail: area (non-link) › this Workflow's pluralized noun (current page). The area is
  // sourced from the bound Workflow's view; it is omitted until the view loads or when unset.
  const crumbs: Crumb[] = []
  if (workflowView?.area) crumbs.push({ label: humanizeId(workflowView.area) })
  crumbs.push({ label: title })

  return (
    <PageContainer>
      <PageHeader
        title={title}
        description={workflowView?.description || undefined}
        breadcrumbs={crumbs}
        actions={
          canEdit ? (
            <Button size="sm" onClick={startCreating}>
              <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              New {noun}
            </Button>
          ) : undefined
        }
      />

      {(creativeFilter || mediaFilter) && (
        <Alert variant="info" className="mb-3">
          <span data-testid="usage-filter">
            Showing {lowerNoun} in every state that use {creativeFilter ? 'one Creative' : 'one media item'}.
          </span>
          <Link prefetch={false} href={workItemListPath(projectId, detailArea, noun)} className="ml-2 underline">
            Show all
          </Link>
        </Alert>
      )}

      {opensComposePage && accessToken && <PendingConsentNotice projectId={projectId} token={accessToken} />}

      {!opensComposePage && (
        <CreateWorkItemModal
          open={creating}
          onOpenChange={setCreating}
          projectId={projectId}
          workflowSlug={slug}
          workflowView={workflowView}
          detailArea={detailArea}
          noun={noun}
          token={accessToken!}
          onCreated={() => void loadIssues()}
        />
      )}

      {/* View tabs + display mode toggle */}
      <div className="flex items-center border-b border-border mb-4 -mx-1 px-1">
        <Tabs
          items={tabItems}
          value={panel ?? view}
          onValueChange={(v) => setView(v as ListView | PanelView)}
          ariaLabel={`${title} view`}
          className="flex-1 min-w-0 border-b-0"
        />

        {/* List/Board/Calendar toggle pushed to the right */}
        {!panel && <div className="ml-auto flex items-center gap-0.5 pb-px shrink-0">
          <button
            type="button"
            title="List view"
            onClick={() => setDisplayMode('list')}
            className={`p-1.5 rounded transition-colors ${
              mode === 'list' ? 'text-foreground bg-foreground/8' : 'text-muted-foreground hover:text-foreground hover:bg-muted'
            }`}
          >
            <ListIcon className="h-4 w-4" />
          </button>
          <button
            type="button"
            title="Board view"
            onClick={() => setDisplayMode('board')}
            className={`p-1.5 rounded transition-colors ${
              mode === 'board' ? 'text-foreground bg-foreground/8' : 'text-muted-foreground hover:text-foreground hover:bg-muted'
            }`}
          >
            <LayoutDashboardIcon className="h-4 w-4" />
          </button>
          {workflowSettled && calendarAllowed && (
            <button
              type="button"
              title="Calendar view"
              onClick={() => setDisplayMode('calendar')}
              className={`p-1.5 rounded transition-colors ${
                mode === 'calendar' ? 'text-foreground bg-foreground/8' : 'text-muted-foreground hover:text-foreground hover:bg-muted'
              }`}
            >
              <CalendarDaysIcon className="h-4 w-4" />
            </button>
          )}
          {opensComposePage && (
            <button
              type="button"
              title="Grid view"
              onClick={() => setDisplayMode('grid')}
              className={`p-1.5 rounded transition-colors ${
                mode === 'grid' ? 'text-foreground bg-foreground/8' : 'text-muted-foreground hover:text-foreground hover:bg-muted'
              }`}
            >
              <LayoutGridIcon className="h-4 w-4" />
            </button>
          )}
        </div>}
      </div>

      {panel === 'plans' && <OverviewPanel projectId={projectId} />}
      {panel === 'roadmap' && <RoadmapPanel projectId={projectId} />}
      {panel === 'insights' && <WhatsWorkingPanel projectId={projectId} />}

      {!panel && (<>
      {bulkResult && (
        <Alert variant={bulkResult.failed > 0 ? 'destructive' : 'info'} className="mb-3">
          <span data-testid="bulk-result">
            {bulkResult.message ?? `${bulkResult.done} done${bulkResult.failed > 0 ? `, ${bulkResult.failed} failed` : ''}${
              bulkResult.reasons?.length ? `: ${bulkResult.reasons.join('; ')}` : ''
            }${bulkResult.note ? `; ${bulkResult.note}` : ''}`}
          </span>
          {bulkResult.retry && (
            <Button
              variant="link"
              size="sm"
              disabled={listState.bulkInFlight}
              onClick={() => void bulkResult.retry!()}
            >
              Retry failed
            </Button>
          )}
          <Button variant="link" size="sm" onClick={() => setBulkResult(null)}>
            Dismiss
          </Button>
        </Alert>
      )}

      <ListToolbar
        typeOptions={typeOptions}
        statusOptions={statusOptions}
        tagOptions={tagOptions}
        milestoneOptions={milestoneOptions}
        activeFilters={listState.activeFilters}
        onAddFilter={listState.addFilter}
        onRemoveFilter={listState.removeFilter}
        sortKey={listState.sortKey}
        onSortChange={listState.setSortKey}
        showSort={mode === 'list' || mode === 'grid'}
        query={listState.query}
        onQueryChange={listState.setQuery}
      />

      {mode === 'calendar' ? (
        <WorkItemCalendarView
          projectId={projectId}
          area={detailArea}
          noun={noun}
          workflowView={workflowView}
          issues={listState.filteredIssues}
        />
      ) : mode === 'board' && workflowView && counts.all === 0 && !creativeFilter && !mediaFilter ? (
        // A board with nothing on it at all: one explanation instead of an empty box per column.
        <EmptyState
          icon={Inbox}
          title={`No ${lowerNoun} yet`}
          description={
            slug === PARTNERS_SLUG
              ? 'Add an outside creator you brief or pay to post about your product.'
              : workflowView.description || undefined
          }
          action={
            <div className="flex flex-col items-center gap-3">
              {canEdit && (
                <Button size="sm" onClick={startCreating}>
                  <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  New {noun}
                </Button>
              )}
              {slug === PARTNERS_SLUG && (
                <p className="text-sm text-muted-foreground">
                  Looking for your artwork? See{' '}
                  <Link
                    prefetch={false}
                    href={`/app/projects/${projectId}/marketing/creatives`}
                    className="underline underline-offset-2 hover:text-foreground"
                  >
                    Creatives
                  </Link>
                </p>
              )}
            </div>
          }
        />
      ) : mode === 'board' && workflowView ? (
        <WorkItemBoardView
          projectId={projectId}
          slug={slug}
          noun={noun}
          workflowView={workflowView}
          issues={listState.filteredIssues}
          canEdit={canEdit}
          accessToken={accessToken!}
          view={view}
          onStatusChanged={updateIssueStatus}
          selectedIds={canSelect ? listState.selected : undefined}
          onToggleSelect={canSelect ? listState.toggleSelect : undefined}
        />
      ) : issuesInView.length === 0 ? (
        creativeFilter || mediaFilter ? (
          // Opened from a Creative or Media link: an empty result is "nothing matches", never the first-run
          // onboarding, and the way out is to drop the filter.
          <EmptyState
            icon={SearchX}
            title={`No matching ${lowerNoun}`}
            description={`No ${lowerNoun} use ${creativeFilter ? 'this Creative' : 'this media item'}.`}
            action={
              <Link prefetch={false} href={workItemListPath(projectId, detailArea, noun)} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                Clear filter
              </Link>
            }
          />
        ) : counts.all === 0 && workflowDeclaresPublishTargets(workflowView) ? (
          // First run of a publishing Workflow: nothing has ever been posted here, so lead with
          // connecting an account rather than the generic "created via MCP" line, which assumes an
          // audience this page's non-technical reader may not be.
          <EmptyState
            icon={Inbox}
            title="No posts yet"
            description="Connect a Facebook Page, Instagram account or TikTok creator, then write your first post."
            action={
              <div className="flex items-center gap-2">
                <Link prefetch={false}
                  href={`/app/projects/${projectId}/integrations`}
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  Connect an account
                </Link>
                {canEdit && (
                  <Button size="sm" onClick={startCreating}>
                    <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                    New {noun}
                  </Button>
                )}
              </div>
            }
          />
        ) : (
          <EmptyState
            icon={view === 'done' ? CheckCircle2 : Inbox}
            title={
              view === 'done'
                ? `No completed ${lowerNoun} yet`
                : view === 'active'
                  ? `No active ${lowerNoun} — nice work!`
                  : `No ${lowerNoun} yet`
            }
            description={
              view === 'all'
                ? `${title} are created by agents via MCP — they'll show up here once created.`
                : undefined
            }
          />
        )
      ) : listState.groups.length === 0 ? (
        <EmptyState
          icon={SearchX}
          title={`No ${lowerNoun} match the current filters`}
          action={
            <Button variant="link" size="sm" onClick={listState.clearFilters}>
              Clear filters
            </Button>
          }
        />
      ) : (
        <>
          {mode === 'grid' && (
            <WorkItemGridView
              issues={listState.groups.flatMap((g) => g.items)}
              projectId={projectId}
              detailArea={detailArea}
              noun={noun}
              workflowView={workflowView}
              canEdit={canSelect}
              selectedIds={listState.selected}
              onToggleSelect={listState.toggleSelect}
            />
          )}

          {mode !== 'grid' && (<>
          {/* Mobile card list */}
          <div className="md:hidden space-y-2">
            {listState.groups.flatMap((g) => g.items).map((issue) => (
              <Link prefetch={false}
                key={issue.id}
                href={workItemDetailPath(projectId, detailArea, noun, issue.displayId ?? '')}
                className="block bg-card border border-border rounded-lg p-4 hover:border-border-strong transition-colors"
              >
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="flex flex-col gap-0.5 min-w-0">
                      {issue.displayId && <span className="font-mono text-xs text-muted-foreground">{issue.displayId}</span>}
                      <span className="font-medium text-foreground text-sm leading-snug truncate">{issue.title}</span>
                    </div>
                  </div>
                  <span
                    onClick={(e) => {
                      // The status control is the one interactive child inside this card-wide
                      // anchor — stopPropagation alone doesn't stop the anchor's own default
                      // navigation, so preventDefault too (same dead-zone bug as the desktop row).
                      e.stopPropagation()
                      e.preventDefault()
                    }}
                    className="shrink-0"
                  >
                    {accessToken && (
                      <StatusDropdown
                        lazy
                        projectId={projectId}
                        issueId={issue.id}
                        currentStatus={issue.status}
                        canEdit={canEdit}
                        token={accessToken}
                        workflowSlug={slug}
                        onStatusChanged={(s) => updateIssueStatus(issue.id, s)}
                      />
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge variant="outline" className="text-xs">{issue.type}</Badge>
                  {issue.assignee && (
                    <div className="flex items-center gap-1">
                      <UserAvatar name={issue.assignee.name} avatarUrl={issue.assignee.avatarUrl} size={4} />
                      <span className="text-xs text-muted-foreground">{issue.assignee.name}</span>
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 ml-auto">
                    {(issue.reviewers ?? []).map((r) => (
                      <span key={r.userId} className="inline-flex items-center gap-0.5">
                        <UserAvatar name={r.name} avatarUrl={r.avatarUrl} size={4} />
                        <VerdictIcon verdict={r.reviewVerdict} className="h-3 w-3" />
                      </span>
                    ))}
                    <CommentCount
                      count={issue.unresolvedCommentCount}
                      className="text-muted-foreground"
                    />
                  </div>
                  <span className="text-foreground-subtle text-xs shrink-0">{timeAgo(issue.updatedAt)}</span>
                </div>
              </Link>
            ))}
          </div>

          {/* Desktop grouped row list */}
          <div
            data-testid="work-item-list"
            className="hidden md:block border border-border rounded-lg"
            onKeyDown={listState.onContainerKeyDown}
          >
            {listState.groups.map((group, i) => (
              <WorkItemGroup
                key={group.statusId}
                group={group}
                projectId={projectId}
                slug={slug}
                detailArea={detailArea}
                noun={noun}
                canEdit={canEdit}
                accessToken={accessToken!}
                members={members}
                independentReviewerStatuses={independentReviewerStatuses}
                selectedIds={listState.selected}
                onToggleSelect={canSelect ? listState.toggleSelect : undefined}
                tabStopId={listState.tabStopId}
                roundedTop={i === 0}
                roundedBottom={i === listState.groups.length - 1}
                publishing={opensComposePage}
                onStatusChanged={updateIssueStatus}
                onAssigneeChanged={updateIssueAssignee}
                onReviewersChanged={updateIssueReviewers}
                onRowFocus={listState.setFocusedId}
                registerStatusTriggerRef={listState.registerStatusTriggerRef}
                registerAssigneeTriggerRef={listState.registerAssigneeTriggerRef}
                registerRowLinkRef={listState.registerRowLinkRef}
              />
            ))}
          </div>
          </>)}
        </>
      )}
      {canSelect && listState.selected.size > 0 && (
        <>
        {/* Room under the last row: the bulk bar is fixed to the viewport and would cover it. */}
        <div aria-hidden className="h-20" />
        <BulkActionBar
          count={listState.visibleSelectedIds.length}
          hiddenCount={listState.hiddenSelectedCount}
          statusOptions={(workflowView?.statuses ?? []).map((s) => ({ id: s.id, label: s.label ?? humanizeId(s.id), category: s.category }))}
          members={members}
          onChangeStatus={bulkChangeStatus}
          onAssign={bulkAssign}
          disabled={listState.bulkInFlight || listState.visibleSelectedIds.length === 0}
          statusTriggerRef={bulkStatusTriggerRef}
          assignTriggerRef={bulkAssignTriggerRef}
          onClear={listState.clearSelection}
        >
          {opensComposePage && (
            <PostBulkActions
              projectId={projectId}
              token={accessToken!}
              selected={listState.visibleSelectedIds.flatMap((id) => issues.find((i) => i.id === id) ?? [])}
              disabled={listState.bulkInFlight || listState.visibleSelectedIds.length === 0}
              run={runBulkMutation}
            />
          )}
        </BulkActionBar>
        </>
      )}
      </>)}
    </PageContainer>
  )
}
