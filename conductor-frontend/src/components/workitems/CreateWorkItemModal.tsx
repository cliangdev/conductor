'use client'

// Making a Work Item, from the UI.
//
// It exists because there was no way to. The only apiPost to a work-items path in the whole frontend
// assigned reviewers — so every Work Item in the product had to come from the MCP server, the CLI or a
// raw API call, and a Posts page opened by a person was an empty calendar with nothing to click. That is
// also what made media upload unreachable: assets attach to a Post, and there was no way to make one.
//
// Workflow-agnostic like the list it sits on: the noun, the types and the initial status all come from
// the bound Workflow, so the same control creates an Issue, a Post, or whatever a Workflow declares next.

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import { toastError } from '@/components/ui/toast'
import { apiErrorMessage, apiPost } from '@/lib/api'
import { humanizeId, workItemDetailPath } from '@/lib/workflows'
import { useIsDesktop } from '@/lib/useBreakpoint'
import { createBlankDocument } from '@/components/workitems/createBlankDocument'
import { documentNameProblem } from '@/components/workitems/documentNames'
import { workflowDeclaresPublishTargets } from '@/components/marketing/destinations/publishState'
import type { WorkflowView } from '@/types/workItem'

interface CreatedWorkItem {
  id: string
  displayId?: string
}

export interface CreateWorkItemModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  /** The Workflow the new item binds to — the list is always scoped to exactly one. */
  workflowSlug: string
  workflowView?: WorkflowView
  detailArea: string
  noun: string
  token: string
  /** Fired after a successful create so the list can pick the new row up. */
  onCreated: () => void
}

export function CreateWorkItemModal({
  open,
  onOpenChange,
  projectId,
  workflowSlug,
  workflowView,
  detailArea,
  noun,
  token,
  onCreated,
}: CreateWorkItemModalProps) {
  const router = useRouter()
  const types = useMemo(() => workflowView?.types ?? [], [workflowView])
  // Same rule the detail card uses: on a publishing Workflow this field is the text that goes out, so
  // calling it a description here and a caption there would be two names for one thing.
  const bodyLabel = workflowDeclaresPublishTargets(workflowView) ? 'Caption' : 'Description'
  const [type, setType] = useState('')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [firstDoc, setFirstDoc] = useState('')
  const [firstDocError, setFirstDocError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // The first document is for Workflows whose items are documents; a publishing Workflow's Posts are
  // composed on their own page. Desktop only: the editor it opens in does not exist below 768px, and a
  // phone has no use for a field that promises one, so the field is hidden there (nothing is created).
  const isDesktop = useIsDesktop()
  const showFirstDoc = isDesktop && !workflowDeclaresPublishTargets(workflowView)

  useEffect(() => {
    if (!open) return
    // A Workflow with exactly one type has nothing to ask about, so the field is preselected and hidden.
    setType(types[0] ?? '')
    setTitle('')
    setDescription('')
    setFirstDoc('')
    setFirstDocError(null)
  }, [open, types])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!title.trim() || !type || saving) return
    const docName = showFirstDoc ? firstDoc.trim() : ''
    const problem = docName ? documentNameProblem(docName) : null
    if (problem) {
      setFirstDocError(problem)
      return
    }
    setSaving(true)
    try {
      const created = await apiPost<CreatedWorkItem>(
        `/api/v2/projects/${projectId}/work-items`,
        { type, title: title.trim(), description: description.trim() || undefined, workflow: workflowSlug },
        token
      )
      // The item exists now; nothing about the document may undo that, so its failure is only reported.
      let docCreated = false
      if (docName && created.id) {
        try {
          await createBlankDocument(projectId, created.id, docName, token)
          docCreated = true
        } catch {
          toastError(`The ${noun.toLowerCase()} was created, but the document ${docName} was not.`)
        }
      }
      onCreated()
      onOpenChange(false)
      // Straight to the new item: creating one is nearly always the first half of editing it, and on a
      // calendar-first Workflow a brand new item has no date yet, so it would not even be on screen.
      if (created.displayId) {
        const path = workItemDetailPath(projectId, detailArea, noun, created.displayId)
        router.push(docCreated ? `${path}?doc=${encodeURIComponent(docName)}&edit=1` : path)
      }
    } catch (err) {
      // Never swallow: the server refuses an unknown type or an unbound Workflow by name, and that text
      // is more useful than anything this dialog could invent.
      toastError(apiErrorMessage(err, `Could not create the ${noun.toLowerCase()}`))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        // Closing mid-create would still land on the new item a moment later.
        if (!saving) onOpenChange(next)
      }}
      title={`New ${noun}`}
      description={`Creates a ${noun.toLowerCase()} in ${humanizeId(workflowSlug)}, at its first status.`}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="create-work-item" disabled={saving || !title.trim() || !type}>
            {saving ? 'Creating…' : `Create ${noun.toLowerCase()}`}
          </Button>
        </div>
      }
    >
      <form id="create-work-item" onSubmit={submit} className="space-y-4">
        <div className="space-y-1">
          <label htmlFor="new-wi-title" className="block text-sm font-medium text-foreground">
            Title
          </label>
          <input
            id="new-wi-title"
            autoFocus
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={`What is this ${noun.toLowerCase()} about?`}
            className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        {types.length > 1 && (
          <div className="space-y-1">
            <label htmlFor="new-wi-type" className="block text-sm font-medium text-foreground">
              Type
            </label>
            <select
              id="new-wi-type"
              value={type}
              onChange={(e) => setType(e.target.value)}
              className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              {types.map((t) => (
                <option key={t} value={t}>
                  {humanizeId(t)}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="space-y-1">
          <label htmlFor="new-wi-description" className="block text-sm font-medium text-foreground">
            {bodyLabel} <span className="text-muted-foreground">(optional)</span>
          </label>
          <textarea
            id="new-wi-description"
            rows={3}
            value={description}
            placeholder={
              bodyLabel === 'Caption' ? `What should this ${noun.toLowerCase()} say?` : undefined
            }
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        {showFirstDoc && (
          <div className="space-y-1">
            <label htmlFor="new-wi-first-doc" className="block text-sm font-medium text-foreground">
              First document <span className="text-muted-foreground">(optional)</span>
            </label>
            <input
              id="new-wi-first-doc"
              value={firstDoc}
              onChange={(e) => {
                setFirstDoc(e.target.value)
                setFirstDocError(null)
              }}
              placeholder="prd.md"
              aria-invalid={firstDocError ? true : undefined}
              aria-describedby={firstDocError ? 'new-wi-first-doc-error' : 'new-wi-first-doc-hint'}
              className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
            {firstDocError ? (
              <p id="new-wi-first-doc-error" role="alert" className="text-xs text-destructive">
                {firstDocError}
              </p>
            ) : (
              <p id="new-wi-first-doc-hint" className="text-xs text-muted-foreground">
                A blank .md or .html document.
              </p>
            )}
          </div>
        )}
      </form>
    </Modal>
  )
}
