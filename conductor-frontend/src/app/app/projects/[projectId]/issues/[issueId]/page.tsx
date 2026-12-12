'use client'

// COND-22: external UUID deep-link resolver. The Work Item detail view now lives at the workflow-scoped,
// human-readable /{projectId}/{area}/{noun}/{displayId} route. External UUID links (e.g. from Discord)
// still land here; we resolve the Work Item by UUID via the canonical /api/v2 endpoint and replace the
// URL with its area + noun + displayId.

import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useAuth } from '@/contexts/AuthContext'
import { apiGet } from '@/lib/api'
import { DEFAULT_WORKFLOW_SLUG, fetchWorkflowView, workItemDetailPath } from '@/lib/workflows'

export const dynamic = 'force-dynamic'

interface WorkItemResolved {
  id: string
  workflow?: string
  displayId: string
}

export default function LegacyIssueRedirectPage() {
  const { projectId, issueId } = useParams<{ projectId: string; issueId: string }>()
  const { accessToken } = useAuth()
  const router = useRouter()

  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!projectId || !issueId || !accessToken) return
    let cancelled = false
    ;(async () => {
      try {
        const resolved = await apiGet<WorkItemResolved>(
          `/api/v2/projects/${projectId}/work-items/${issueId}`,
          accessToken
        )
        if (cancelled) return
        const slug = resolved.workflow ?? DEFAULT_WORKFLOW_SLUG
        // Resolve the Workflow's area + noun (the URL segments) from its slug, then build the new path.
        const view = await fetchWorkflowView(projectId, slug, accessToken)
        if (cancelled) return
        // The query comes along: `?doc=` / `?tab=` name the tab to open, `?comment=` a comment to focus.
        router.replace(
          workItemDetailPath(projectId, view.area ?? slug, view.noun, resolved.displayId) + window.location.search,
        )
      } catch {
        if (!cancelled) setError('Work Item not found.')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [projectId, issueId, accessToken, router])

  if (error) {
    return (
      <div className="flex items-center justify-center h-64 text-destructive">{error}</div>
    )
  }

  return (
    <div className="flex items-center justify-center h-64 text-muted-foreground">Redirecting…</div>
  )
}
