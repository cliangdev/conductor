'use client'

// COND-22: the generic Work Item detail view, rendered under the workflow-scoped
// /{area}/{nouns}/{displayId} route. It is keyed by the Work Item UUID
// (all sub-resource fetches use the canonical /api/v2/.../work-items/{workItemId}/... endpoints); the
// bound Workflow slug arrives as a prop (no more useParams/DEFAULT_WORKFLOW_SLUG fallback).
//
// Redesigned (design-system.md) to join the shared page chrome: PageContainer/PageHeader, a
// document-tabs + Activity reading column, and a right properties panel. Review is the GitHub-style
// batch model — see ReviewBar and the pending-comment state below.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { markPageReady } from '@/lib/perf'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/contexts/AuthContext'
import { apiGet, apiPost, apiPatch, apiDelete, apiErrorMessage } from '@/lib/api'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmModal } from '@/components/ui/confirm-modal'
import { WorkItemDetailSkeleton } from '@/components/workitems/WorkItemDetailSkeleton'
import { WorkItemPropertiesPanel } from '@/components/workitems/WorkItemPropertiesPanel'
import { isUnderReviewOrLater, MediaUploadPanel, type MediaAsset } from '@/components/workitems/MediaUploadPanel'
import { WorkItemDescriptionCard } from '@/components/workitems/WorkItemDescriptionCard'
import { WorkItemFieldsCard } from '@/components/workitems/WorkItemFieldsCard'
import { CreatorResultsCard } from '@/components/marketing/creators/CreatorResultsCard'
import { usePublishReadiness } from '@/components/marketing/publishReadiness'
import { workflowProperties } from '@/lib/workflowProperties'
import { workflowDeclaresPublishTargets } from '@/components/marketing/destinations/publishState'
import { usePostDestinations } from '@/components/marketing/destinations/usePostDestinations'
import { PostDetailBody } from '@/components/marketing/post-detail/PostDetailBody'
import { changedSinceLastReview, getContentChanges, type PostContentChange } from '@/components/marketing/post-detail/contentChanges'
import { PostHeaderActions } from '@/components/marketing/post-detail/PostHeaderActions'
import { WorkItemMoreMenu } from '@/components/workitems/WorkItemMoreMenu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useAvailableTransitions } from '@/components/issues/useAvailableTransitions'
import { useIsDesktop } from '@/lib/useBreakpoint'
import { TikTokPublishGateProvider } from '@/components/marketing/TikTokConsentStep'
import { ActivityTab } from '@/components/workitems/ActivityTab'
import { PlanTab } from '@/components/workitems/plan/PlanTab'
import { useWorkItemRef } from '@/components/workitems/plan/useWorkItemRef'
import { toastError, toastSuccess } from '@/components/ui/toast'
import { MoreHorizontal } from 'lucide-react'
import { WorkItemDocumentPane, tabButtonId } from '@/components/workitems/WorkItemDocumentPane'
import { useWorkItemDocuments } from '@/components/workitems/useWorkItemDocuments'
import { ReviewBar, ReviewSubmitError } from '@/components/reviews/ReviewBar'
import { StatusBadge } from '@/components/ui/status-badge'
import { PageContainer } from '@/components/layout/PageContainer'
import { WorkItemTitle } from '@/components/workitems/WorkItemTitle'
import { PageHeader, type Crumb } from '@/components/layout/PageHeader'
import { Modal } from '@/components/ui/modal'
import { Textarea } from '@/components/ui/textarea'
import { registerPaletteActions } from '@/components/layout/CommandPalette'
import { openMenuTrigger } from '@/components/workitems/useWorkItemListState'
import { timeAgo } from '@/lib/format'
import { readPersistedJSON, writePersistedJSON, removePersisted } from '@/lib/persisted'
import { cn } from '@/lib/utils'
import {
  humanizeId,
  pluralizeNoun,
  reviewGateForStatus,
  statusHasReviewGate,
  statusMeta,
  fetchMembersFresh,
  getMembersCacheEntry,
  useWorkflowViewSettled,
  workItemListPath,
} from '@/lib/workflows'
import type { Comment, PendingCommentDraft, TextQuoteAnchor } from '@/components/comments/types'
import type { DetailDocument, DetailIssue, DetailReview, DetailReviewer } from '@/components/workitems/detailTypes'
import type { Member } from '@/components/workitems/listTypes'
import type { Verdict } from '@/components/reviews/verdict'
import type { MemberRole } from '@/types'
import { can, memberRoles } from '@/lib/permissions'

// Scoped to both the Work Item and the signed-in user — a shared browser (or a handoff between
// accounts) must never surface one reviewer's drafted comments to another. No migration/cleanup of
// the old unscoped key is needed: it simply stops being read, and stays silently orphaned.
function reviewDraftKey(workItemId: string, userId: string): string {
  return `wi_review_${workItemId}_${userId}`
}

interface ReviewDraft {
  /** Bumped if the persisted shape ever changes — readPersistedJSON's validator rejects a mismatch
   * (or a pre-versioning draft) instead of handing back a shape the rest of this file assumes. */
  version: 1
  active: boolean
  pending: PendingCommentDraft[]
}

function isPendingCommentDraft(v: unknown): v is PendingCommentDraft {
  if (!v || typeof v !== 'object') return false
  const d = v as Record<string, unknown>
  return (
    typeof d.localId === 'string' &&
    typeof d.documentId === 'string' &&
    typeof d.content === 'string' &&
    (d.documentHash === undefined || typeof d.documentHash === 'string') &&
    (typeof d.lineNumber === 'number' || isTextQuoteAnchor(d.anchor))
  )
}

function isTextQuoteAnchor(v: unknown): v is TextQuoteAnchor {
  if (!v || typeof v !== 'object') return false
  const a = v as Record<string, unknown>
  return typeof a.exact === 'string' && a.exact.length > 0
}

function isValidReviewDraft(v: unknown): v is ReviewDraft {
  if (!v || typeof v !== 'object') return false
  const d = v as Record<string, unknown>
  return (
    d.version === 1 &&
    typeof d.active === 'boolean' &&
    Array.isArray(d.pending) &&
    d.pending.every(isPendingCommentDraft)
  )
}

const EMPTY_REVIEW_DRAFT: ReviewDraft = { version: 1, active: false, pending: [] }

function persistReviewDraft(draftKey: string, active: boolean, pending: PendingCommentDraft[]) {
  if (active || pending.length > 0) {
    writePersistedJSON<ReviewDraft>(draftKey, { version: 1, active, pending })
  } else {
    removePersisted(draftKey)
  }
}

/** Drops drafts whose document was removed, or (an older line draft) whose line number has fallen
 * past the document's current length (edited out from under the draft) — checked both at hydration
 * and just before submit so a stale draft can never silently post against a line that no longer
 * means what it did when the comment was drafted. A quote draft carries its own text and is kept. */
