'use client'

import { MessageSquarePlus } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface Props {
  left: number
  top: number
  onClick: () => void
  /** Accessible name; the visible label is always "Comment". */
  ariaLabel?: string
  /** Keeps the text selected while the button is pressed (the markdown viewer needs it). */
  keepSelection?: boolean
}

/**
 * The floating Comment button shown after a selection settles. Below md it is a 44px touch target; it is
 * placed by the viewer (below the selection on touch, clear of the native menu).
 */
export function SelectionCommentButton({ left, top, onClick, ariaLabel, keepSelection }: Props) {
  return (
    <Button
      size="sm"
      data-selection-comment
      className="absolute z-30 shadow-md max-md:min-h-11 max-md:px-4"
      aria-label={ariaLabel}
      style={{ left, top }}
      onMouseDown={keepSelection ? (e) => e.preventDefault() : undefined}
      onClick={onClick}
    >
      <MessageSquarePlus className="mr-1.5 h-4 w-4" />
      Comment
    </Button>
  )
}
