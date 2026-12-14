'use client'

import { ChevronDown } from 'lucide-react'
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { DiffLayout } from './compareGuard'

const ITEM = 'max-md:min-h-11 cursor-pointer'

export interface VersionViewMenuProps {
  view: 'rendered' | 'source'
  onView: (view: 'rendered' | 'source') => void
  /** Source needs an older version to compare with. */
  canSource: boolean
  /** Layout is a desktop choice: phones always draw Inline, so the items are not offered. */
  showLayout: boolean
  layout: DiffLayout
  onLayout: (layout: DiffLayout) => void
  /** False when the compare area is too narrow for two columns. */
  roomForTwo: boolean
  /** Only offered where the kind can draw inline changes. */
  highlight?: { on: boolean; onChange: (on: boolean) => void }
}

/** The "View ▾" menu next to the page: Rendered or Source, the source layout, and whether changes are highlighted. */
export function VersionViewMenu({ view, onView, canSource, showLayout, layout, onLayout, roomForTwo, highlight }: VersionViewMenuProps) {
  const source = view === 'source'
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button"
          className="inline-flex h-8 items-center gap-1 rounded-md border border-border-strong px-2.5 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11">
          View<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[12rem]">
        <DropdownMenuRadioGroup value={view} onValueChange={(v) => onView(v as 'rendered' | 'source')}>
          <DropdownMenuRadioItem value="rendered" className={ITEM}>Rendered</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="source" className={ITEM} disabled={!canSource}>Source</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        {showLayout && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-foreground-subtle">Source layout</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={layout} onValueChange={(v) => onLayout(v as DiffLayout)}>
              <DropdownMenuRadioItem value="side-by-side" className={ITEM} disabled={!source || !roomForTwo}
                title={source && !roomForTwo ? 'Side by side needs a wider window' : undefined}>
                Side by side
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="inline" className={ITEM} disabled={!source}>Inline</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </>
        )}
        {highlight && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem className={ITEM} checked={highlight.on} disabled={source}
              onCheckedChange={highlight.onChange}>
              Highlight changes
            </DropdownMenuCheckboxItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