function dropStaleDrafts(
  pending: PendingCommentDraft[],
  docs: DetailDocument[]
): { valid: PendingCommentDraft[]; droppedCount: number } {
  const docsById = new Map(docs.map((d) => [d.id, d]))
  const valid = pending.filter((p) => {
    const doc = docsById.get(p.documentId)
    if (!doc) return false
    // An anchored draft (HTML or markdown) carries its own quote and has no line to go stale; the viewer
    // lists it under Whole document if the text is gone.
    if (p.anchor) return true
    if (typeof doc.content !== 'string') return true // not loaded — can't check line count, keep it
    const line = p.lineNumber
    return line !== undefined && line >= 1 && line <= doc.content.split('\n').length
  })
  return { valid, droppedCount: pending.length - valid.length }
}

let pendingIdCounter = 0
function nextPendingId(): string {
  pendingIdCounter += 1
  return `pending-${Date.now()}-${pendingIdCounter}`
}

interface PhoneHeaderMenuProps {
  projectId: string
  issueId: string
  status: string
  canEdit: boolean
  token: string
  workflowView: ReturnType<typeof useWorkflowViewSettled>['view']
  blockedMoves: Record<string, string>
  /** The reviewer's own verdict move, offered first (it is withheld from available-transitions). */
  reviewVerdict?: { toStatus: string; label: string; submit: () => Promise<void> }
  onStatusChanged: (status: string) => void
  onMissingFields: (keys: string[]) => void
  onAssign: () => void
}

/**
 * Below md the status control, assignee and link live in the properties panel behind the Details tab.
 * This puts the same moves in the header so a Work Item can be moved, assigned and shared without
 * leaving the document. Mounted on phones only; desktop keeps the header it has.
 */
