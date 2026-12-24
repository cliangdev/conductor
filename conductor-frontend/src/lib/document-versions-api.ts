import { apiGet, apiPost, apiPut } from '@/lib/api'

/** One saved version of a document, as every kind of versioned document lists it. */
export interface VersionSummary {
  number: number
  contentHash?: string | null
  /** Absent for a version made before history that was never measured. */
  sizeBytes?: number | null
  author: { userId?: string | null; label: string }
  source: 'web' | 'api' | 'agent' | 'suggestion' | 'restore' | 'migration'
  name?: string | null
  restoredFrom?: number | null
  /** Set when this version has no text to show, view, compare or restore (e.g. it deleted the document); the row says why. */
  unavailableReason?: string | null
  createdAt: string
}

export interface VersionPage {
  versions: VersionSummary[]
  nextCursor?: string | null
}

export interface VersionContent {
  version: VersionSummary
  content: string
}

function documentPath(projectId: string, workItemId: string, filename: string): string {
  return `/api/v2/projects/${projectId}/work-items/${workItemId}/documents/${encodeURIComponent(filename)}/versions`
}

export function listWorkItemDocumentVersions(
  projectId: string, workItemId: string, filename: string, token: string, cursor?: string | null,
  namedOnly = false, documentId?: string,
): Promise<VersionPage> {
  const query = `?limit=50${namedOnly ? '&named=true' : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
    + (documentId ? `&documentId=${encodeURIComponent(documentId)}` : '')
  return apiGet<VersionPage>(`${documentPath(projectId, workItemId, filename)}${query}`, token)
}

export function readWorkItemDocumentVersion(
  projectId: string, workItemId: string, filename: string, number: number, token: string, documentId?: string,
): Promise<VersionContent> {
  // No offset or limit: the whole text, raw.
  const query = documentId ? `?documentId=${encodeURIComponent(documentId)}` : ''
  return apiGet<VersionContent>(`${documentPath(projectId, workItemId, filename)}/${number}${query}`, token)
}

export interface RestoreResult {
  /** The new version; null when the content was already current. */
  version: VersionSummary | null
  alreadyCurrent: boolean
}

/**
 * Saves an old version as a new one. `baseContentHash` is the hash of the document the caller last saw. `documentId` says
 * which document is meant: a filename that now belongs to another document is refused instead of restoring its version.
 */
export function restoreWorkItemDocumentVersion(
  projectId: string, workItemId: string, filename: string, number: number, baseContentHash: string, token: string,
  documentId?: string,
): Promise<RestoreResult> {
  return apiPost<RestoreResult>(`${documentPath(projectId, workItemId, filename)}/${number}/restore`,
    { baseContentHash, ...(documentId ? { documentId } : {}) }, token)
}

/** Names, renames or clears (empty name) a version. Metadata only: no version is made and no content changes. */
export function nameWorkItemDocumentVersion(
  projectId: string, workItemId: string, filename: string, number: number, name: string, token: string,
  documentId?: string,
): Promise<VersionSummary> {
  return apiPut<VersionSummary>(`${documentPath(projectId, workItemId, filename)}/${number}/name`,
    { name, ...(documentId ? { documentId } : {}) }, token)
}
