'use client'

// Picks, changes or clears a Work Item's parent from the properties panel. Searches the Workspace on the
// server as the Editor types (display id or title, at most MAX_RESULTS shown) and saves through PATCH
// parentWorkItemId; a refused move (a loop, a missing parent) leaves the old parent in place.

import { useEffect, useId, useRef, useState } from 'react'
import { apiErrorMessage, apiGet } from '@/lib/api'
import { patchDelivery } from '@/lib/delivery'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { WorkItemDeliveryFields } from '@/types/workItem'

export const MAX_RESULTS = 20
export const SEARCH_DEBOUNCE_MS = 200
export const LOOP_MESSAGE = 'A Work Item cannot be placed under its own child'

interface Candidate {
  id: string
  displayId: string
  title: string
}

function moveError(err: unknown): string {
  const status = (err as { status?: number })?.status
  if (status === 409) return LOOP_MESSAGE
  if (status === 404) return 'That Work Item was not found in this Workspace'
  return apiErrorMessage(err, 'Could not change the parent')
}

export function ParentPicker({
  projectId,
  issueId,
  token,
  parentWorkItemId,
  onChanged,
}: {
  projectId: string
  issueId: string
  token: string
  parentWorkItemId?: string | null
  onChanged: (patch: Partial<WorkItemDeliveryFields>) => void
}) {
  const listId = useId()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [results, setResults] = useState<Candidate[] | null>(null)
  // The search text `results` answers: until it matches what is typed, Enter would pick a row of an older search.
  const [resultsFor, setResultsFor] = useState<string | null>(null)
  const [searchFailed, setSearchFailed] = useState(false)
  const [active, setActive] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [settled, setSettled] = useState('')
  const latest = useRef(0)

  // One request per settled query, not one per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    if (!open || !token) return
    const seq = ++latest.current
    const params = new URLSearchParams({ parentId: 'any', sort: 'updated', limit: String(MAX_RESULTS + 1) })
    if (settled.trim()) params.set('q', settled.trim())
    apiGet<Candidate[]>(`/api/v2/projects/${projectId}/work-items?${params}`, token)
      .then((rows) => {
        if (seq !== latest.current) return
        setResults(rows.filter((r) => r.id !== issueId && r.id !== parentWorkItemId).slice(0, MAX_RESULTS))
        setResultsFor(settled.trim())
        setSearchFailed(false)
        setActive(0)
      })
      .catch(() => {
        if (seq === latest.current) setSearchFailed(true)
      })
  }, [open, settled, projectId, issueId, parentWorkItemId, token])

  async function save(next: string | null) {
    setSaving(true)
    setError(null)
    try {
      await patchDelivery(projectId, issueId, { parentWorkItemId: next }, token)
      onChanged({ parentWorkItemId: next })
      setQuery('')
      setOpen(false)
    } catch (err) {
      setError(moveError(err))
      setOpen(false)
    } finally {
      setSaving(false)
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const count = results?.length ?? 0
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      if (count) setActive((a) => (a + 1) % count)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (count) setActive((a) => (a - 1 + count) % count)
    } else if (e.key === 'Enter') {
      if (!open) return
      e.preventDefault()
      if (results?.[active] && !searchFailed && resultsFor === query.trim()) void save(results[active].id)
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault()
        setOpen(false)
      }
    }
  }

  const shown = open && results !== null && !searchFailed
  const optionId = (i: number) => `${listId}-opt-${i}`

  return (
    <div data-testid="parent-picker" className="space-y-1.5">
      <div className="relative">
        <Input
          role="combobox"
          aria-label="Set parent"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown && results.length ? optionId(active) : undefined}
          placeholder="Search by ID or title"
          autoComplete="off"
          value={query}
          disabled={saving}
          onChange={(e) => {
            setQuery(e.target.value)
            setOpen(true)
          }}
          onClick={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        {open && (
          <ul
            id={listId}
            role="listbox"
            aria-label="Matching Work Items"
            className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-md border border-border bg-popover p-1 text-sm shadow-md"
          >
            {searchFailed && <li className="px-2 py-1.5 text-muted-foreground">Could not search Work Items.</li>}
            {shown && results.length === 0 && <li className="px-2 py-1.5 text-muted-foreground">No matching Work Items</li>}
            {shown &&
              results.map((r, i) => (
                <li
                  key={r.id}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => void save(r.id)}
                  className={`flex cursor-pointer items-baseline gap-2 rounded px-2 py-1.5 ${i === active ? 'bg-accent text-accent-foreground' : 'text-foreground'}`}
                >
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">{r.displayId}</span>
                  <span className="truncate">{r.title}</span>
                </li>
              ))}
          </ul>
        )}
      </div>
      <div role="status" aria-live="polite" className="sr-only">
        {shown ? `${results.length} matching Work Item${results.length === 1 ? '' : 's'}` : ''}
      </div>
      {parentWorkItemId && (
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => void save(null)}>
          Clear parent
        </Button>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
