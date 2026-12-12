'use client'


import { useParams, useRouter } from 'next/navigation'
import { useAuth } from '@/contexts/AuthContext'
import { useEditorChrome } from '@/contexts/EditorChromeContext'
import { DocTree } from '@/components/docs/DocTree'
import { DocSearch } from '@/components/docs/DocSearch'
import { useCan } from '@/contexts/PermissionsContext'
import { cn } from '@/lib/utils'
import { ResizableRail } from '@/components/layout/ResizableRail'
import { ChevronRightIcon, ChevronLeftIcon } from 'lucide-react'

export default function DocsLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const { projectId } = useParams<{ projectId: string }>()
  const { accessToken } = useAuth()
  const router = useRouter()
  const { fullscreen, docsTreeCollapsed, setDocsTreeCollapsed } = useEditorChrome()
  const canEdit = useCan('doc.edit')

  function handleDocSelect(docId: string) {
    router.push(`/app/projects/${projectId}/docs/${docId}`)
  }

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Left panel: DocSearch + DocTree */}
      {!fullscreen && (
        <div className={cn('flex shrink-0 flex-col border-b border-border md:flex-row md:border-b-0 md:border-r', docsTreeCollapsed && 'md:hidden')}>
          {/* Scrollable content */}
          <ResizableRail storageKey="rail_width_docs" className="min-w-0 flex-1 bg-sidebar-bg" contentClassName="overflow-y-auto" mobileLabel="Docs">
            {accessToken && (
              <>
                <DocSearch
                  projectId={projectId}
                  token={accessToken}
                  onResultSelect={(docId) => router.push(`/app/projects/${projectId}/docs/${docId}`)}
                  onOpenLink={(link) => router.push(link)}
                />
                <DocTree
                  projectId={projectId}
                  token={accessToken}
                  canEdit={canEdit}
                  onDocSelect={handleDocSelect}
                />
              </>
            )}
          </ResizableRail>
          {/* Collapse strip on the right edge of the rail */}
          <button
            type="button"
            onClick={() => setDocsTreeCollapsed(true)}
            title="Collapse docs panel"
            className="hidden w-4 shrink-0 bg-sidebar-bg md:flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
          >
            <ChevronLeftIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Expand strip (when collapsed but not fullscreen) */}
      {docsTreeCollapsed && !fullscreen && (
        <button
          type="button"
          onClick={() => setDocsTreeCollapsed(false)}
          title="Expand docs panel"
          className="hidden w-5 shrink-0 md:flex border-r border-border bg-sidebar-bg items-center justify-center hover:bg-accent transition-colors text-muted-foreground"
        >
          <ChevronRightIcon className="h-3.5 w-3.5" />
        </button>
      )}

      {/* Right panel: page content */}
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">{children}</div>
    </div>
  )
}
