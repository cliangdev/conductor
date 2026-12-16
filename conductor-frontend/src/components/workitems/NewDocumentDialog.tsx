'use client'

import { useId, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ALLOWED_NAMES_TEXT, NAME_TAKEN_TEXT, documentNameProblem } from './documentNames'

interface Props {
  open: boolean
  /** Filenames of the live documents on the Work Item. */
  existingFilenames: string[]
  /** Creates the document. Rejects with `{ nameTaken: true }` when the server says the name is in use. */
  onCreate: (filename: string) => Promise<void>
  onClose: () => void
}

/** Asks for a filename and creates a blank document. Sends nothing for a name that breaks the rule. */
export function NewDocumentDialog({ open, existingFilenames, onCreate, onClose }: Props) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputId = useId()
  const errorId = `${inputId}-error`

  function close() {
    setName('')
    setError(null)
    onClose()
  }

  async function submit() {
    if (busy) return
    const filename = name.trim()
    const problem = documentNameProblem(filename) ?? (existingFilenames.includes(filename) ? NAME_TAKEN_TEXT : null)
    setError(problem)
    if (problem) return
    setBusy(true)
    try {
      await onCreate(filename)
      close()
    } catch (err) {
      // Any other failure has already been reported by the caller; the dialog stays open for a retry.
      if ((err as { nameTaken?: boolean }).nameTaken) setError(NAME_TAKEN_TEXT)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => { if (!next && !busy) close() }}
      title="New document"
      description="Name the document. It opens in the editor."
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={close} disabled={busy}>Cancel</Button>
          <Button size="sm" onClick={() => void submit()} disabled={busy}>{busy ? 'Creating…' : 'Create'}</Button>
        </div>
      }
    >
      <form onSubmit={(e) => { e.preventDefault(); void submit() }} className="space-y-2">
        <Label htmlFor={inputId}>Filename</Label>
        <Input
          id={inputId}
          value={name}
          autoComplete="off"
          placeholder="notes.md"
          onChange={(e) => { setName(e.target.value); setError(null) }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
        />
        {error ? (
          <p id={errorId} role="alert" className="text-xs text-destructive">{error}</p>
        ) : (
          <p className="text-xs text-muted-foreground">{ALLOWED_NAMES_TEXT}</p>
        )}
      </form>
    </Modal>
  )
}
