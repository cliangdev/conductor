'use client'

import { FilePlus, FileX2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { DocumentUploadButton } from '@/components/workitems/DocumentUploadButton'
import type { DocumentContentType } from '@/components/workitems/documentUpload'

interface Props {
  /** The member can edit this Work Item's documents (Admin or Creator). */
  canEdit: boolean
  /** The Work Item's Workflow publishes (a Post): its caption card is the content, so no placeholder at all. */
  publishing: boolean
  isDesktop: boolean
  onNewDocument: () => void
  onUpload: (filename: string, content: string, contentType: DocumentContentType) => Promise<void>
}

/**
 * What a Work Item with no documents shows in place of one.
 *
 * An Editor gets New document and Upload. New document is desktop-only, like the editor it opens;
 * on a phone Upload stays, because it needs no editor. Everyone else gets the read-only state, and a
 * Publishing Workflow item gets nothing and so never a New document control.
 */
export function DocumentEmptyState({ canEdit, publishing, isDesktop, onNewDocument, onUpload }: Props) {
  if (publishing) return null
  if (!canEdit) {
    return (
      <EmptyState
        icon={FileX2}
        title="No documents yet"
        description="Documents added to this Work Item will show up here."
      />
    )
  }
  return (
    <EmptyState
      icon={FileX2}
      title="No documents yet"
      description={isDesktop ? 'Write a new document, or upload a .md or .html file.' : 'Upload a .md or .html file.'}
      action={
        <div className="flex items-center justify-center gap-2">
          {isDesktop && (
            <Button id="wi-new-document-button" variant="outline" size="sm" className="h-8" onClick={onNewDocument}>
              <FilePlus className="h-3.5 w-3.5 mr-1.5" />
              New document
            </Button>
          )}
          <DocumentUploadButton existingFilenames={[]} onUpload={onUpload} labelled />
        </div>
      }
    />
  )
}
