'use client'

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react'

interface Entry {
  title: string
  seq: number
}

interface PageTitleContextValue {
  title: string | null
  publish: (id: string, title: string, seq: number) => void
  unpublish: (id: string) => void
}

const PageTitleContext = createContext<PageTitleContextValue>({
  title: null,
  publish: () => {},
  unpublish: () => {},
})

// Render order is parent-before-child, so a later sequence number means deeper / more recently
// mounted. Effects run child-first, so effect order cannot be used to rank publishers.
let nextSeq = 0

export function PageTitleProvider({ children }: { children: React.ReactNode }) {
  const [entries, setEntries] = useState<Record<string, Entry>>({})

  const publish = useCallback((id: string, title: string, seq: number) => {
    setEntries((prev) => (prev[id]?.title === title && prev[id].seq === seq ? prev : { ...prev, [id]: { title, seq } }))
  }, [])
  const unpublish = useCallback((id: string) => {
    setEntries((prev) => {
      if (!(id in prev)) return prev
      const rest = { ...prev }
      delete rest[id]
      return rest
    })
  }, [])

  const title = useMemo(() => {
    let winner: Entry | null = null
    for (const entry of Object.values(entries)) if (!winner || entry.seq > winner.seq) winner = entry
    return winner?.title ?? null
  }, [entries])

  const value = useMemo(() => ({ title, publish, unpublish }), [title, publish, unpublish])
  return <PageTitleContext.Provider value={value}>{children}</PageTitleContext.Provider>
}

/** Read the title the current page published (null when none). */
export function usePageTitle(): string | null {
  return useContext(PageTitleContext).title
}

/**
 * Publish a page title. With several publishers mounted the deepest, most recently mounted one
 * wins; unmounting removes only this publisher's entry, so the previous title shows again.
 */
export function useSetPageTitle(title: string | null | undefined): void {
  const { publish, unpublish } = useContext(PageTitleContext)
  const id = useId()
  const [seq] = useState(() => ++nextSeq)
  const next = title ?? null
  useEffect(() => {
    if (next === null) {
      unpublish(id)
      return
    }
    publish(id, next, seq)
    return () => unpublish(id)
  }, [next, id, seq, publish, unpublish])
}
