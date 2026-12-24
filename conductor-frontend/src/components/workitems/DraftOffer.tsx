'use client'

import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import type { DocumentDraft } from './useDocumentDraft'

interface Props {
  offer: DocumentDraft | null
  /** Said when the text changed on the server since the draft was typed. */
  staleText?: string
  /** The person typed since the editor opened: Restore would replace that, so it waits for Discard. */
  typedOver: boolean
  onRestore: (offer: DocumentDraft) => void
  onDiscard: () => void
}

/** "Restore unsaved changes from …?": the draft an earlier editing session left in this browser. */
export function DraftOffer({ offer, staleText, typedOver, onRestore, onDiscard }: Props) {
  const time = useMemo(
    () => (offer ? new Date(offer.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : ''),
    [offer]
  )
  if (!offer) return null
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-3 py-2 text-sm">
      <span className="min-w-0 flex-1">
        <span className="font-medium text-foreground">Restore unsaved changes from {time}?</span>
        {staleText && <span className="block text-muted-foreground">{staleText}</span>}
        {typedOver && (
          <span className="block text-muted-foreground">You have typed since opening. Discard the draft to keep your text.</span>
        )}
      </span>
      <Button size="sm" variant="outline" disabled={typedOver} onClick={() => onRestore(offer)}>
        Restore
      </Button>
      <Button size="sm" variant="outline" onClick={onDiscard}>Discard</Button>
    </div>
  )
}
