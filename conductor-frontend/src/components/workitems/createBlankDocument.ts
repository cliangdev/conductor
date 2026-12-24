import { apiPut } from '@/lib/api'
import { contentTypeForFilename, type DocumentContentType } from '@/components/workitems/documentUpload'
import { initialDocumentContent } from '@/components/workitems/documentNames'

/**
 * Creates a blank document on a Work Item: a PUT with no base hash, so a name already in use is refused
 * (409/428) rather than overwritten. Rejects with the API error; callers decide how to report it.
 * Resolves with the starting text, which the caller already knows and need not read back.
 */
export async function createBlankDocument(
  projectId: string,
  workItemId: string,
  filename: string,
  token: string,
  content: string = initialDocumentContent(filename),
  contentType: DocumentContentType | null = contentTypeForFilename(filename)
): Promise<string> {
  await apiPut(
    `/api/v2/projects/${projectId}/work-items/${workItemId}/documents/${encodeURIComponent(filename)}`,
    { content, contentType },
    token,
    { 'X-Conductor-Client': 'web' }
  )
  return content
}
