import { apiGet } from '@/lib/api'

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
  createdAt: string
}

export interface VersionPage {
  versions: VersionSummary[]
  nextCursor?: string | null
}

export interface VersionContent {
  version: VersionSummary
  content: string
  /** True when the server cut the content at its size cap; `content` is then numbered lines. */
  partial?: boolean
  nextOffset?: number | null
}

function documentPath(projectId: string, workItemId: string, filename: string): string {
  return `/api/v2/projects/${projectId}/work-items/${workItemId}/documents/${encodeURIComponent(filename)}/versions`
}

export function listWorkItemDocumentVersions(
  projectId: string, workItemId: string, filename: string, token: string, cursor?: string | null,
): Promise<VersionPage> {
  const query = cursor ? `?limit=50&cursor=${encodeURIComponent(cursor)}` : '?limit=50'
  return apiGet<VersionPage>(`${documentPath(projectId, workItemId, filename)}${query}`, token)
}

export async function readWorkItemDocumentVersion(
  projectId: string, workItemId: string, filename: string, number: number, token: string,
): Promise<VersionContent> {
  const read = await apiGet<VersionContent>(
    `${documentPath(projectId, workItemId, filename)}/${number}`, token)
  return read.partial ? { ...read, content: stripLineNumbers(read.content) } : read
}

/** A cut read comes back as numbered lines ("%6d<TAB>line"); the number and tab are not document text. */
export function stripLineNumbers(numbered: string): string {
  return numbered.split('\n').map((row) => row.replace(/^ *\d+\t/, '')).join('\n')
}
