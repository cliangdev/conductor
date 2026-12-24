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
import { toastError } from '@/components/ui/toast'
import { apiErrorMessage, apiPatch } from '@/lib/api'
import { useIsDesktop } from '@/lib/useBreakpoint'
import { DocEditor } from '@/components/docs/DocEditor'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import { isApprovedOrLater, isUnderReviewOrLater } from '@/components/workitems/MediaUploadPanel'
import type { WorkflowView } from '@/types/workItem'

export interface WorkItemDescriptionCardProps {
  projectId: string
  workItemId: string
  token: string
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
  return <MarkdownRenderer content={description} className={`text-foreground ${className}`} />
}

export function WorkItemDescriptionCard({
  projectId,
  workItemId,
  token,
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
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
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

  async function save() {
    setSaving(true)
    try {
      await apiPatch(
        `/api/v2/projects/${projectId}/work-items/${workItemId}`,
        { description: draft },
        token
      )
      onSaved(draft)
      setEditing(false)
    } catch (err) {
      // Never swallow: the gate refuses an edit in its own words, and those are more useful than ours.
      toastError(apiErrorMessage(err, `Could not update the ${label.toLowerCase()}`))
    } finally {
      setSaving(false)
    }
  }

  // A non-publishing description is edited in the markdown editor on desktop. The PRD's "desktop only" rule
  // is about documents, not descriptions, so below md Edit stays and opens the plain textarea, as before.
  // A caption keeps its plain textarea on every screen.
  const markdownEdit = !isCaption && isDesktop
  const mayStartEdit = canEdit && !frozen && !editing

  const markdownEditor = (
    <section
      aria-label={`Editing ${label.toLowerCase()}`}
      className="flex h-[24rem] flex-col overflow-hidden rounded-md border border-border"
    >
      <DocEditor
        initialContent={description ?? ''}
        // The description has no content hash and a save is last-write-wins, so nothing here can conflict.
        initialHash=""
        title={label}
        canEdit
        allowFullscreen={false}
        save={async (value) => {
          try {
            await apiPatch(
              `/api/v2/projects/${projectId}/work-items/${workItemId}`,
              { description: value },
              token
            )
          } catch (err) {
            // The editor reads a 409 as "someone saved a newer version". A description save names no base,
            // so any refusal (a 409 included) is a plain failure: pass on the server's words, not its status.
            const message = apiErrorMessage(err, `Could not update the ${label.toLowerCase()}`)
            throw Object.assign(new Error(message), { detail: message })
          }
          return { content: value, hash: '' }
        }}
        loadLatest={async () => ({ content: description ?? '', hash: '' })}
        onSaved={(saved) => {
          onSaved(saved.content)
          setEditing(false)
        }}
        onCancel={() => setEditing(false)}
      />
    </section>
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
                setDraft(description ?? '')
                setMarkdownPinned(markdownEdit)
              setEditing(true)
              }}
            >
              <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              {description ? 'Edit' : `Write the ${label.toLowerCase()}`}
            </Button>
          )}
        </div>
        {editing && markdownPinned ? (
          <div className="px-4 pb-3">{markdownEditor}</div>
        ) : editing ? (
          <div className="space-y-3 px-4 pb-3">
            {revertsOnEdit && (
              <Alert variant="warning">
                Changing the {label.toLowerCase()} sends this {noun} back for review and takes back
                anything already scheduled on a platform.
              </Alert>
            )}
            <label htmlFor={`description-${workItemId}`} className="sr-only">
              {label}
            </label>
            <textarea
              id={`description-${workItemId}`}
              autoFocus
              rows={6}
              value={draft}
              readOnly={saving}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={isCaption ? 'What should this post say?' : `What is this ${noun} about?`}
              className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setEditing(false)} disabled={saving}>
                Cancel
              </Button>
              <Button size="sm" onClick={() => void save()} disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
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
              setDraft(description ?? '')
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

      {editing && markdownPinned ? (
        <div className="px-4 py-3">{markdownEditor}</div>
      ) : editing ? (
        <div className="space-y-3 px-4 py-3">
          {revertsOnEdit && (
            <Alert variant="warning">
              Changing the {label.toLowerCase()} sends this {noun} back for review and takes back
              anything already scheduled on a platform.
            </Alert>
          )}
          <label htmlFor={`description-${workItemId}`} className="sr-only">
            {label}
          </label>
          <textarea
            id={`description-${workItemId}`}
            autoFocus
            rows={6}
            value={draft}
            readOnly={saving}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              isCaption ? 'What should this post say?' : `What is this ${noun} about?`
            }
            className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)} disabled={saving}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => void save()} disabled={saving}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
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
