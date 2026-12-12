'use client'

import { useEffect, useRef, useState } from 'react'
import { searchDocs } from '@/lib/docs-api'
import type { DocSearchKind, DocSearchResult } from '@/lib/docs-api'

interface DocSearchProps {
  projectId: string
  token: string
  onResultSelect: (docId: string) => void
  /** Opens a result that is not a Project Doc (a Work Item document or a wiki page) by its app path. */
  onOpenLink?: (link: string) => void
}

const KIND_FILTERS: { value: DocSearchKind | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'project_doc', label: 'Docs' },
  { value: 'work_item_document', label: 'Work Items' },
  { value: 'wiki_page', label: 'Wiki' },
]

const KIND_LABELS: Record<DocSearchKind, string> = {
  project_doc: 'Doc',
  work_item_document: 'Work Item',
  wiki_page: 'Wiki',
}

function highlightMatch(text: string, query: string): React.ReactNode {
  if (!query) return text
  const lower = text.toLowerCase()
  const queryLower = query.toLowerCase()
  const index = lower.indexOf(queryLower)
  if (index < 0) return text
  return (
    <>
      {text.slice(0, index)}
      <mark className="bg-status-progress/30 text-inherit rounded-sm">{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  )
}

export function DocSearch({ projectId, token, onResultSelect, onOpenLink }: DocSearchProps) {
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<DocSearchKind | 'all'>('all')
  const [results, setResults] = useState<DocSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current)

    if (query.length < 3) {
      setResults([])
      setSearched(false)
      return
    }

    timerRef.current = setTimeout(async () => {
      setSearching(true)
      try {
        const data = await searchDocs(projectId, query, token, kind)
        setResults(data)
        setSearched(true)
      } catch {
        setResults([])
        setSearched(true)
      } finally {
        setSearching(false)
      }
    }, 300)

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [query, kind, projectId, token])

  function handleSelect(result: DocSearchResult) {
    if (result.kind && result.kind !== 'project_doc' && result.link && onOpenLink) {
      onOpenLink(result.link)
    } else {
      onResultSelect(result.id)
    }
    setQuery('')
    setResults([])
    setSearched(false)
  }

  return (
    <div className="px-2 pt-2 pb-1">
      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search docs..."
        className="w-full px-2 py-1 text-sm rounded border border-border bg-background placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
      />
      {query.length >= 3 && (
        <div role="group" aria-label="Search in" className="mt-1.5 flex flex-wrap gap-1">
          {KIND_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={kind === f.value}
              onClick={() => setKind(f.value)}
              className={`rounded-full border px-2 py-0.5 text-xs ${
                kind === f.value
                  ? 'border-transparent bg-accent text-foreground font-medium'
                  : 'border-border text-muted-foreground hover:bg-accent/50'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}
      {searching && (
        <p className="text-xs text-muted-foreground mt-1 px-1">Searching...</p>
      )}
      {!searching && searched && results.length === 0 && (
        <p className="text-xs text-muted-foreground mt-1 px-1">Nothing found.</p>
      )}
      {results.length > 0 && (
        <ul className="mt-1 border border-border rounded bg-background shadow-sm overflow-hidden">
          {results.map((result) => (
            <li key={`${result.kind ?? 'project_doc'}:${result.id}`}>
              <button
                data-rail-nav
                onClick={() => handleSelect(result)}
                className="w-full text-left px-2 py-2 hover:bg-accent text-sm"
              >
                <p className="font-medium truncate">{highlightMatch(result.title, query)}</p>
                {result.kind && (
                  <p className="text-xs text-muted-foreground truncate">
                    <span>{KIND_LABELS[result.kind]}</span>
                    {result.location && <span> · {result.location}</span>}
                  </p>
                )}
                {result.snippet && (
                  <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                    {highlightMatch(result.snippet, query)}
                  </p>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
