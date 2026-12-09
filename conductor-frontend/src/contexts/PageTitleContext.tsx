'use client'

import { createContext, useContext, useEffect, useMemo, useState } from 'react'

interface PageTitleContextValue {
  title: string | null
  setTitle: (title: string | null) => void
}

const PageTitleContext = createContext<PageTitleContextValue>({ title: null, setTitle: () => {} })

export function PageTitleProvider({ children }: { children: React.ReactNode }) {
  const [title, setTitle] = useState<string | null>(null)
  const value = useMemo(() => ({ title, setTitle }), [title])
  return <PageTitleContext.Provider value={value}>{children}</PageTitleContext.Provider>
}

/** Read the title the current page published (null when none). */
export function usePageTitle(): string | null {
  return useContext(PageTitleContext).title
}

/** Publish a page title; cleared on unmount or when the title changes. */
export function useSetPageTitle(title: string | null | undefined): void {
  const { setTitle } = useContext(PageTitleContext)
  const next = title ?? null
  useEffect(() => {
    setTitle(next)
    return () => setTitle(null)
  }, [next, setTitle])
}
