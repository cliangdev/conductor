'use client'

import { Suspense, useEffect, useState } from 'react'
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation'
import { BrainIcon, HomeIcon, HistoryIcon, MessageSquareIcon, RotateCwIcon, Trash2Icon } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { KnowledgeSearch } from '@/components/knowledge/KnowledgeSearch'
import { KnowledgePageTree } from '@/components/knowledge/KnowledgePageTree'
import { KnowledgeRailFooter } from '@/components/knowledge/KnowledgeRailFooter'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert } from '@/components/ui/alert'
import { getKnowledgeIndex, getKnowledgeSourceCounts } from '@/lib/knowledge-api'
import {
  filterContentPages,
  groupKnowledgePages,
  parseKnowledgeIndexPages,
  type KnowledgeTreeSection,
} from '@/lib/knowledgeTree'
import { ResizableRail } from '@/components/layout/ResizableRail'
import { cn } from '@/lib/utils'

function RailSkeleton() {
  return (
    <div className="px-2 py-2 space-y-1.5" aria-hidden="true">
      {[80, 60, 70].map((w) => (
        <Skeleton key={w} className="h-6" style={{ width: `${w}%` }} />
      ))}
    </div>
  )
}

function KnowledgeRail({ onHasContentChange }: { onHasContentChange: (hasContent: boolean) => void }) {
  const { projectId } = useParams<{ projectId: string }>()
  const { accessToken } = useAuth()
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()

  const [sections, setSections] = useState<KnowledgeTreeSection[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [retryCount, setRetryCount] = useState(0)
  // Ask is hidden until we know Knowledge is on (an older backend omits the flag: enabled).
  const [knowledgeEnabled, setKnowledgeEnabled] = useState(false)

  useEffect(() => {
    if (!accessToken) return
    let cancelled = false
    getKnowledgeSourceCounts(projectId, accessToken)
      .then((c) => {
        if (!cancelled) setKnowledgeEnabled(c.knowledgeEnabled !== false)
      })
      .catch(() => {
        if (!cancelled) setKnowledgeEnabled(false)
      })
    return () => {
      cancelled = true
    }
  }, [accessToken, projectId])

  useEffect(() => {
    if (!accessToken) return
    let cancelled = false
    setLoading(true)
    setError(false)
    getKnowledgeIndex(projectId, accessToken)
      .then((page) => {
        if (cancelled) return
        const grouped = groupKnowledgePages(filterContentPages(parseKnowledgeIndexPages(page.content ?? '')))
        setSections(grouped)
        onHasContentChange(grouped.length > 0)
      })
      .catch(() => {
        if (!cancelled) setError(true)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onHasContentChange is a stable setState wrapper from the parent
  }, [accessToken, projectId, retryCount])

  function goToPage(path: string) {
    router.push(`/app/projects/${projectId}/knowledge/page?path=${encodeURIComponent(path)}`)
  }

  const onIndex = pathname === `/app/projects/${projectId}/knowledge`
  const onActivity = pathname === `/app/projects/${projectId}/knowledge/activity`
  const onAsk = pathname === `/app/projects/${projectId}/knowledge/ask`
  const onMemory = pathname === `/app/projects/${projectId}/knowledge/memory`
  const onPageRoute = pathname === `/app/projects/${projectId}/knowledge/page`
  const activePath = onPageRoute ? searchParams.get('path') ?? '' : ''

  return (
    <>
      {accessToken && <KnowledgeSearch projectId={projectId} token={accessToken} onResultSelect={goToPage} />}

      <div className="px-1 py-1 space-y-0.5">
        <button
          data-rail-nav
          onClick={() => router.push(`/app/projects/${projectId}/knowledge`)}
          aria-current={onIndex ? 'page' : undefined}
          className={cn(
            'w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-left transition-colors',
            onIndex
              ? 'bg-sidebar-active text-sidebar-active-text font-medium'
              : 'text-foreground hover:bg-sidebar-hover'
          )}
        >
          <HomeIcon className="h-3.5 w-3.5 shrink-0 opacity-70" />
          Home
        </button>
        <button
          data-rail-nav
          onClick={() => router.push(`/app/projects/${projectId}/knowledge/activity`)}
          aria-current={onActivity ? 'page' : undefined}
          className={cn(
            'w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-left transition-colors',
            onActivity
              ? 'bg-sidebar-active text-sidebar-active-text font-medium'
              : 'text-foreground hover:bg-sidebar-hover'
          )}
        >
          <HistoryIcon className="h-3.5 w-3.5 shrink-0 opacity-70" />
          Activity
        </button>
        {knowledgeEnabled && (
          <button
            data-rail-nav
            onClick={() => router.push(`/app/projects/${projectId}/knowledge/ask`)}
            aria-current={onAsk ? 'page' : undefined}
            className={cn(
              'w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-left transition-colors',
              onAsk
                ? 'bg-sidebar-active text-sidebar-active-text font-medium'
                : 'text-foreground hover:bg-sidebar-hover'
            )}
          >
            <MessageSquareIcon className="h-3.5 w-3.5 shrink-0 opacity-70" />
            Ask
          </button>
        )}
        <button
          data-rail-nav
          onClick={() => router.push(`/app/projects/${projectId}/knowledge/memory`)}
          aria-current={onMemory ? 'page' : undefined}
          className={cn(
            'w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-left transition-colors',
            onMemory
              ? 'bg-sidebar-active text-sidebar-active-text font-medium'
              : 'text-foreground hover:bg-sidebar-hover'
          )}
        >
          <BrainIcon className="h-3.5 w-3.5 shrink-0 opacity-70" />
          Agent memory
        </button>
        <button
          data-rail-nav
          onClick={() => router.push(`/app/projects/${projectId}/trash`)}
          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-left text-foreground transition-colors hover:bg-sidebar-hover"
        >
          <Trash2Icon className="h-3.5 w-3.5 shrink-0 opacity-70" />
          Trash
        </button>
      </div>

      <div className="border-t border-sidebar-border mt-1 pt-1">
        {error ? (
          <div className="px-2 py-2 space-y-2">
            <Alert variant="destructive" className="text-xs">
              Couldn&apos;t load knowledge pages.
            </Alert>
            <button
              onClick={() => setRetryCount((n) => n + 1)}
              className="w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium text-foreground hover:bg-sidebar-hover transition-colors border border-border"
            >
              <RotateCwIcon className="h-3 w-3" />
              Retry
            </button>
          </div>
        ) : loading ? (
          <RailSkeleton />
        ) : (
          <KnowledgePageTree
            projectId={projectId}
            sections={sections}
            activePath={activePath}
            onNavigate={goToPage}
          />
        )}
      </div>
    </>
  )
}

export default function KnowledgeLayout({ children }: { children: React.ReactNode }) {
  const { projectId } = useParams<{ projectId: string }>()
  const { accessToken } = useAuth()
  // KnowledgeRail already parses the index for the page tree — reuse that fetch's "does the wiki
  // have any content pages" result for the footer's health chip instead of a second index fetch.
  const [hasContent, setHasContent] = useState<boolean | undefined>(undefined)

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Left rail: search + page tree + fixed shortcuts, footer pinned to the bottom */}
      <ResizableRail storageKey="rail_width_knowledge" className="border-b border-border bg-sidebar-bg md:border-b-0 md:border-r" contentClassName="flex flex-col" mobileLabel="Knowledge pages">
        <div className="flex-1 overflow-y-auto">
          <Suspense fallback={<RailSkeleton />}>
            <KnowledgeRail onHasContentChange={setHasContent} />
          </Suspense>
        </div>
        {accessToken && <KnowledgeRailFooter projectId={projectId} token={accessToken} hasContent={hasContent} />}
      </ResizableRail>

      {/* Right panel: page content */}
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">{children}</div>
    </div>
  )
}
