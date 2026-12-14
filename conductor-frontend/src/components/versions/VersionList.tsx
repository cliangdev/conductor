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
  /** Rows marked From / To while two versions are being picked or compared. */
  marks?: ReadonlyMap<number, 'From' | 'To'>
  /** While picking two versions, arrow keys only move focus: choosing is a click or Enter. */
  picking?: boolean
  /** What changed in these versions ("edited Pricing", "3 sections"), once known. */
  sectionsText?: (versions: VersionSummary[]) => string | undefined
}

/** "2:18–2:22 PM": the shared AM/PM is said once. */
function rangeOf(from: string, to: string): string {
  if (from === to) return from
  const tail = (t: string) => /\s*[AP]M$/i.exec(t)?.[0]
  const a = tail(from)
  return a && a === tail(to) ? `${from.slice(0, -a.length)}–${to}` : `${from}–${to}`
}

const flat = (entries: VersionEntry[], expanded: ReadonlySet<number>): VersionSummary[] =>
  entries.flatMap((e) => e.kind === 'single' ? [e.version] : expanded.has(e.versions[0]!.number) ? e.versions : [])

/** The edited-sections text keeps its place beside a long author label: it is its own, never-squeezed-out span. */
const sections = (text?: string) => (text
  ? <span data-testid="row-sections" className="max-w-[55%] shrink-0 truncate">{` · ${text}`}</span> : null)

/** The version list: date headers, one clickable row per version or per sitting of saves, a ⋮ menu on each. */
export function VersionList({
  entries, selected, currentNumber, expanded, onToggleGroup, onSelect, actions, marks, picking, sectionsText,
}: Props) {
  const selectable = flat(entries, expanded).filter((v) => !v.unavailableReason).map((v) => v.number)

  function move(from: number, delta: number, container: HTMLElement | null) {
    const next = selectable[selectable.indexOf(from) + delta]
    if (next === undefined) return
    if (!picking) onSelect(next)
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
            <span className="text-sm font-semibold text-foreground whitespace-nowrap">{timeOf(v.createdAt)}</span>
            {v.number === currentNumber && <Badge variant="status-done">Current</Badge>}
            {marks?.get(v.number) && <Badge variant="default">{marks.get(v.number)}</Badge>}
            {v.name && <Badge variant="outline" className="min-w-0 truncate" title={v.name}>{v.name}</Badge>}
            <span className="ml-auto shrink-0 text-xs text-foreground-subtle">v{v.number}</span>
          </div>
          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-foreground-subtle min-w-0">
            <span aria-hidden="true" className={cn('h-2 w-2 shrink-0 rounded-full', authorDot(v.author))} />
            <span className="min-w-0 truncate" data-testid="row-author">{v.author.label}</span>{sections(sectionsText?.([v]))}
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
                  {rangeOf(timeOf(last.createdAt), timeOf(head.createdAt))} · {entry.versions.length} saves
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-xs text-foreground-subtle">
                  <span aria-hidden="true" className={cn('h-2 w-2 shrink-0 rounded-full', authorDot(head.author))} />
                  <span className="min-w-0 truncate" data-testid="row-author">{head.author.label}</span>{sections(sectionsText?.(entry.versions))}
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
