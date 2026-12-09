'use client'

import { createContext, useContext, useEffect, useState } from 'react'

interface SidebarContextValue {
  isOpen: boolean
  toggleSidebar: () => void
  closeSidebar: () => void
  sidebarWidth: number
  setSidebarWidth: (w: number) => void
  sidebarCollapsed: boolean
  setSidebarCollapsed: (v: boolean) => void
  paletteOpen: boolean
  setPaletteOpen: (v: boolean) => void
}

/** Tablet widths (768-1023px) start with the desktop sidebar collapsed; a persisted choice always wins. */
function isTabletViewport(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 768px) and (max-width: 1023px)').matches
}

const SidebarContext = createContext<SidebarContextValue | null>(null)

export function SidebarProvider({ children }: { children: React.ReactNode }) {
  const [isOpen, setIsOpen] = useState(false)
  const [sidebarWidth, setSidebarWidthState] = useState(240)
  const [sidebarCollapsed, setSidebarCollapsedState] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)

  useEffect(() => {
    const stored = localStorage.getItem('sidebar_width')
    if (stored) {
      const parsed = parseInt(stored, 10)
      if (parsed >= 160 && parsed <= 400) setSidebarWidthState(parsed)
    }
    const persisted = localStorage.getItem('sidebar_nav_collapsed')
    setSidebarCollapsedState(persisted === null ? isTabletViewport() : persisted === 'true')
  }, [])

  function toggleSidebar() {
    setIsOpen((prev) => !prev)
  }

  function closeSidebar() {
    setIsOpen(false)
  }

  function setSidebarWidth(w: number) {
    setSidebarWidthState(w)
  }

  function setSidebarCollapsed(v: boolean) {
    setSidebarCollapsedState(v)
    localStorage.setItem('sidebar_nav_collapsed', String(v))
  }

  return (
    <SidebarContext.Provider
      value={{
        isOpen,
        toggleSidebar,
        closeSidebar,
        sidebarWidth,
        setSidebarWidth,
        sidebarCollapsed,
        setSidebarCollapsed,
        paletteOpen,
        setPaletteOpen,
      }}
    >
      {children}
    </SidebarContext.Provider>
  )
}

export function useSidebar() {
  const ctx = useContext(SidebarContext)
  if (!ctx) throw new Error('useSidebar must be used within SidebarProvider')
  return ctx
}
