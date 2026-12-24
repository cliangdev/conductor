'use client'

import { useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { ConfirmModal } from '@/components/ui/confirm-modal'
import {
  DOCUMENT_UPLOAD_ACCEPT,
  contentTypeForFilename,
  readFileText,
  uploadProblem,
  type DocumentContentType,
} from './documentUpload'

interface Props {
  /** Filenames already attached to the Work Item — uploading one of them replaces it, after a confirmation. */
  existingFilenames: string[]
  /** Saves the document. A rejection is the caller's to report (toast); this component only stops on it. */
  onUpload: (filename: string, content: string, contentType: DocumentContentType) => Promise<void>
  /** Always show the words, and make the button 44px high below md: for where it is the only action (the empty state). */
  labelled?: boolean
  /** Why uploading is off right now (shown as the tooltip); undefined when it is on. */
  disabledReason?: string
}

interface Pending {
  filename: string
  content: string
  contentType: DocumentContentType
}

/** "Upload document" for the Work Item tab bar: a .html, .htm or .md file up to 5 MB. */
export function DocumentUploadButton({ existingFilenames, onUpload, labelled = false, disabledReason }: Props) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [overwrite, setOverwrite] = useState<Pending | null>(null)

  async function save(doc: Pending) {
    setBusy(true)
    try {
      await onUpload(doc.filename, doc.content, doc.contentType)
    } catch {
      // The caller has already told the user why.
    } finally {
      setBusy(false)
    }
  }

  async function handleFile(file: File) {
    const message = uploadProblem(file)
    setProblem(message)
    if (message) return
    const contentType = contentTypeForFilename(file.name)!
    let content: string
    try {
      content = await readFileText(file)
    } catch {
      setProblem('Could not read that file.')
      return
    }
    const doc = { filename: file.name, content, contentType }
    if (existingFilenames.includes(file.name)) setOverwrite(doc)
    else await save(doc)
  }

  return (
    <div className="flex items-center gap-2 shrink-0">
      {problem && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
      <input
        ref={inputRef}
        type="file"
        accept={DOCUMENT_UPLOAD_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-label="Document file"
        data-testid="document-upload-input"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = '' // picking the same file again must still fire a change
          if (file) void handleFile(file)
        }}
      />
      <Button
        variant="outline"
        size="sm"
        className={cn('h-8', labelled && 'max-md:min-h-11')}
        disabled={busy || !!disabledReason}
        onClick={() => inputRef.current?.click()}
        aria-label={busy ? 'Uploading…' : 'Upload document'}
        title={busy ? 'Uploading…' : disabledReason ?? 'Upload document'}
      >
        <Upload className={cn('h-3.5 w-3.5', labelled ? 'mr-1.5' : 'sm:mr-1.5')} />
        {/* Icon only on a phone, where the tab bar needs the room. */}
        <span className={labelled ? undefined : 'hidden sm:inline'}>{busy ? 'Uploading…' : 'Upload document'}</span>
      </Button>

      <ConfirmModal
        open={overwrite !== null}
        title={`Replace ${overwrite?.filename ?? 'document'}?`}
        description="A document with this name is already attached. Uploading replaces its contents."
        confirmLabel="Replace"
        busyLabel="Replacing…"
        busy={busy}
        onCancel={() => setOverwrite(null)}
        onConfirm={() => {
          const doc = overwrite
          setOverwrite(null)
          if (doc) void save(doc)
        }}
      >
        <p className="text-sm text-muted-foreground">
          Existing comments stay on the document.
        </p>
      </ConfirmModal>
    </div>
  )
}
