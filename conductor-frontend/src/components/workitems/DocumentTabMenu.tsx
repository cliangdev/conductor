'use client'

import { useState } from 'react'
import { MoreHorizontal, Pencil } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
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
  className?: string
}

/** The per-tab menu: a trigger beside the tab, today with Rename. Owns the rename dialog so it outlives the menu. */
export function DocumentTabMenu({ filename, existingFilenames, onRename, renameBlockedReason = null, className }: Props) {
  const [renameOpen, setRenameOpen] = useState(false)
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
    </>
  )
}
