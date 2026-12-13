'use client'

import { MoreVertical } from 'lucide-react'
import type { VersionSummary } from '@/lib/document-versions-api'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

/** What a version's ⋮ menu can do; an action that is missing is not offered. */
export interface VersionActions {
  currentNumber: number | undefined
  /** The version "Compare with current" compares against. */
  compareBase: number | undefined
  /** Whether "Compare with current" has another version to show: false for the only version, which would meet itself. */
  canCompareWithCurrent: (v: VersionSummary) => boolean
  /** Whether the version can be restored (it may not be, for this person, or because its text cannot be read). */
  canRestore: (v: VersionSummary) => boolean
  restore?: (v: VersionSummary) => void
  compareWithCurrent: (v: VersionSummary) => void
  compareWith: (v: VersionSummary) => void
  rename?: (v: VersionSummary) => void
  copyLink?: (v: VersionSummary) => void
}

const ITEM = 'max-md:min-h-11 cursor-pointer'

/** The ⋮ menu of one version: Restore, Compare with current, Compare with…, Name or Rename, Copy link. */
export function VersionMenu({
  version, actions, className, triggerClassName,
}: { version: VersionSummary; actions: VersionActions; className?: string; triggerClassName?: string }) {
  if (version.unavailableReason) return null
  const isCurrent = version.number === actions.currentNumber
  const items = [
    actions.restore && actions.canRestore(version) && !isCurrent
      && <DropdownMenuItem key="restore" className={ITEM} onSelect={() => actions.restore?.(version)}>Restore this version</DropdownMenuItem>,
    !isCurrent && actions.compareBase != null && actions.canCompareWithCurrent(version)
      && <DropdownMenuItem key="current" className={ITEM} onSelect={() => actions.compareWithCurrent(version)}>Compare with current</DropdownMenuItem>,
    <DropdownMenuItem key="with" className={ITEM} onSelect={() => actions.compareWith(version)}>Compare with…</DropdownMenuItem>,
    actions.rename
      && <DropdownMenuItem key="name" className={ITEM} onSelect={() => actions.rename?.(version)}>{version.name ? 'Rename version' : 'Name version'}</DropdownMenuItem>,
    actions.copyLink
      && <DropdownMenuItem key="copy" className={ITEM} onSelect={() => actions.copyLink?.(version)}>Copy link</DropdownMenuItem>,
  ].filter(Boolean)
  return (
    <div className={className}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={`More actions for version ${version.number}`}
            className={cn('inline-flex h-7 w-7 items-center justify-center rounded text-foreground-subtle hover:bg-muted hover:text-foreground',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:h-11 max-md:w-11', triggerClassName)}>
            <MoreVertical className="h-4 w-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>{items}</DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
