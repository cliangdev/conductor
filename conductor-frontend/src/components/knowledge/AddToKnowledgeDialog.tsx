'use client'

import { useEffect, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useToast } from '@/components/ui/toast'
import {
  MANUAL_NOTE_SOURCE_TYPE,
  listKnowledgeDomains,
  submitKnowledgeSource,
  type KnowledgeDomainDto,
} from '@/lib/knowledge-api'
import { apiErrorMessage } from '@/lib/api'

/**
 * Hands a note to the librarian: POSTs it to the ingestion inbox as a `conductor.manual.note` source.
 * The librarian files it into wiki pages on its next run — nothing is written to the wiki directly.
 */
export function AddToKnowledgeDialog({
  projectId,
  token,
  onClose,
}: {
  projectId: string
  token: string
  onClose: () => void
}) {
  const { showToast } = useToast()
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  const [domain, setDomain] = useState('')
  const [domains, setDomains] = useState<KnowledgeDomainDto[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // One key per dialog open: a double-click or retry of this note dedups, while the next note (a new
  // open) gets a fresh key. The server's derived key ignores title/payload, so without this every
  // manual note after the first would come back DUPLICATE.
  const [dedupKey] = useState(() => `manual-note:${crypto.randomUUID()}`)

  useEffect(() => {
    let cancelled = false
    listKnowledgeDomains(projectId, token)
      .then((d) => {
        if (!cancelled) setDomains(d.filter((x) => x.state === 'ACTIVE'))
      })
      .catch(() => {
        // Areas are optional — the librarian can still route the note without a choice.
      })
    return () => {
      cancelled = true
    }
  }, [projectId, token])

  async function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault()
    if (submitting) return
    const trimmedTitle = title.trim()
    const trimmedNote = note.trim()
    if (!trimmedTitle || !trimmedNote) {
      setError('Add a title and a note.')
      return
    }
    setError(null)
    setSubmitting(true)
    try {
      const receipt = await submitKnowledgeSource(projectId, token, {
        title: trimmedTitle,
        payload: trimmedNote,
        sourceType: MANUAL_NOTE_SOURCE_TYPE,
        occurredAt: new Date().toISOString(),
        dedupKey,
        ...(domain ? { domain } : {}),
      })
      showToast(
        receipt.status === 'DUPLICATE'
          ? 'Already added — this note is already waiting for the librarian'
          : 'Added — waiting for the librarian. Follow it in Activity → Inbox.',
      )
      onClose()
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to add to knowledge'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose()
      }}
      title="Add to knowledge"
      description="The librarian reads your note and files it into the right wiki pages."
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={submitting} type="button">
            Cancel
          </Button>
          <Button onClick={() => handleSubmit()} disabled={submitting} type="button">
            {submitting ? 'Adding…' : 'Add'}
          </Button>
        </div>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1">
          <Label htmlFor="knowledge-note-title">Title</Label>
          <Input
            id="knowledge-note-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            autoFocus
            placeholder="What is this about?"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="knowledge-note-body">Note</Label>
          <Textarea
            id="knowledge-note-body"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={6}
            placeholder="A decision, a fact, a how-to — anything the team should be able to look up later."
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="knowledge-note-area">Area</Label>
          <Select id="knowledge-note-area" value={domain} onChange={(e) => setDomain(e.target.value)}>
            <option value="">Let the librarian decide</option>
            {domains.map((d) => (
              <option key={d.slug} value={d.slug}>
                {d.displayName}
              </option>
            ))}
          </Select>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </form>
    </Modal>
  )
}
