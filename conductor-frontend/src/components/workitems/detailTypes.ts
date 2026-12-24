// Shared shapes for the Work Item detail surface (WorkItemDetailView, WorkItemPropertiesPanel,
// ReviewBar, ActivityTab) — split out so the properties panel and review bar don't each redeclare the
// same Issue/Reviewer/Review/Document fields as WorkItemDetailView.

import type { Issue } from '@/components/workitems/listTypes'
import type { Verdict } from '@/components/reviews/verdict'

// Reuses the list surface's Issue shape (id/title/type/status/displayId/assignee/workflow) rather
// than redeclaring it — createdAt/updatedAt are widened to optional (the detail fetch may omit them)
// and description/createdBy/createdByLabel are detail-only additions.
export interface DetailIssue extends Omit<Issue, 'createdAt' | 'updatedAt'> {
  description?: string
  createdBy?: string
  // Machine actor's display label (e.g. "Agent (ceo)"), set only when createdBy is null — see
  // WorkItemResponse.createdByLabel in openapi-v2.yaml. Byline falls back to this when there's no
  // human creator to resolve.
  createdByLabel?: string
  createdAt?: string
  updatedAt?: string
  /** Values for the typed fields the bound Workflow declares, keyed by field key. */
  fields?: Record<string, unknown> | null
  /** Calendar date (yyyy-MM-dd) this item is due, or null. */
  dueOn?: string | null
  /** The review round a Post is in (rises when its bundle changes in review). Absent from an older server. */
  currentReviewRound?: number | null
}

export interface DetailDocument {
  id: string
  filename: string
  /** Names it had before a rename (list response only), so an old `?doc=` link still opens it. */
  pastFilenames?: string[]
  contentType: string
  content?: string
  /** Hash of the stored content; the version a comment is written against. Null on an older server or a binary. */
  contentHash?: string | null
  storageUrl?: string
  storageUrlExpiresAt?: string
}

export interface DetailReviewer {
  userId: string
  name: string
  email: string
  avatarUrl?: string
  /**
   * Not returned by the reviewers endpoint, which carries assignment only. Read the verdict off
   * `DetailReview` instead — anything counting approvals from here counts zero.
   */
  reviewVerdict?: Verdict
}

/** A document that differs from what a verdict was cast against (COND-174). Versions are absent where they do not apply. */
export interface ChangedDocument {
  documentId: string
  filename: string
  change: 'changed' | 'added' | 'removed'
  fromVersion?: number | null
  toVersion?: number | null
}

export interface DetailReview {
  reviewerId: string
  name: string
  avatarUrl?: string
  verdict: Verdict
  body?: string
  submittedAt: string
  /**
   * Whether this review still describes the item as it stands, and so still counts toward the review
   * gate. False for one cast in an earlier review round, or against a different publish bundle —
   * changing a Post's caption, schedule, targets or media withdraws an approval. Absent from an older
   * server, where it is treated as standing so the count degrades to the pre-existing behaviour rather
   * than reading zero.
   */
  current?: boolean
  /** True when a document changed since this verdict; absent from an older server (treated as not stale). */
  stale?: boolean
  changedDocuments?: ChangedDocument[]
}
