'use client'

import { useState } from 'react'
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ConfirmModal } from '@/components/ui/confirm-modal'
import { RenameDocumentDialog } from '@/components/workitems/RenameDocumentDialog'
import { cn } from '@/lib/utils'

interface Props {
  filename: string
  /** Filenames of the live documents on the Work Item (the dialog refuses one that is taken). */
  existingFilenames: string[]
  /** Renames the document; rejects with `{ nameTaken: true }` on a 409. */
  onRename: (filename: string) => Promise<void>
  /** Why Rename cannot be used now (the document is open in the editor), or null. */
  renameBlockedReason?: string | null
  /** Deletes the document to Trash; left out where deleting is not offered. */
  onDelete?: () => Promise<void>
  /** Why Delete cannot be used now (the document is open in the editor), or null. */
  deleteBlockedReason?: string | null
  className?: string
}

/** The per-tab menu: a trigger beside the tab, today with Rename. Owns the rename dialog so it outlives the menu. */
export function DocumentTabMenu({ filename, existingFilenames, onRename, renameBlockedReason = null, onDelete, deleteBlockedReason = null, className }: Props) {
  const [renameOpen, setRenameOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  async function confirmDelete() {
    if (!onDelete || deleting) return
    setDeleting(true)
    try {
      await onDelete()
      setDeleteOpen(false)
    } catch {
      // The caller has already told the person why; the tab stays and the dialog closes.
      setDeleteOpen(false)
    } finally {
      setDeleting(false)
    }
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Actions for ${filename}`}
            className={cn(
              'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              className,
            )}
          >
            <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <DropdownMenuItem
            disabled={!!renameBlockedReason}
            title={renameBlockedReason ?? undefined}
            onSelect={() => setRenameOpen(true)}
            className="gap-2"
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            Rename…
          </DropdownMenuItem>
          {onDelete && (
            <DropdownMenuItem
              disabled={!!deleteBlockedReason}
              title={deleteBlockedReason ?? undefined}
              onSelect={() => setDeleteOpen(true)}
              className="gap-2 text-destructive focus:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Delete…
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {renameOpen && (
        <RenameDocumentDialog
          open
          filename={filename}
          existingFilenames={existingFilenames}
          onRename={onRename}
          onClose={() => setRenameOpen(false)}
        />
      )}
      {onDelete && (
        <ConfirmModal
          open={deleteOpen}
          title={`Delete ${filename}?`}
          confirmLabel="Delete"
          busyLabel="Deleting…"
          busy={deleting}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleteOpen(false)}
          onDismiss={() => { if (!deleting) setDeleteOpen(false) }}
        >
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            &ldquo;{filename}&rdquo; moves to Trash. It can be restored from Trash for 30 days, with its versions and
            comments.
          </p>
        </ConfirmModal>
      )}
    </>
  )
}
