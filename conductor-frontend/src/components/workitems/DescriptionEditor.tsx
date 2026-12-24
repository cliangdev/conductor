'use client'

// The editor of a Work Item's description or caption: the markdown editor for a description on desktop, a plain
// textarea otherwise. Unsaved text is kept as a browser draft, as for documents, because opening Activity, History or
// another page removes the card from the page.

import { useCallback, useEffect, useRef, useState } from 'react'
import { DocEditor } from '@/components/docs/DocEditor'
import { DraftOffer } from '@/components/workitems/DraftOffer'
import { removeSavedDraft, useDocumentDraft } from '@/components/workitems/useDocumentDraft'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { toastError } from '@/components/ui/toast'
import { apiErrorMessage, apiPatch } from '@/lib/api'

interface Props {
  projectId: string
  workItemId: string
  token: string
  userId?: string | null
  description: string
  label: string
  noun: string
  isCaption: boolean
  markdown: boolean
  revertsOnEdit: boolean
  className: string
  onSaved: (description: string) => void
  onClose: () => void
}

export function DescriptionEditor({
  projectId, workItemId, token, userId, description, label, noun, isCaption, markdown, revertsOnEdit, className, onSaved, onClose,
}: Props) {
  // The text the editor opened on; the prop may change under it when the page reloads the item.
  const [opened] = useState(description)
  const [text, setText] = useState(description)
  const [saving, setSaving] = useState(false)
  const [restore, setRestore] = useState<{ content: string; baseHash: string } | null>(null)
  const [typedOver, setTypedOver] = useState(false)
  const draftId = `description-${workItemId}`
  const draft = useDocumentDraft(userId, draftId)
  const { track } = draft
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // A description has no version hash, so its draft names the whole text it was typed over.
  const onTextChange = useCallback((value: string, _hash: string, dirty: boolean) => {
    setTypedOver(dirty)
    track(value, opened, dirty)
  }, [track, opened])

  async function patch(value: string) {
    await apiPatch(`/api/v2/projects/${projectId}/work-items/${workItemId}`, { description: value }, token)
  }

  function saved(value: string) {
    // Left while it was saving: the stored draft goes only if it is the text that was saved.
    if (mounted.current) draft.saved()
    else removeSavedDraft(userId, draftId, value)
    onSaved(value)
    if (mounted.current) onClose()
  }

  function cancel() {
    // An offered draft nobody typed over stays for next time, as in the document editor.
    if (!draft.offer || typedOver) draft.clear()
    onClose()
  }

  async function savePlain() {
    setSaving(true)
    try {
      await patch(text)
      saved(text)
    } catch (err) {
      // Never swallow: the gate refuses an edit in its own words, and those are more useful than ours.
      toastError(apiErrorMessage(err, `Could not update the ${label.toLowerCase()}`))
    } finally {
      setSaving(false)
    }
  }

  const offer = (
    <DraftOffer
      offer={draft.offer}
      staleText={draft.offer && draft.offer.baseHash !== opened
        ? `The ${label.toLowerCase()} changed since this draft; saving will replace it.` : undefined}
      typedOver={typedOver}
      onRestore={(found) => {
        // Already what the page says: there is nothing to bring back, and nothing to keep offering.
        if (found.text === opened) return draft.clear()
        draft.closeOffer()
        if (markdown) {
          setRestore({ content: found.text, baseHash: '' })
          return
        }
        setText(found.text)
        onTextChange(found.text, '', found.text !== opened)
      }}
      onDiscard={draft.discardOffer}
    />
  )

  if (markdown) {
    return (
      <div className={className}>
        <section
          aria-label={`Editing ${label.toLowerCase()}`}
          className="flex h-[24rem] flex-col overflow-hidden rounded-md border border-border"
        >
          {offer}
          <DocEditor
            initialContent={opened}
            // The description has no content hash and a save is last-write-wins, so nothing here can conflict.
            initialHash=""
            title={label}
            canEdit
            allowFullscreen={false}
            softBreaks
            onTextChange={onTextChange}
            restore={restore}
            save={async (value) => {
              try {
                await patch(value)
              } catch (err) {
                // The editor reads a 409 as "someone saved a newer version". A description save names no base,
                // so any refusal (a 409 included) is a plain failure: pass on the server's words, not its status.
                const message = apiErrorMessage(err, `Could not update the ${label.toLowerCase()}`)
                throw Object.assign(new Error(message), { detail: message })
              }
              return { content: value, hash: '' }
            }}
            loadLatest={async () => ({ content: opened, hash: '' })}
            onSaved={(version) => saved(version.content)}
            onCancel={cancel}
          />
        </section>
      </div>
    )
  }

  return (
    <div className={`space-y-3 ${className}`}>
      {offer}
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
        value={text}
        readOnly={saving}
        onChange={(e) => {
          setText(e.target.value)
          onTextChange(e.target.value, '', e.target.value !== opened)
        }}
        placeholder={isCaption ? 'What should this post say?' : `What is this ${noun} about?`}
        className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={cancel} disabled={saving}>
          Cancel
        </Button>
        <Button size="sm" onClick={() => void savePlain()} disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </div>
  )
}
