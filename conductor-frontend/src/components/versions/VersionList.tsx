'use client'

import { ChevronRight } from 'lucide-react'
import type { VersionSummary } from '@/lib/document-versions-api'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import type { VersionEntry } from './groupVersions'
import { authorDot, dayLabel, timeOf } from './historyFormat'
import { VersionMenu, type VersionActions } from './VersionMenu'

interface Props {
  entries: VersionEntry[]
  selected: number | null
  currentNumber: number | undefined
  expanded: ReadonlySet<number>
  onToggleGroup: (firstNumber: number) => void
  onSelect: (number: number) => void
  actions: VersionActions
}

const flat = (entries: VersionEntry[], expanded: ReadonlySet<number>): VersionSummary[] =>
  entries.flatMap((e) => e.kind === 'single' ? [e.version] : expanded.has(e.versions[0]!.number) ? e.versions : [])

/** The version list: date headers, one clickable row per version or per sitting of saves, a ⋮ menu on each. */
export function VersionList({ entries, selected, currentNumber, expanded, onToggleGroup, onSelect, actions }: Props) {
  const selectable = flat(entries, expanded).filter((v) => !v.unavailableReason).map((v) => v.number)

  function move(from: number, delta: number, container: HTMLElement | null) {
    const next = selectable[selectable.indexOf(from) + delta]
    if (next === undefined) return
    onSelect(next)
    container?.querySelector<HTMLElement>(`[data-version="${next}"]`)?.focus()
  }

  function row(v: VersionSummary, indent = false) {
    const isSelected = v.number === selected
    const unavailable = !!v.unavailableReason
    return (
      <div key={v.number} className="group relative">
        <div
          role="button"
          data-version={v.number}
          tabIndex={unavailable ? -1 : 0}
          aria-current={isSelected ? 'true' : undefined}
          aria-disabled={unavailable || undefined}
          onClick={() => { if (!unavailable) onSelect(v.number) }}
          onKeyDown={(e) => {
            if (unavailable) return
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(v.number) }
            else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              move(v.number, e.key === 'ArrowDown' ? 1 : -1, e.currentTarget.closest('[data-version-list]'))
            }
          }}
          className={cn(
            'relative block w-full py-2 pr-10 text-left outline-none max-md:min-h-11',
            indent ? 'pl-8' : 'pl-4',
            'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
            unavailable ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-muted/60',
            isSelected && 'bg-accent/10 hover:bg-accent/10',
          )}
        >
          {isSelected && <span aria-hidden="true" className="absolute inset-y-0 left-0 w-[3px] bg-accent" />}
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-sm font-semibold text-foreground whitespace-nowrap">v{v.number} · {timeOf(v.createdAt)}</span>
            {v.number === currentNumber && <Badge variant="status-done">Current</Badge>}
            {v.name && <Badge variant="outline" className="min-w-0 truncate" title={v.name}>{v.name}</Badge>}
          </div>
          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-foreground-subtle min-w-0">
            <span aria-hidden="true" className={cn('h-2 w-2 shrink-0 rounded-full', authorDot(v.author))} />
            <span className="truncate">{v.author.label}</span>
          </p>
          {v.restoredFrom != null && (
            <p className="text-[11px] text-foreground-subtle">Restored from version {v.restoredFrom}</p>
          )}
          {v.unavailableReason && <p className="text-[11px] font-medium text-foreground-muted mt-0.5">{v.unavailableReason}</p>}
        </div>
        <VersionMenu
          version={v}
          actions={actions}
          className={cn('absolute right-1 top-1',
            isSelected ? '' : 'md:[@media(hover:hover)]:opacity-0 md:[@media(hover:hover)]:group-hover:opacity-100 md:[@media(hover:hover)]:group-focus-within:opacity-100 md:[@media(hover:hover)]:focus-within:opacity-100')}
        />
      </div>
    )
  }

  let lastDay = ''
  return (
    <div data-version-list>
      {entries.map((entry) => {
        const head = entry.kind === 'single' ? entry.version : entry.versions[0]!
        const day = dayLabel(head.createdAt)
        const header = day !== lastDay
          ? <h4 key={`d${head.number}`} className="px-4 pt-4 pb-1 text-[11px] font-semibold tracking-wide text-foreground-muted">{day}</h4>
          : null
        lastDay = day
        if (entry.kind === 'single') return <div key={`e${head.number}`}>{header}{row(entry.version)}</div>
        const last = entry.versions[entry.versions.length - 1]!
        const open = expanded.has(head.number)
        return (
          <div key={`g${head.number}`}>
            {header}
            <button type="button" onClick={() => onToggleGroup(head.number)} aria-expanded={open}
              className="flex w-full items-start gap-1.5 py-2 pl-3 pr-4 text-left hover:bg-muted/60 max-md:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              <ChevronRight aria-hidden="true" className={cn('mt-0.5 h-4 w-4 shrink-0 text-foreground-subtle transition-transform', open && 'rotate-90')} />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-foreground">
                  {entry.versions.length} saves · {timeOf(last.createdAt)}–{timeOf(head.createdAt)}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-xs text-foreground-subtle">
                  <span aria-hidden="true" className={cn('h-2 w-2 shrink-0 rounded-full', authorDot(head.author))} />
                  <span className="truncate">{head.author.label}</span>
                </span>
              </span>
            </button>
            {open && entry.versions.map((v) => row(v, true))}
          </div>
        )
      })}
    </div>
  )
}
