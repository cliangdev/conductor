'use client'

import { useMemo } from 'react'
import { cn } from '@/lib/utils'
import { layoutRail } from './layoutRail'
import type { CountBubbleItem } from './CountBubbles'

/** Visual size of a marker; the button around it is 44px so a thumb can hit it. */
export const MARKER_SIZE = 36
export const MARKER_HIT = 44
const MARKER_GAP = 4

interface Props {
  items: CountBubbleItem[]
  activeId: string | null
  /** Same meaning as `CountBubbles`' offset. */
  offset?: number
  onSelect: (id: string) => void
}

/**
 * The phone gutter: one tappable marker per thread, lined up with its highlight, that opens the thread
 * in the bottom sheet. Overlaps are resolved with `layoutRail`, like the tablet bubbles.
 */
export function ThreadMarkers({ items, activeId, offset = 0, onSelect }: Props) {
  const positions = useMemo(
    () =>
      layoutRail(
        items.map((i) => ({ id: i.id, top: i.top, height: MARKER_HIT })),
        activeId,
        MARKER_GAP
      ).positions,
    [items, activeId]
  )

  return (
    <div className="relative h-full overflow-hidden">
      {items.map((item) => {
        const y = Math.round((positions[item.id] ?? item.top) - offset)
        const active = item.id === activeId
        return (
          <button
            key={item.id}
            type="button"
            data-marker-id={item.id}
            data-active={active ? 'true' : undefined}
            aria-label={item.count === 1 ? '1 comment on this text' : `${item.count} comments on this text`}
            onClick={() => onSelect(item.id)}
            style={{ transform: `translate3d(0, ${y}px, 0)`, width: MARKER_HIT, height: MARKER_HIT }}
            className="absolute left-0 top-0 flex items-center justify-center focus:outline-none"
          >
            <span
              style={{ width: MARKER_SIZE, height: MARKER_SIZE }}
              className={cn(
                'flex items-center justify-center rounded-full border text-xs font-semibold tabular-nums',
                active ? 'border-primary bg-primary text-primary-foreground' : 'border-border-strong bg-card text-foreground'
              )}
            >
              {item.count}
            </span>
          </button>
        )
      })}
    </div>
  )
}
