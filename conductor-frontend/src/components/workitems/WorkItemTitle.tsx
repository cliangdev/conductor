'use client'

import { useEffect, useRef, useState } from 'react'
import { apiErrorMessage, apiPatch } from '@/lib/api'
import { toastError } from '@/components/ui/toast'
import { useSetPageTitle } from '@/contexts/PageTitleContext'

const MAX_TITLE = 255
const TITLE_REQUIRED = 'A title is required'

/**
 * The Work Item title, editable in place (COND-178). An Editor clicks it (or focuses it and presses
 * Enter) to get an input; Enter or blur saves by PATCH, Escape cancels. A blank title is refused here and
 * never sent; a failed save reverts and toasts. Without `canEdit` it is plain text. PageHeader only
 * publishes a string title to the browser tab, and this passes it a node, so it publishes the title itself.
 */
export function WorkItemTitle({
  projectId,
  workItemId,
  token,
  title,
  canEdit,
  onSaved,
}: {
  projectId: string
  workItemId: string
  token: string
  title: string
  canEdit: boolean
  onSaved: (title: string) => void
}) {
  const [shown, setShown] = useState(title)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(title)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const settled = useRef(false)
  const refocus = useRef(false)

  useSetPageTitle(shown)

  // Follow the parent's copy when it changes (a reload or another edit). Keyed on the prop alone, so
  // leaving edit mode never snaps back to the old title while a save is in flight.
  useEffect(() => {
    setShown(title)
  }, [title])

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    } else if (refocus.current) {
      refocus.current = false
      buttonRef.current?.focus()
    }
  }, [editing])

  if (!canEdit) return <>{shown}</>

  function startEditing() {
    settled.current = false
    setDraft(shown)
    setError(null)
    setEditing(true)
  }

  function cancel() {
    settled.current = true
    refocus.current = true
    setError(null)
    setEditing(false)
  }

  /** `byKeyboard`: Enter puts focus back on the title. A blur means the person moved on, so focus stays where they went. */
  async function commit(byKeyboard: boolean) {
    if (settled.current) return
    const next = draft.trim()
    if (next === '') {
      setError(TITLE_REQUIRED)
      return
    }
    settled.current = true
    refocus.current = byKeyboard
    setError(null)
    setEditing(false)
    if (next === shown) return
    const previous = shown
    setShown(next)
    try {
      await apiPatch(`/api/v2/projects/${projectId}/work-items/${workItemId}`, { title: next }, token)
      onSaved(next)
    } catch (err) {
      setShown(previous)
      toastError(apiErrorMessage(err, 'Could not save the title'))
    }
  }

  if (!editing) {
    return (
      <button
        ref={buttonRef}
        type="button"
        onClick={startEditing}
        title="Click to edit the title"
        className="rounded-sm text-left font-[inherit] text-inherit hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {shown}
      </button>
    )
  }

  return (
    <span className="block">
      <input
        ref={inputRef}
        value={draft}
        maxLength={MAX_TITLE}
        aria-label="Title"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'work-item-title-error' : undefined}
        onChange={(e) => {
          setDraft(e.target.value)
          if (error) setError(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void commit(true)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            cancel()
          }
        }}
        onBlur={() => void commit(false)}
        className="w-full min-w-[16rem] rounded-sm border border-input bg-background px-1 font-[inherit] text-inherit focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {error && (
        <span id="work-item-title-error" role="alert" className="mt-1 block text-sm font-normal text-destructive">
          {error}
        </span>
      )}
    </span>
  )
}