function PhoneHeaderMenu({
  projectId,
  issueId,
  status,
  canEdit,
  token,
  workflowView,
  blockedMoves,
  reviewVerdict,
  onStatusChanged,
  onMissingFields,
  onAssign,
}: PhoneHeaderMenuProps) {
  const [busy, setBusy] = useState(false)
  const transitions = useAvailableTransitions(projectId, issueId, status, canEdit, token)

  async function move(toStatus: string, label: string) {
    const blocked = blockedMoves[toStatus]
    if (blocked) {
      toastError(blocked)
      return
    }
    setBusy(true)
    try {
      await apiPatch(`/api/v2/projects/${projectId}/work-items/${issueId}`, { status: toStatus }, token)
      onStatusChanged(toStatus)
      onMissingFields([])
      toastSuccess(`${label}: now ${statusMeta(workflowView, toStatus).label}`)
    } catch (err) {
      const missing = (err as { missingFields?: string[] })?.missingFields
      if (missing?.length) onMissingFields(missing)
      toastError(apiErrorMessage(err, 'Failed to update status'))
    } finally {
      setBusy(false)
    }
  }

  async function verdict() {
    if (!reviewVerdict) return
    setBusy(true)
    try {
      await reviewVerdict.submit()
    } catch (err) {
      toastError(apiErrorMessage(err, 'Could not record your approval'))
    } finally {
      setBusy(false)
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href)
      toastSuccess('Link copied')
    } catch {
      toastError('Could not copy the link')
    }
  }

  const hasMoves = canEdit && (transitions.length > 0 || !!reviewVerdict)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" aria-label="More actions" disabled={busy} className="max-md:min-h-11 max-md:min-w-11">
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {reviewVerdict && (
          <DropdownMenuItem onSelect={() => void verdict()} className="max-md:min-h-11">
            {reviewVerdict.label}
          </DropdownMenuItem>
        )}
        {canEdit &&
          transitions.map((t) => {
            const meta = statusMeta(workflowView, t.toStatus)
            const blocked = blockedMoves[t.toStatus]
            return (
              <DropdownMenuItem
                key={t.toStatus}
                disabled={!!blocked}
                title={blocked}
                onSelect={() => void move(t.toStatus, t.label || meta.label)}
                className="max-md:min-h-11"
              >
                <StatusBadge status={t.toStatus} category={meta.category} label={t.label || meta.label} className="mr-2" />
                {blocked && <span className="text-xs text-muted-foreground">{blocked}</span>}
              </DropdownMenuItem>
            )
          })}
        {hasMoves && <DropdownMenuSeparator />}
        {canEdit && (
          <DropdownMenuItem onSelect={onAssign} className="max-md:min-h-11">
            Assign
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => void copyLink()} className="max-md:min-h-11">
          Copy link
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * Work Item detail view, keyed by the Work Item UUID. The bound Workflow slug is passed in (drives the
 * status badge, the review bar, and the breadcrumb trail).
 */
export function WorkItemDetailView({
  projectId,
  workItemId,
  slug,
  hiddenWorkflow = false,
  initialItem,
}: {
  projectId: string
  workItemId: string
  slug: string
  /**
   * The item's Workflow is not in the sidebar list (a child under a PRD), so no list route exists for
   * it: the breadcrumb drops the Workflow crumb and the parent crumb is the way back.
   */
  hiddenWorkflow?: boolean
  /**
   * The Work Item as the route already fetched it (by-display returns the same view as by-id). When it
   * is for this `workItemId`, the item is not fetched a second time; edits still re-read it.
   */
  initialItem?: DetailIssue | null
}) {
  // Keep the legacy internal name — all /api/v1 sub-resource fetches are UUID-keyed on this id.
  const issueId = workItemId
  const { accessToken, user } = useAuth()
  const isDesktop = useIsDesktop()

  const seedItem = initialItem && initialItem.id === workItemId ? initialItem : null
  const [issue, setIssue] = useState<DetailIssue | null>(seedItem)
  // Workflow field keys the last refused status move said were empty; marked in the Details card.
  const [missingFields, setMissingFields] = useState<string[]>([])
  const [assets, setAssets] = useState<MediaAsset[]>([])
  // Edits to the slide text of a Creative this Post uses, newest first (Posts only; empty otherwise).
  const [contentChanges, setContentChanges] = useState<PostContentChange[]>([])
  const contentChangesWanted = useRef(false)
  // Bumped on every bundle-affecting change so the readiness card re-asks the server. The card reads a
  // derived answer (the gate's verdict), so it cannot know from props alone when that answer moved.
  const [preflightVersion, setPreflightVersion] = useState(0)
  // The publish gate's current refusal of the next move, from the readiness card, so the status menu
  // disables that move with the same reason instead of offering something the server will 422.
  const [gateBlock, setGateBlock] = useState<Record<string, string>>({})
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const router = useRouter()
  // Tags already in use in this project, for the editor's suggestions. Read from the Work Item list —
  // there is no separate tag registry, and a project's tags are exactly the ones on its items.
  const [knownTags, setKnownTags] = useState<string[]>([])
  const [reviewers, setReviewers] = useState<DetailReviewer[]>([])
  const [reviews, setReviews] = useState<DetailReview[]>([])
  const [roles, setRoles] = useState<MemberRole[]>(
    () => memberRoles(getMembersCacheEntry(projectId)?.find((m) => m.userId === user?.id))
  )
  // Non-fatal on their own — the page still renders — but a role read that silently fell back to
  // no roles, or a reviews list that silently stayed empty, would hide actions with no visible reason.
  // Both get a quiet inline notice at the top of the reading column instead.
  const [roleLoadError, setRoleLoadError] = useState(false)
  const [reviewsLoadError, setReviewsLoadError] = useState(false)
  // Seeded from the shared members cache (module -> localStorage) so the role and names are there on
  // revisit without waiting; the fetch below is the same in-flight request PermissionsProvider makes.
  const [allMembers, setAllMembers] = useState<Member[]>(() => (getMembersCacheEntry(projectId) as Member[] | undefined) ?? [])
  const [activeTab, setActiveTab] = useState<string>('')
  const [comments, setComments] = useState<Comment[]>([])
  // Only the item and its reviewers gate the page. Everything else fills in per section as it lands.
  const [loading, setLoading] = useState(true)
  const [commentsLoading, setCommentsLoading] = useState(true)
  const [membersLoading, setMembersLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // A child Work Item names its parent in the breadcrumb.
  const parent = useWorkItemRef(projectId, issue?.parentWorkItemId, accessToken ?? '')
  useEffect(() => { if (!loading && !error && issue) markPageReady('work-item-detail') }, [loading, error, issue])

  // ── Batch review mode (COND-22) ────────────────────────────────────────────
  const [reviewMode, setReviewMode] = useState(false)
  const [pendingComments, setPendingComments] = useState<PendingCommentDraft[]>([])
  const [reviewSubmitting, setReviewSubmitting] = useState(false)
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false)
  // A Post has no document to comment on, so a reviewer's verdict is Approve/Request changes straight
  // from the header rather than the document-review flow (batch comments, Start review, ReviewBar).
  const [changesModalOpen, setChangesModalOpen] = useState(false)
  const [changesText, setChangesText] = useState('')

  const statusTriggerRef = useRef<HTMLButtonElement>(null)
  const assigneeTriggerRef = useRef<HTMLButtonElement>(null)
  const hydratedDraftRef = useRef(false)

  // Scoped to this Work Item + the signed-in user; null until the user is known, which the hydration
  // effect below waits on rather than reading (and thus scoping) a draft too early.
  const draftKey = user?.id ? reviewDraftKey(issueId, user.id) : null

  // Display metadata for the Work Item's Workflow (resolved by the slug prop). Drives the status badge,
  // whether the review bar is offered, and the breadcrumb area/noun.
  const workflowSlug = slug
  const { view: workflowView, settled: workflowViewSettled } = useWorkflowViewSettled(projectId, workflowSlug, accessToken)

  const fetchComments = useCallback(async () => {
    if (!accessToken) return
    try {
      const data = await apiGet<Comment[]>(
        `/api/v2/projects/${projectId}/work-items/${issueId}/comments`,
        accessToken
      )
      setComments(data)
    } catch {
      // Non-fatal
    }
  }, [accessToken, projectId, issueId])

  // Suggestions come from what the project already uses, so tagging converges on a vocabulary rather
  // than accumulating near-duplicates nobody can filter by. Non-fatal: no suggestions is a fine state.
  // Downloads the project's whole Work Item list, so it runs only when the tag input is first used.
  const knownTagsRequested = useRef(false)
  const fetchKnownTags = useCallback(async () => {
    if (!accessToken || knownTagsRequested.current) return
    knownTagsRequested.current = true
    try {
      const items = await apiGet<{ tags?: string[] }[]>(
        `/api/v2/projects/${projectId}/work-items`,
        accessToken
      )
      setKnownTags([...new Set(items.flatMap((i) => i.tags ?? []))].sort())
    } catch {
      // Non-fatal — the field still accepts anything typed.
      knownTagsRequested.current = false
    }
  }, [accessToken, projectId])

  const fetchReviewers = useCallback(async () => {
    if (!accessToken) return
    const data = await apiGet<DetailReviewer[]>(
      `/api/v2/projects/${projectId}/work-items/${issueId}/reviewers`,
      accessToken
    )
    setReviewers(data)
  }, [accessToken, projectId, issueId])

  const fetchReviews = useCallback(async () => {
    if (!accessToken) return
    try {
      const data = await apiGet<DetailReview[]>(
        `/api/v2/projects/${projectId}/work-items/${issueId}/reviews`,
        accessToken
      )
      setReviews(data)
      setReviewsLoadError(false)
    } catch {
      // Non-fatal — the page still renders — but say so, since a silently empty reviews list would
      // otherwise read as "nobody has reviewed this" rather than "this couldn't be read".
      setReviewsLoadError(true)
    }
  }, [accessToken, projectId, issueId])

  const fetchAssets = useCallback(async () => {
    if (!accessToken) return
    try {
      const data = await apiGet<MediaAsset[]>(
        `/api/v2/projects/${projectId}/work-items/${issueId}/assets`,
        accessToken
      )
      // Not a readiness signal on its own: the first load of the list changes nothing the preflight
      // reads, and bumping the key here made it (and the destinations) refetch right after mounting.
      setAssets(data)
    } catch {
      // Non-fatal — the assets list simply renders nothing.
    }
  }, [accessToken, projectId, issueId])

  const fetchContentChanges = useCallback(async () => {
    if (!accessToken) return
    try {
      setContentChanges(await getContentChanges(projectId, issueId, accessToken))
    } catch {
      // Non-fatal — the "Changed since last review" card and the activity entries are simply absent.
    }
  }, [accessToken, projectId, issueId])

  // The list changed because someone uploaded, removed or replaced media: that is a bundle edit, so the
  // readiness card has to re-ask the server.
  const reloadAssetsAfterEdit = useCallback(async () => {
    await fetchAssets()
    if (contentChangesWanted.current) void fetchContentChanges()
    setPreflightVersion((v) => v + 1)
  }, [fetchAssets, fetchContentChanges])

  // Editing a Post's publish bundle can revert it out of Approved (PublishBundleGuard), so the status
  // chip and the review panel have to be re-read after the picker saves rather than assumed unchanged.
  const refreshIssueStatus = useCallback(async () => {
    if (!accessToken) return
    try {
      const data = await apiGet<DetailIssue>(
        `/api/v2/projects/${projectId}/work-items/${issueId}`,
        accessToken
      )
      setIssue(data)
    } catch {
      // Non-fatal — a stale chip corrects itself on the next load.
    }
    await fetchReviews()
    if (contentChangesWanted.current) void fetchContentChanges()
    setPreflightVersion((v) => v + 1)
  }, [accessToken, projectId, issueId, fetchReviews, fetchContentChanges])

  // Also the retry target for the "Couldn't load your role" notice - pulled out of the mount effect so
  // it can be re-run on its own without re-fetching everything else. Goes through the shared members
  // request (one GET /members for this page and PermissionsProvider together).
  const fetchMemberRole = useCallback(async () => {
    if (!accessToken) return
    try {
      const members = (await fetchMembersFresh(projectId, accessToken)) as Member[]
      setAllMembers(members)
      const currentMember = members.find((m) => m.userId === user?.id)
      if (currentMember) setRoles(memberRoles(currentMember))
      setRoleLoadError(false)
    } catch {
      // Defaults to no roles - the narrowest set - but that fallback hides actions with no visible
      // reason unless it is said out loud.
      setRoleLoadError(true)
    } finally {
      setMembersLoading(false)
    }
  }, [accessToken, projectId, user?.id])

  // Primary load: the item (skipped when the route handed it over) and its reviewers gate the page.
  useEffect(() => {
    if (!accessToken) return
    let cancelled = false
    async function loadPrimary() {
      try {
        const [issueData, reviewerData] = await Promise.all([
          seedItem
            ? Promise.resolve(seedItem)
            : apiGet<DetailIssue>(`/api/v2/projects/${projectId}/work-items/${issueId}`, accessToken!),
          apiGet<DetailReviewer[]>(
            `/api/v2/projects/${projectId}/work-items/${issueId}/reviewers`,
            accessToken!
          ),
        ])
        if (cancelled) return
        setIssue(issueData)
        setReviewers(reviewerData)
      } catch (err) {
        if (!cancelled) setError(apiErrorMessage(err, 'Failed to load work item'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void loadPrimary()
    return () => {
      cancelled = true
    }
  }, [accessToken, projectId, issueId, seedItem])

  // The document area's state and effects. Declared before the secondary load so documents are still
  // requested first, alongside the primary load.
  const documentArea = useWorkItemDocuments({
    projectId,
    issueId,
    accessToken,
    issue,
    comments,
    commentsLoading,
    activeTab,
    setActiveTab,
    editFlagAllowed: can(roles, 'issue.edit') && isDesktop && workflowViewSettled && !workflowDeclaresPublishTargets(workflowView),
    // A document added, saved, restored or deleted can move the status and make verdicts stale, and its comment threads go or return.
    onDocumentsChanged: () => {
      void refreshIssueStatus()
      void fetchReviewers().catch(() => {})
      void fetchComments()
    },
  })
  const { documents, documentsLoading } = documentArea

  // Secondary sections start in parallel with the primary load - none waits on another or gates the page.
  useEffect(() => {
    if (!accessToken) return
    setCommentsLoading(true)
    setMembersLoading(true)
    void fetchComments().finally(() => setCommentsLoading(false))
    void fetchReviews()
    void fetchAssets()
    void fetchMemberRole()
  }, [accessToken, fetchComments, fetchReviews, fetchAssets, fetchMemberRole])

  const mediaAssets = useMemo(() => assets.filter((a) => a.kind === 'file'), [assets])

  const canReview = can(roles, 'review.submit')
  // Assigned AND still able to review: a member who lost the Reviewer role keeps the assignment row
  // but no longer gets the review actions.
  const isAssignedReviewer = reviewers.some((r) => r.userId === user?.id) && canReview
  // False until the role resolves (or if it failed to load), which hides actions - roleLoadError says
  // so out loud rather than leaving a silent gap.
  const canEdit = can(roles, 'issue.edit')
  const canManage = can(roles, 'issue.assignReviewers')

  // Review is only relevant when the current status has an outgoing review-gated transition. When it
  // doesn't, the review bar and the assign-reviewer affordance are both hidden.
  const reviewActive = issue ? statusHasReviewGate(workflowView, issue.status) : false
  const reviewGate = issue ? reviewGateForStatus(workflowView, issue.status) : undefined
  const reviewOutcomes = reviewGate?.reviewOutcomes

  const assignedIds = new Set(reviewers.map((r) => r.userId))
  // When the gating transition needs a reviewer other than the author, the author is not offered:
  // their approval would not count, so assigning them could only strand the item.
  const gateNeedsIndependent = !!reviewGate?.requireIndependentReviewer
  const assignableReviewers = allMembers.filter(
    (m) =>
      can(memberRoles(m), 'review.submit') &&
      !assignedIds.has(m.userId) &&
      !(gateNeedsIndependent && issue?.createdBy && m.userId === issue.createdBy)
  )

  // Whether this Workflow publishes anywhere. Decided from the Workflow's own declaration, so the page
  // never asks the server a question (the preflight) whose answer it already holds for every issue.
  const publishing = workflowDeclaresPublishTargets(workflowView)
  // A Post's title goes out with it on some platforms and an approval does not cover a later change to it, so on a
  // publishing Workflow it is edited only where the caption and media are: before review.
  const titleEditable = canEdit && workflowViewSettled && !(publishing && isUnderReviewOrLater(workflowView, issue?.status))
  const itemProperties = useMemo(() => workflowProperties(workflowView, workflowViewSettled), [workflowView, workflowViewSettled])
  useEffect(() => {
    contentChangesWanted.current = publishing
    if (publishing && accessToken) void fetchContentChanges()
  }, [publishing, accessToken, fetchContentChanges])
  const changeSinceReview = publishing
    ? changedSinceLastReview(contentChanges, issue?.currentReviewRound, reviews)
    : null

  // The Post's one primary action — lifted here so the header (PublishReadinessAction) and the
  // Destinations panel read the one poll of the server and share the one reviewer-picker dialog,
  // instead of each asking on its own.
  const readiness = usePublishReadiness({
    projectId,
    workItemId: issueId,
    token: accessToken ?? '',
    status: issue?.status ?? '',
    canEdit,
    workflowView,
    // Not before the item is in: its status is an input, and asking with an empty one then again with
    // the real one doubled the request on mount.
    enabled: publishing && issue !== null,
    refreshKey: preflightVersion,
    onStatusChanged: (s) => {
      setIssue((prev) => (prev ? { ...prev, status: s } : prev))
      void refreshIssueStatus()
    },
    // The gate's refusal of the next move, so the status menu disables that move with the same reason.
    onPreflight: (p) =>
      setGateBlock(!p.ready && p.nextTransition && p.blockers[0] ? { [p.nextTransition.to]: p.blockers[0].message } : {}),
    reviewers: reviewers.map((r) => ({ userId: r.userId, name: r.name, email: r.email })),
    eligibleReviewers: assignableReviewers.map((m) => ({ userId: m.userId, name: m.name, email: m.email })),
    onAssignReviewer: handleAssignReviewer,
    onUnassignReviewer: handleUnassignReviewer,
  })

  // The author of an item whose gate needs someone else cannot approve it: the server refuses, so the
  // button is withheld with the reason rather than offered and failed. Comment / request changes stay.
  const needsIndependent = gateNeedsIndependent || !!readiness.preflight?.review?.requireIndependentReviewer
  const authorBlocked = needsIndependent && !!issue?.createdBy && issue.createdBy === user?.id
  const authorBlockedReason = 'This Workflow needs a reviewer other than the author'

  // Where the Post goes and where each destination is: the Destinations panel's state, consuming the
  // preflight above rather than polling its own. Called unconditionally (hooks), fetching nothing for a
  // Workflow that does not publish. It also feeds the TikTok consent gate the status controls read.
  const destinations = usePostDestinations({
    projectId,
    workItemId: issueId,
    token: accessToken ?? '',
    enabled: publishing && issue !== null,
    status: issue?.status ?? '',
    workflowView,
    assets: mediaAssets,
    caption: issue?.description ?? null,
    preflight: readiness.preflight,
    refreshKey: preflightVersion,
    onChanged: refreshIssueStatus,
    // Consent is one of the gate's inputs, so the readiness state has to ask again.
    onConsentChanged: () => setPreflightVersion((v) => v + 1),
  })

  // Hydrate any in-progress review draft for this Work Item + user (localStorage) once the data
  // needed to judge it has actually loaded — a page refresh mid-review doesn't lose pending comments,
  // but a draft that no longer applies (the Work Item moved on, the user lost their reviewer seat) is
  // discarded with a toast instead of silently restored, and drafts on a document that changed or
  // disappeared are dropped rather than counted invisibly. Runs once per mount. Mutation call sites
  // elsewhere persist directly rather than watching this state reactively, so there's no race with
  // this one-time read.
  useEffect(() => {
    if (hydratedDraftRef.current) return
    if (loading || documentsLoading || !workflowView || !draftKey) return
    hydratedDraftRef.current = true

    const draft = readPersistedJSON<ReviewDraft>(draftKey, EMPTY_REVIEW_DRAFT, isValidReviewDraft)
    if (!draft.active && draft.pending.length === 0) return

    if (!(isAssignedReviewer && reviewActive)) {
      removePersisted(draftKey)
      toastError('Review draft discarded — the work item moved on')
      return
    }

    const { valid, droppedCount } = dropStaleDrafts(draft.pending, documents)
    if (droppedCount > 0) {
      toastError(
        `${droppedCount} draft comment${droppedCount !== 1 ? 's' : ''} discarded — the referenced document changed`
      )
    }
    setReviewMode(draft.active)
    setPendingComments(valid)
    persistReviewDraft(draftKey, draft.active, valid)
  }, [loading, documentsLoading, workflowView, draftKey, isAssignedReviewer, reviewActive, documents])

  async function handleUnassignReviewer(userId: string) {
    if (!accessToken) return
    try {
      await apiDelete(
        `/api/v2/projects/${projectId}/work-items/${issueId}/reviewers/${userId}`,
        accessToken
      )
      await fetchReviewers()
    } catch (err) {
      toastError(apiErrorMessage(err, 'Failed to remove reviewer'))
    }
  }

  async function handleAssignReviewer(userId: string) {
    if (!accessToken) return
    try {
      await apiPost(
        `/api/v2/projects/${projectId}/work-items/${issueId}/reviewers`,
        { userId },
        accessToken
      )
      await fetchReviewers()
    } catch (err) {
      toastError(apiErrorMessage(err, 'Failed to add reviewer'))
    }
  }

  // ── Batch review mode actions ───────────────────────────────────────────────

  function startReview() {
    setReviewMode(true)
    if (draftKey) persistReviewDraft(draftKey, true, pendingComments)
  }

  function addPendingComment(
    documentId: string,
    where: { lineNumber: number } | { anchor: TextQuoteAnchor },
    content: string,
    documentHash?: string
  ) {
    const next = [
      ...pendingComments,
      { localId: nextPendingId(), documentId, ...where, content, ...(documentHash ? { documentHash } : {}) },
    ]
    setPendingComments(next)
    if (draftKey) persistReviewDraft(draftKey, reviewMode, next)
  }

  function editPendingComment(localId: string, content: string) {
    const next = pendingComments.map((p) => (p.localId === localId ? { ...p, content } : p))
    setPendingComments(next)
    if (draftKey) persistReviewDraft(draftKey, reviewMode, next)
  }

  function removePendingComment(localId: string) {
    const next = pendingComments.filter((p) => p.localId !== localId)
    setPendingComments(next)
    if (draftKey) persistReviewDraft(draftKey, reviewMode, next)
  }

  function discardReview() {
    setReviewMode(false)
    setPendingComments([])
    if (draftKey) removePersisted(draftKey)
    setCancelConfirmOpen(false)
  }

  function handleCancelReview() {
    if (pendingComments.length > 0) {
      setCancelConfirmOpen(true)
    } else {
      discardReview()
    }
  }

  // `inline`: the ReviewBar calls this and shows its own inline error with a Retry, so a failure is
  // thrown to it rather than also toasted.
  async function handleSubmitReview(verdict: Verdict, summary: string, opts?: { inline?: boolean }) {
    if (!accessToken) return
    setReviewSubmitting(true)
    try {
      // Drop drafts whose document changed out from under them before posting anything — a stale
      // draft should never silently count toward (or block) the batch.
      const { valid: toSubmit, droppedCount } = dropStaleDrafts(pendingComments, documents)
      if (droppedCount > 0) {
        setPendingComments(toSubmit)
        if (draftKey) persistReviewDraft(draftKey, true, toSubmit)
        toastError(
          `${droppedCount} draft comment${droppedCount !== 1 ? 's' : ''} discarded — the referenced document changed`
        )
      }

      const results = await Promise.allSettled(
        toSubmit.map((p) =>
          apiPost(
            `/api/v2/projects/${projectId}/comments`,
            {
              target: { workItemId: issueId, documentId: p.documentId },
              content: p.content,
              ...(p.anchor ? { anchor: p.anchor } : { lineNumber: p.lineNumber }),
              // The version it was written against, even if the document has changed since.
              ...(p.documentHash ? { documentHash: p.documentHash } : {}),
            },
            accessToken
          )
        )
      )
      const succeeded = toSubmit.filter((_, i) => results[i].status === 'fulfilled')
      const failed = toSubmit.filter((_, i) => results[i].status === 'rejected')

      // Whatever posted is gone for good — clear it from pending (and the persisted draft) and pull
      // the fresh comments so they show up, regardless of what the verdict POST below does. Otherwise
      // a retry after a failed verdict POST would re-post everything that already succeeded.
      if (succeeded.length > 0) {
        setPendingComments(failed)
        if (draftKey) persistReviewDraft(draftKey, true, failed)
        await fetchComments()
      }

      if (failed.length > 0) {
        const partialMessage = `${failed.length} of ${toSubmit.length} comment${toSubmit.length !== 1 ? 's' : ''} failed to post — they're still pending`
        if (opts?.inline) throw new ReviewSubmitError(partialMessage)
        toastError(partialMessage)
        return
      }

      await apiPost(
        `/api/v2/projects/${projectId}/work-items/${issueId}/reviews`,
        { verdict, body: summary || undefined },
        accessToken
      )
      setPendingComments([])
      setReviewMode(false)
      if (draftKey) removePersisted(draftKey)
      toastSuccess('Review submitted')
      // The verdict may have moved the item — approval schedules a Post, a request for changes sends
      // it back — so re-read the item, not just the reviews, or the status chip and its menu stay on
      // the old status until a reload. refreshIssueStatus re-reads the reviews too.
      await Promise.all([fetchReviewers(), refreshIssueStatus()])
    } catch (err) {
      if (err instanceof ReviewSubmitError) throw err
      const message = apiErrorMessage(err, 'Failed to submit review')
      if (opts?.inline) throw new ReviewSubmitError(message)
      toastError(message)
    } finally {
      setReviewSubmitting(false)
    }
  }

  // ── Command palette integration ──────────────────────────────────────────────
  // On mobile the properties panel (where both triggers live) is hidden unless the Details tab is
  // active — switch to it first so the trigger is actually visible/interactive before opening it. A
  // rAF gives the tab-switch re-render (and the CSS `hidden` → `block` flip) a chance to land before
  // openMenuTrigger dispatches its pointerdown. Desktop already shows the panel regardless of tab, so
  // this is a no-op there beyond the (harmless) tab-state change.
  // In full view the switch would close it and restart an open editor, so it waits until the edit is finished.
  const editingInFullView = useRef(false)
  useEffect(() => {
    editingInFullView.current = documentArea.fullViewOpen && documentArea.editingDocId !== null
  }, [documentArea.fullViewOpen, documentArea.editingDocId])
  function openPanelTrigger(ref: React.RefObject<HTMLButtonElement | null>) {
    if (editingInFullView.current) {
      toastError('Save or cancel your edits first')
      return
    }
    setActiveTab('details')
    requestAnimationFrame(() => openMenuTrigger(ref.current))
  }

  useEffect(() => {
    if (!issue) return
    // Both triggers live in the properties panel; a read-only member only ever sees a read-only status
    // indicator and no AssigneeCell at all (see WorkItemPropertiesPanel), so neither action has a
    // live target to open for that role.
    const canChangeStatusOrAssign = canEdit
    return registerPaletteActions({
      group: 'Work item',
      actions: [
        ...(canChangeStatusOrAssign
          ? [
              {
                id: 'wi-change-status',
                label: 'Change status',
                perform: () => openPanelTrigger(statusTriggerRef),
              },
              {
                id: 'wi-assign',
                label: 'Assign',
                perform: () => openPanelTrigger(assigneeTriggerRef),
              },
            ]
          : []),
        // Start review only exists for a Work Item that has documents to comment on — a Post with none
        // gets Approve/Request changes in the header instead (see headerActions below).
        ...(reviewActive && isAssignedReviewer && !reviewMode && documents.length > 0
          ? [{ id: 'wi-start-review', label: 'Start review', perform: startReview }]
          : []),
      ],
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issue, canEdit, reviewActive, isAssignedReviewer, reviewMode, documents.length])

  const creatorName = issue?.createdBy
    ? allMembers.find((m) => m.userId === issue.createdBy)?.name
    : issue?.createdByLabel

  if (loading) {
    return <WorkItemDetailSkeleton />
  }

  if (error) {
    return (
      <PageContainer>
        <div className="flex items-center justify-center h-64 text-destructive">Error: {error}</div>
      </PageContainer>
    )
  }

  if (!issue) return null

  // Breadcrumb trail: area (non-link) › pluralized noun (link to the Workflow list) › this Work Item's id.
  const crumbs: Crumb[] = []
  if (!hiddenWorkflow && workflowView?.area) crumbs.push({ label: humanizeId(workflowView.area) })
  if (!hiddenWorkflow && workflowView?.noun) {
    crumbs.push({
      label: pluralizeNoun(workflowView.noun),
      href: workItemListPath(projectId, workflowView.area ?? slug, workflowView.noun),
    })
  }
  // Dropped only when the parent failed to load; while it loads the crumb just arrives later.
  if (parent.ref) crumbs.push({ label: `↳ ${parent.ref.displayId}`, href: parent.ref.href })
  crumbs.push({ label: issue.displayId ?? issue.title })

  const byline = creatorName
    ? `Created by ${creatorName}${issue.updatedAt ? ` · updated ${timeAgo(issue.updatedAt)}` : ''}`
    : issue.updatedAt
      ? `Updated ${timeAgo(issue.updatedAt)}`
      : undefined

  // The Plan tab: a PRD's children as a tree or a dependency graph. Offered once there is a plan to show,
  // and for any PRD so the empty state can point at /conductor:breakdown.
  const showPlan = (issue.childCount ?? 0) > 0 || issue.type === 'PRD'
  const onPlan = showPlan && activeTab === 'plan'

  // The reviewer's approve, where the doer's moves are. Outside review mode only: in it the bar at the
  // bottom is the place, with the pending comments and the summary.
  const approveVerdict =
    reviewActive && isAssignedReviewer && !reviewMode && !authorBlocked && reviewGate && reviewOutcomes?.includes('approve')
      ? { toStatus: reviewGate.to, label: 'Approve', submit: () => handleSubmitReview('APPROVED', '') }
      : undefined

  let tabContent: React.ReactNode = null
  if (activeTab === 'activity') {
    tabContent = commentsLoading ? (
      <div className="space-y-3" aria-busy="true" aria-label="Loading activity">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-16 w-full" />
      </div>
    ) : (
      <ActivityTab comments={comments} reviews={reviews} contentChanges={publishing ? contentChanges : []} />
    )
  } else if (onPlan) {
    tabContent = <PlanTab projectId={projectId} workItemId={issueId} token={accessToken!} canEdit={canEdit} />
  }

  // The bar offers Approve / Request changes by who the reviewer is and what the gate allows; mounting
  // it before the role, the Workflow and the assignment are known would flash the wrong set.
  const reviewerStateKnown = !membersLoading && workflowViewSettled
  const reviewBar = !reviewerStateKnown ? null : (
    <>
      {authorBlocked && (
        <p className="px-4 py-1 text-xs text-muted-foreground">{authorBlockedReason}</p>
      )}
    <ReviewBar
      pendingCount={pendingComments.length}
      commentable={documents.length > 0}
      reviewOutcomes={authorBlocked ? reviewOutcomes?.filter((o) => o !== 'approve') : reviewOutcomes}
      submitting={reviewSubmitting}
      onSubmit={(verdict, summary) => handleSubmitReview(verdict, summary, { inline: true })}
      onCancel={handleCancelReview}
    />
    </>
  )

  const hasDocuments = documents.length > 0
  // A Work Item with documents keeps the document-review flow (Start review, the batch comment bar).
  // One with none — a Post — has nothing to comment on, so its reviewer's verdict is Approve/Request
  // changes right in the header instead.
  const docReviewAction = reviewActive && isAssignedReviewer && hasDocuments && (
    reviewMode ? (
      <span className="text-sm text-muted-foreground">Reviewing…</span>
    ) : (
      <Button size="sm" onClick={startReview}>
        Start review
      </Button>
    )
  )
  // Approving behind an unmet gate records a verdict the Workflow cannot act on, so it waits until the
  // gate is satisfied; the readiness sentence beside it says what has to change. Request changes is
  // exactly what an unmet gate calls for and stays available.
  const gateReady = !publishing || readiness.preflight?.ready !== false
  const reviewerActs = reviewActive && isAssignedReviewer && !hasDocuments
  const noDocReviewActions = reviewerActs && (
    <>
      {authorBlocked && <span className="text-xs text-muted-foreground">{authorBlockedReason}</span>}
      <Button variant="outline" size="sm" onClick={() => setChangesModalOpen(true)} disabled={reviewSubmitting}>
        Request changes
      </Button>
      <Button size="sm" onClick={() => void handleSubmitReview('APPROVED', '')} disabled={reviewSubmitting || !gateReady || authorBlocked}
        title={authorBlocked ? authorBlockedReason : undefined}
      >
        Approve
      </Button>
    </>
  )
  // A Post's header: the readiness sentence and the one primary move (or the reviewer's verdict pair),
  // then a More menu with every other move the Workflow allows from here, and Delete. Everything else
  // keeps the header it had.
  const moreMenu = publishing ? (
    <WorkItemMoreMenu
      projectId={projectId}
      issueId={issueId}
      currentStatus={issue.status}
      canEdit={canEdit}
      token={accessToken!}
      workflowView={workflowView}
      blockedMoves={gateBlock}
      excludeStatus={readiness.next?.to ?? null}
      onStatusChanged={(s) => {
        setIssue((prev) => (prev ? { ...prev, status: s } : prev))
        void refreshIssueStatus()
      }}
      onDelete={canEdit ? () => setDeleteOpen(true) : undefined}
      noun={workflowView?.noun ?? 'item'}
      extraItems={
        destinations.failedCount > 0 ? (
          <DropdownMenuItem onClick={() => void destinations.actions.retry()} className="cursor-pointer">
            Retry failed destinations
          </DropdownMenuItem>
        ) : undefined
      }
    />
  ) : null
  const phoneMenu = !isDesktop && !publishing ? (
    <PhoneHeaderMenu
      projectId={projectId}
      issueId={issueId}
      status={issue.status}
      canEdit={canEdit}
      token={accessToken!}
      workflowView={workflowView}
      blockedMoves={gateBlock}
      reviewVerdict={approveVerdict}
      onStatusChanged={(s) => setIssue((prev) => (prev ? { ...prev, status: s } : prev))}
      onMissingFields={setMissingFields}
      onAssign={() => openPanelTrigger(assigneeTriggerRef)}
    />
  ) : null
  const hasHeaderActions = Boolean(docReviewAction) || Boolean(noDocReviewActions) || Boolean(phoneMenu)
  const headerActions = publishing ? (
    <PostHeaderActions
      readiness={readiness}
      sandboxTikTok={destinations.sandboxTikTok}
      reviewerActs={Boolean(reviewerActs)}
      reviewSubmitting={reviewSubmitting}
      gateReady={gateReady}
      onApprove={() => void handleSubmitReview('APPROVED', '')}
      onRequestChanges={() => setChangesModalOpen(true)}
      menu={moreMenu}
    />
  ) : hasHeaderActions ? (
    <div className="flex flex-wrap items-center gap-2">
      {docReviewAction}
      {noDocReviewActions}
      {phoneMenu}
    </div>
  ) : undefined

  async function deleteItem() {
    if (!accessToken || !issue) return
    setDeleting(true)
    try {
      // The confirm dialog above says a published post stays live; passing confirmLive is that confirmation.
      await apiDelete(`/api/v2/projects/${projectId}/work-items/${issueId}?confirmLive=true`, accessToken)
      toastSuccess(`${workflowView?.noun ?? 'Item'} deleted`)
      router.push(workItemListPath(projectId, workflowView?.area ?? slug, workflowView?.noun ?? 'items'))
    } catch (err) {
      toastError(apiErrorMessage(err, `Could not delete this ${(workflowView?.noun ?? 'item').toLowerCase()}`))
      setDeleting(false)
      setDeleteOpen(false)
    }
  }

  function submitRequestedChanges() {
    // handleSubmitReview reports its own failure by toast and leaves everything as it was — the modal
    // closes here regardless so the reviewer isn't left staring at a submitted form, and can reopen it
    // to try again if the toast said it did not go through.
    void handleSubmitReview('CHANGES_REQUESTED', changesText)
    setChangesModalOpen(false)
    setChangesText('')
  }

  return (
    <TikTokPublishGateProvider reason={destinations.tiktokBlockedReason}>
      <PageContainer>
        <PageHeader
          breadcrumbs={crumbs}
          title={
            <WorkItemTitle
              projectId={projectId}
              workItemId={issueId}
              token={accessToken!}
              title={issue.title}
              canEdit={titleEditable}
              onSaved={(title) => setIssue((prev) => (prev ? { ...prev, title } : prev))}
            />
          }
          status={<StatusBadge status={issue.status} {...statusMeta(workflowView, issue.status)} />}
          description={byline}
          actions={headerActions}
        />

        <WorkItemDocumentPane
          documents={documentArea}
          projectId={projectId}
          workItemId={issueId}
          displayId={issue.displayId}
          token={accessToken!}
          userId={user?.id ?? ''}
          userName={user?.displayName || user?.name}
          roles={roles}
          canEdit={canEdit}
          publishing={publishing}
          noun={workflowView?.noun}
          comments={comments}
          fetchComments={fetchComments}
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          showPlan={showPlan}
          tabContent={tabContent}
          reviewMode={reviewMode}
          reviewBar={reviewBar}
          pendingComments={pendingComments}
          onAddPendingComment={(documentId, anchor, text, documentHash) =>
            addPendingComment(documentId, { anchor }, text, documentHash)}
          onEditPendingComment={editPendingComment}
          onRemovePendingComment={removePendingComment}
          mainHeader={
            <>
              {roleLoadError && (
                <Alert variant="warning">
                  <div className="flex items-center justify-between gap-3">
                    <span>Couldn&rsquo;t load your role, so some actions are hidden.</span>
                    <Button variant="link" size="sm" className="h-auto p-0" onClick={() => void fetchMemberRole()}>
                      Retry
                    </Button>
                  </div>
                </Alert>
              )}
              {reviewsLoadError && (
                <Alert variant="warning">
                  <div className="flex items-center justify-between gap-3">
                    <span>Couldn&rsquo;t load the reviews.</span>
                    <Button variant="link" size="sm" className="h-auto p-0" onClick={() => void fetchReviews()}>
                      Retry
                    </Button>
                  </div>
                </Alert>
              )}
            </>
          }
          renderMainFooter={({ historyMode }) => (
            <>
              {/* A Post: where it goes and where each destination is, then what it says and shows.
                  Everything Post-specific lives in PostDetailBody; the engineering column below is
                  untouched by it. */}
              {activeTab !== 'activity' && !onPlan && publishing && !historyMode && (
                <PostDetailBody
                  projectId={projectId}
                  workItemId={issueId}
                  token={accessToken!}
                  status={issue.status}
                  workflowView={workflowView}
                  userId={user?.id}
                  canEdit={canEdit}
                  description={issue.description}
                  scheduledFor={issue.scheduledFor}
                  scheduleTimezone={issue.scheduleTimezone}
                  publishOnApproval={issue.publishOnApproval}
                  assets={mediaAssets}
                  destinations={destinations}
                  contentChange={changeSinceReview}
                  reviewerFix={reviewActive && isAssignedReviewer}
                  onTextChanged={async () => {
                    // A text edit re-attaches new slides to the Post and may move it back to review.
                    await refreshIssueStatus()
                    await reloadAssetsAfterEdit()
                  }}
                  onCaptionSaved={(description) => {
                    setIssue((prev) => (prev ? { ...prev, description } : prev))
                    // A caption edit is a bundle edit, so the server may have reverted the item and
                    // revoked a hand-off. Re-read rather than assume.
                    void refreshIssueStatus()
                  }}
                  onAssetsChanged={reloadAssetsAfterEdit}
                  onScheduleChanged={(scheduledFor, scheduleTimezone, publishOnApproval) => {
                    setIssue((prev) =>
                      prev
                        ? { ...prev, scheduledFor, scheduleTimezone, ...(publishOnApproval === undefined ? {} : { publishOnApproval }) }
                        : prev
                    )
                    // The schedule is not frozen content: a change keeps the approval, and on a scheduled
                    // Post re-times its destinations in place. Re-read so the rows show the re-issued
                    // hand-offs rather than assuming.
                    void refreshIssueStatus()
                  }}
                />
              )}
              {/* The description, and the file assets that live with the copy they ship alongside — offered
                  only where the bound Workflow declares asset types, since the mint validates `type`
                  against exactly that list. */}
              {activeTab !== 'activity' && !onPlan && !publishing && !historyMode && (
                <>
                  <WorkItemDescriptionCard
                    projectId={projectId}
                    workItemId={issueId}
                    token={accessToken!}
                    userId={user?.id}
                    description={issue.description}
                    status={issue.status}
                    workflowView={workflowView}
                    isCaption={false}
                    canEdit={canEdit}
                    onSaved={(description) => {
                      setIssue((prev) => (prev ? { ...prev, description } : prev))
                      void refreshIssueStatus()
                    }}
                  />
                  {workflowView && ((workflowView.fields?.length ?? 0) > 0 || workflowView.dueLabel) && (
                    <WorkItemFieldsCard
                      projectId={projectId}
                      workItemId={issueId}
                      token={accessToken!}
                      workflowView={workflowView}
                      status={issue.status}
                      fields={issue.fields}
                      dueOn={issue.dueOn}
                      canEdit={canEdit}
                      missing={missingFields}
                      onSaved={(patch) => {
                        setIssue((prev) => (prev ? { ...prev, ...patch } : prev))
                        // Whatever was missing may be filled now; the next refused move says so again if not.
                        setMissingFields([])
                      }}
                    />
                  )}
                  {workflowSlug === 'CREATORS' && (
                    <CreatorResultsCard
                      projectId={projectId}
                      workItemId={issueId}
                      token={accessToken!}
                      status={issue.status}
                      fields={issue.fields}
                    />
                  )}
                  {(workflowView?.assetTypes?.length ?? 0) > 0 && (
                    <MediaUploadPanel
                      projectId={projectId}
                      workItemId={issueId}
                      token={accessToken!}
                      status={issue.status}
                      workflowView={workflowView}
                      assets={assets}
                      onUploaded={reloadAssetsAfterEdit}
                    />
                  )}
                </>
              )}
            </>
          )}
          renderAside={({ historyMode }) => (
          <aside
            id="wi-tabpanel-details"
            role="tabpanel"
            aria-labelledby={tabButtonId('details')}
            className={cn(
              'w-full lg:w-64 lg:shrink-0 border-border lg:border-l lg:pl-6',
              activeTab === 'details' ? 'block' : 'hidden lg:block',
              historyMode && 'hidden lg:hidden'
            )}
          >
            <WorkItemPropertiesPanel
              projectId={projectId}
              issueId={issueId}
              status={issue.status}
              canEdit={canEdit}
              token={accessToken!}
              workflowSlug={workflowSlug}
              onStatusChanged={(s) => setIssue((prev) => (prev ? { ...prev, status: s } : prev))}
              onMissingFields={setMissingFields}
              blockedMoves={gateBlock}
              reviewVerdict={approveVerdict}
              statusTriggerRef={statusTriggerRef}
              assignee={issue.assignee}
              members={allMembers}
              onAssigneeChanged={(a) => setIssue((prev) => (prev ? { ...prev, assignee: a } : prev))}
              assigneeTriggerRef={assigneeTriggerRef}
              reviewActive={reviewActive}
              reviewers={reviewers}
              reviews={reviews}
              canManage={canManage}
              tags={issue.tags ?? []}
              knownTags={knownTags}
              onKnownTagsNeeded={() => void fetchKnownTags()}
              onTagsChanged={(tags) => setIssue((prev) => (prev ? { ...prev, tags } : prev))}
              scheduledFor={issue.scheduledFor}
              scheduleTimezone={issue.scheduleTimezone}
              publishOnApproval={issue.publishOnApproval}
              onScheduleChanged={(scheduledFor, scheduleTimezone, publishOnApproval) => {
                setIssue((prev) =>
                  prev
                    ? { ...prev, scheduledFor, scheduleTimezone, ...(publishOnApproval === undefined ? {} : { publishOnApproval }) }
                    : prev
                )
                // The schedule is not frozen content: a change keeps the approval, and on a scheduled Post
                // re-times its destinations in place. Re-read so the readiness card and the outcome rows
                // show the re-issued hand-offs rather than assuming.
                void refreshIssueStatus()
              }}
              assignableReviewers={assignableReviewers}
              onAssignReviewer={handleAssignReviewer}
              onUnassignReviewer={handleUnassignReviewer}
              assets={assets}
              noun={workflowView?.noun ?? 'item'}
              onDelete={() => setDeleteOpen(true)}
              showSchedule={!publishing}
              properties={itemProperties}
              delivery={issue}
              deliveryParent={parent}
              onDeliveryChanged={(patch) => setIssue((prev) => (prev ? { ...prev, ...patch } : prev))}
            />
          </aside>
          )}
        />

        <ConfirmModal
          open={deleteOpen}
          title={`Delete this ${(workflowView?.noun ?? 'item').toLowerCase()}?`}
          description={
            publishing
              ? 'This removes it from Conductor only. Anything already published stays live on the platform; a post handed to Facebook or YouTube for a later time is taken back.'
              : 'This removes it from Conductor, with its documents and comments.'
          }
          confirmLabel="Delete"
          busyLabel="Deleting…"
          busy={deleting}
          cancelLabel="Keep it"
          onConfirm={() => void deleteItem()}
          onCancel={() => {
            if (!deleting) setDeleteOpen(false)
          }}
        />

        <ConfirmModal
          open={cancelConfirmOpen}
          title="Discard pending comments?"
          description={`You have ${pendingComments.length} unsaved comment${pendingComments.length !== 1 ? 's' : ''} that will be lost.`}
          cancelLabel="Keep reviewing"
          confirmLabel="Discard"
          onConfirm={discardReview}
          onCancel={() => setCancelConfirmOpen(false)}
        >
          <p className="text-sm text-muted-foreground">This can&apos;t be undone.</p>
        </ConfirmModal>

        <Modal
          open={changesModalOpen}
          onOpenChange={(open) => {
            if (!reviewSubmitting) setChangesModalOpen(open)
          }}
          title="What needs to change?"
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setChangesModalOpen(false)} disabled={reviewSubmitting}>
                Cancel
              </Button>
              <Button
                onClick={submitRequestedChanges}
                disabled={reviewSubmitting || changesText.trim().length === 0}
              >
                {reviewSubmitting ? 'Submitting…' : 'Request changes'}
              </Button>
            </div>
          }
        >
          <Textarea
            autoFocus
            required
            rows={4}
            value={changesText}
            onChange={(e) => setChangesText(e.target.value)}
            placeholder={`What needs to change before this ${(workflowView?.noun ?? 'item').toLowerCase()} can be approved?`}
            aria-label="What needs to change"
          />
        </Modal>
      </PageContainer>
    </TikTokPublishGateProvider>
  )
}
