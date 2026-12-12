'use client'

import type { ReactNode } from 'react'
import { PermissionsProvider } from '@/contexts/PermissionsContext'
import { usePathname } from 'next/navigation'
import { useCurrentWorkspace } from '@/lib/navigation'

/**
 * Mounts PermissionsProvider at the app shell level (`app/layout.tsx`), resolving "the current
 * workspace" the same way the Sidebar and CommandPalette already do (`useCurrentWorkspace`).
 * Those two render as siblings of the routed page tree — not descendants of
 * `[projectId]/layout.tsx` — so they need permission checks (issue #290: gate admin-flavored nav
 * by capability) from a provider that wraps them too, not just the project pages.
 */
export function AppPermissionsProvider({ children }: { children: ReactNode }) {
  const currentWorkspace = useCurrentWorkspace()
  // A project URL already names the workspace. Reading it from the path lets the role load at once
  // on a cold page load, instead of waiting for the project list (which would leave the id empty and
  // the role "resolved" as none, so a direct /edit URL bounced back to the view).
  const projectIdFromPath = usePathname().match(/\/app\/projects\/([^/]+)/)?.[1]
  return <PermissionsProvider projectId={projectIdFromPath ?? currentWorkspace?.id ?? ''}>{children}</PermissionsProvider>
}
