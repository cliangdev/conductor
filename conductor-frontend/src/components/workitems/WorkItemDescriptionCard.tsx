'use client'

// A Work Item's description, and a way to change it.
//
// It exists because there was no way to. Nothing in the frontend PATCHed `description`, which for a
// publishing Workflow is not a note — it is the caption. `PostPublishScheduler` sends
// `post.getDescription()` to the platform as the post's text, so the words that go out to Facebook,
// Instagram, YouTube or TikTok could not be written or corrected in a browser at all.
//
// The label follows the Workflow: "Caption" where the item publishes, "Description" everywhere else.
// Calling it Description on a Post would understate it — that field IS the post.

import { useState } from 'react'
import { Pencil } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardHeader } from '@/components/ui/card'
import { Lock, TriangleAlert } from 'lucide-react'
import { useIsDesktop } from '@/lib/useBreakpoint'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import { DescriptionEditor } from '@/components/workitems/DescriptionEditor'
import { isApprovedOrLater, isUnderReviewOrLater } from '@/components/workitems/MediaUploadPanel'
import type { WorkflowView } from '@/types/workItem'

export interface WorkItemDescriptionCardProps {
  projectId: string
  workItemId: string
  token: string
  /** Whose browser draft unsaved text is kept as; with no user none is kept. */
  userId?: string | null
  description?: string | null
  status?: string
  workflowView?: WorkflowView
  /** True where the bound Workflow publishes — the field is then the caption, not a note. */
  isCaption: boolean
  canEdit: boolean
  onSaved: (description: string) => void
  /**
   * `card` (default) is its own Card. `section` renders bare — a header row and a body — inside a card
   * the caller owns, with the lock and the "sends it back for review" note as one quiet line each.
   */
  variant?: 'card' | 'section'
  /** The heading, when it should not simply be "Caption" / "Description". */
  title?: string
}

// A caption is the text that goes out to a platform, so it stays plain text with its line breaks as
// written. Every other description is markdown, through the renderer documents use: it escapes raw
// HTML and drops unsafe link schemes such as javascript:.
function DescriptionBody({
  description,
  isCaption,
  className = '',
}: {
  description: string
  isCaption: boolean
  className?: string
}) {
  if (isCaption) {
    return <p className={`whitespace-pre-wrap text-sm text-foreground ${className}`}>{description}</p>
  }
  // Written as plain text for a long time, so a single line break still starts a new line.
  return <MarkdownRenderer softBreaks content={description} className={`text-foreground ${className}`} />
}

export function WorkItemDescriptionCard({
  projectId,
  workItemId,
  token,
  userId,
  description,
  status,
  workflowView,
  isCaption,
  canEdit,
  onSaved,
  variant = 'card',
  title,
}: WorkItemDescriptionCardProps) {
  const [editing, setEditing] = useState(false)
  // The editor chosen when Edit was clicked, so resizing across md mid-edit does not swap editors.
  const [markdownPinned, setMarkdownPinned] = useState(false)
  const isDesktop = useIsDesktop()

  const label = isCaption ? 'Caption' : 'Description'
  const noun = workflowView?.noun?.toLowerCase() ?? 'item'
  // As the Workflow writes it. Lower-casing made the caption notice read "in review" next to the
  // media panel's "In Review" — one lock, two spellings of the same status.
  const statusLabel = workflowView?.statuses.find((s) => s.id === status)?.label ?? status ?? ''
  // Editing the caption is a publish-bundle change, so an approved item goes back for review and
  // anything already handed to a platform is taken back down. Said before the edit, not after it.
  // Exactly the review status. Past the gate an edit is still allowed and simply takes the approval
  // back (revertsOnEdit below) — that is COND-23's specified behaviour, and refusing there instead would
  // leave no way to fix an approved post at all.
  const frozen =
    isUnderReviewOrLater(workflowView, status) && !isApprovedOrLater(workflowView, status)
  const revertsOnEdit = isCaption && isApprovedOrLater(workflowView, status)

  // A non-publishing description is edited in the markdown editor on desktop. The PRD's "desktop only" rule
  // is about documents, not descriptions, so below md Edit stays and opens the plain textarea, as before.
  // A caption keeps its plain textarea on every screen.
  const markdownEdit = !isCaption && isDesktop
  const mayStartEdit = canEdit && !frozen && !editing

  const editor = (className: string) => (
    <DescriptionEditor
      projectId={projectId}
      workItemId={workItemId}
      token={token}
      userId={userId}
      description={description ?? ''}
      label={label}
      noun={noun}
      isCaption={isCaption}
      markdown={markdownPinned}
      revertsOnEdit={revertsOnEdit}
      className={className}
      onSaved={onSaved}
      onClose={() => setEditing(false)}
    />
  )

  if (variant === 'section') {
    return (
      <div data-testid="description-section">
        <div className="flex items-start justify-between gap-4 px-4 py-3">
          <div className="min-w-0 space-y-1">
            <h2 className="text-sm font-semibold text-foreground">{title ?? label}</h2>
            {frozen && !editing && (
              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                The {label.toLowerCase()} is locked while this {noun} is {statusLabel}.
              </p>
            )}
            {revertsOnEdit && !frozen && !editing && canEdit && (
              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Editing the {label.toLowerCase()} or media sends this {noun} back for review.
              </p>
            )}
          </div>
          {mayStartEdit && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setMarkdownPinned(markdownEdit)
              setEditing(true)
              }}
            >
              <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              {description ? 'Edit' : `Write the ${label.toLowerCase()}`}
            </Button>
          )}
        </div>
        {editing ? (
          editor('px-4 pb-3')
        ) : (
          <div className="px-4 pb-3">
            {description ? (
              <DescriptionBody description={description} isCaption={isCaption} className="leading-relaxed" />
            ) : (
              <p className="text-sm text-muted-foreground">
                {isCaption ? `No caption yet — this is the text that goes out with the ${noun}.` : 'No description yet.'}
              </p>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <Card>
      <CardHeader>
        <h2 className="text-sm font-medium text-foreground">{label}</h2>
        {mayStartEdit && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setMarkdownPinned(markdownEdit)
              setEditing(true)
            }}
          >
            <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            {description ? 'Edit' : `Write the ${label.toLowerCase()}`}
          </Button>
        )}
      </CardHeader>

      {frozen && !editing && (
        <div className="px-4 pt-3">
          <Alert variant="info">
            The {label.toLowerCase()} is locked while this {noun} is {statusLabel}. It has to be sent back
            for changes before it can be edited.
          </Alert>
        </div>
      )}

      {editing ? (
        editor('px-4 py-3')
      ) : (
        <div className="px-4 py-3">
          {description ? (
            <DescriptionBody description={description} isCaption={isCaption} />
          ) : (
            <p className="text-sm text-muted-foreground">
              {isCaption
                ? `No caption yet — this is the text that goes out with the ${noun}.`
                : 'No description yet.'}
            </p>
          )}
        </div>
      )}
    </Card>
  )
}
