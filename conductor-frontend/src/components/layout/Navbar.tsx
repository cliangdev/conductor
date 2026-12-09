'use client'

import { MenuIcon, SearchIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useSidebar } from '@/contexts/SidebarContext'
import { usePageTitle } from '@/contexts/PageTitleContext'
import { useCurrentWorkspace } from '@/lib/navigation'

/**
 * Mobile-only top bar (`md:hidden`). Desktop has no navbar — pages own their headers via
 * PageHeader, and the single user menu lives in the Sidebar's UserFooter (reachable here through
 * the hamburger, since the mobile sidebar overlay renders the same footer).
 */
export function Navbar() {
  const { toggleSidebar, setPaletteOpen } = useSidebar()
  const currentWorkspace = useCurrentWorkspace()
  const pageTitle = usePageTitle()

  return (
    <nav className="md:hidden flex items-center gap-1 h-12 box-content pt-safe pl-safe pr-safe border-b border-border bg-background sticky top-0 z-30">
      <Button
        variant="ghost"
        size="icon"
        className="h-11 w-11 shrink-0"
        onClick={toggleSidebar}
        aria-label="Open menu"
      >
        <MenuIcon className="h-5 w-5" />
      </Button>
      <span className="flex-1 min-w-0 px-1 text-sm font-medium text-foreground truncate">
        {pageTitle ?? currentWorkspace?.name ?? 'Conductor'}
      </span>
      <Button
        variant="ghost"
        size="icon"
        className="h-11 w-11 shrink-0"
        onClick={() => setPaletteOpen(true)}
        aria-label="Search"
      >
        <SearchIcon className="h-5 w-5" />
      </Button>
    </nav>
  )
}
