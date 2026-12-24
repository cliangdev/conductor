'use client'

import { useId, useState, type RefObject } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert } from '@/components/ui/alert'
import { COMMAND_NAME_WARNING, NAME_TAKEN_TEXT, isCommandName, renameNameHint, renameNameProblem } from './documentNames'

interface Props {
  open: boolean
  /** The document's name now: the field starts with it. */
  filename: string
  /** Filenames of the live documents on the Work Item. */
  existingFilenames: string[]
  /** Renames the document. Rejects with `{ nameTaken: true }` when the server says the name is in use. */
  onRename: (filename: string) => Promise<void>
  onClose: () => void
  /** Where focus goes when the dialog closes. */
  finalFocus?: RefObject<HTMLElement | null>
}

/** Asks for a new filename; mount it when it opens so the field starts on the current name. Sends nothing for a name that breaks the rule or is already on the Work Item. */
export function RenameDocumentDialog({ open, filename, existingFilenames, onRename, onClose, finalFocus }: Props) {
  const [name, setName] = useState(filename)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputId = useId()
  const errorId = `${inputId}-error`
  const warningId = `${inputId}-warning`
  const warn = isCommandName(filename)
  const describedBy = [warn ? warningId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined

  function close() {
    setError(null)
    onClose()
  }

  async function submit() {
    if (busy) return
    const next = name.trim()
    if (next === filename) return close()
    const problem = renameNameProblem(filename, next) ?? (existingFilenames.includes(next) ? NAME_TAKEN_TEXT : null)
    setError(problem)
    if (problem) return
    setBusy(true)
    try {
      await onRename(next)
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
      finalFocus={finalFocus}
      title="Rename document"
      description="Its versions and comments stay with it."
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={close} disabled={busy}>Cancel</Button>
          <Button size="sm" onClick={() => void submit()} disabled={busy}>{busy ? 'Renaming…' : 'Rename'}</Button>
        </div>
      }
    >
      <form onSubmit={(e) => { e.preventDefault(); void submit() }} className="space-y-2">
        <Label htmlFor={inputId}>Filename</Label>
        <Input
          id={inputId}
          value={name}
          autoComplete="off"
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => { setName(e.target.value); setError(null) }}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
        />
        {warn && (
          <Alert variant="warning" id={warningId} data-testid="command-name-warning" className="text-xs">
            {COMMAND_NAME_WARNING}
          </Alert>
        )}
        {error ? (
          <p id={errorId} role="alert" className="text-xs text-destructive">{error}</p>
        ) : (
          <p className="text-xs text-muted-foreground">{renameNameHint(filename)}</p>
        )}
      </form>
    </Modal>
  )
}
