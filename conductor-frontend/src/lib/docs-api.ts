import { apiGet, apiPost, apiPut, apiPatch, apiDelete } from '@/lib/api'
import type { RestoreResult, VersionContent, VersionSummary } from '@/lib/document-versions-api'

export interface DocFolder {
  id: string
  projectId: string
  parentId: string | null
  name: string
  createdAt: string
  updatedAt: string
}

export interface ProjectDocSummary {
  id: string
  projectId: string
  folderId: string | null
  title: string
  createdAt: string
  updatedAt: string
  createdByName: string
  updatedByName: string
}

export interface ProjectDoc extends ProjectDocSummary {
  content: string | null
  /** SHA-256 of the stored content; sent with a comment so the server can tell which version it was written on. */
  contentHash?: string
}

export function getFolders(projectId: string, token: string): Promise<DocFolder[]> {
  return apiGet<DocFolder[]>(`/api/v1/projects/${projectId}/docs/folders`, token)
}

export function createFolder(
  projectId: string,
  name: string,
  parentId: string | null,
  token: string,
): Promise<DocFolder> {
  return apiPost<DocFolder>(`/api/v1/projects/${projectId}/docs/folders`, { name, parentId }, token)
}

export function renameFolder(
  projectId: string,
  folderId: string,
  name: string,
  token: string,
): Promise<DocFolder> {
  return apiPatch<DocFolder>(`/api/v1/projects/${projectId}/docs/folders/${folderId}`, { name }, token) as Promise<DocFolder>
}

export function deleteFolder(projectId: string, folderId: string, token: string): Promise<void> {
  return apiDelete(`/api/v1/projects/${projectId}/docs/folders/${folderId}`, token)
}

export function getDocs(
  projectId: string,
  folderId: string | null,
  token: string,
): Promise<ProjectDocSummary[]> {
  const query = folderId ? `?folderId=${encodeURIComponent(folderId)}` : ''
  return apiGet<ProjectDocSummary[]>(`/api/v1/projects/${projectId}/docs${query}`, token)
}

export function createDoc(
  projectId: string,
  title: string,
  folderId: string | null,
  token: string,
): Promise<ProjectDoc> {
  return apiPost<ProjectDoc>(`/api/v1/projects/${projectId}/docs`, { title, folderId }, token)
}

export function getDoc(projectId: string, docId: string, token: string): Promise<ProjectDoc> {
  return apiGet<ProjectDoc>(`/api/v1/projects/${projectId}/docs/${docId}`, token)
}

/**
 * Saves a doc over the version the writer started from. `baseContentHash` is the `contentHash` the editor
 * loaded; the server answers 409 when the doc has changed since. `X-Conductor-Client: web` tells the server
 * this client always sends it.
 */
export function updateDoc(
  projectId: string,
  docId: string,
  content: string,
  token: string,
  baseContentHash: string,
): Promise<ProjectDoc> {
  return apiPut<ProjectDoc>(
    `/api/v1/projects/${projectId}/docs/${docId}`,
    { content, baseContentHash },
    token,
    { 'X-Conductor-Client': 'web' },
  )
}

/**
 * Checks or unchecks one task list item in place. Unlike {@link updateDoc} this does not create a
 * version and does not mark line comments stale — see the endpoint description in `openapi.yaml`.
 * `lineNumber` is 1-based against the doc's raw content.
 */
export function setDocTaskState(
  projectId: string,
  docId: string,
  lineNumber: number,
  checked: boolean,
  token: string,
): Promise<ProjectDoc | undefined> {
  return apiPatch<ProjectDoc>(
    `/api/v1/projects/${projectId}/docs/${docId}/tasks/${lineNumber}`,
    { checked },
    token,
  )
}

export function deleteDoc(projectId: string, docId: string, token: string): Promise<void> {
  return apiDelete(`/api/v1/projects/${projectId}/docs/${docId}`, token)
}

/** A version as the Project Doc endpoints return it: addressed by `id`, numbered by `versionNumber`. */
interface DocVersionRow {
  id: string
  versionNumber: number
  authorId?: string | null
  authorName: string
  contentHash?: string | null
  sizeBytes?: number | null
  source?: VersionSummary['source']
  name?: string | null
  restoredFrom?: number | null
  createdAt: string
}

/** A version summary plus the id the Project Doc endpoints address it by. */
export type DocVersionSummary = VersionSummary & { id: string }

function toSummary(row: DocVersionRow): DocVersionSummary {
  return {
    id: row.id,
    number: row.versionNumber,
    contentHash: row.contentHash,
    sizeBytes: row.sizeBytes,
    author: { userId: row.authorId, label: row.authorName },
    source: row.source ?? 'web',
    name: row.name,
    restoredFrom: row.restoredFrom,
    createdAt: row.createdAt,
  }
}

const versionsPath = (projectId: string, docId: string) =>
  `/api/v1/projects/${projectId}/docs/${docId}/versions`

/** One page of a doc's versions, newest first. `limit` is always sent: without paging parameters the server returns a bare array. */
export async function listDocVersionPage(
  projectId: string, docId: string, token: string, cursor?: string | null, namedOnly = false,
): Promise<{ versions: DocVersionSummary[]; nextCursor?: string | null }> {
  const query = `?limit=50${namedOnly ? '&named=true' : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
  const page = await apiGet<{ versions: DocVersionRow[]; nextCursor?: string | null }>(
    `${versionsPath(projectId, docId)}${query}`, token)
  return { versions: page.versions.map(toSummary), nextCursor: page.nextCursor }
}

/** The whole text of one version, raw. */
export async function readDocVersion(
  projectId: string, docId: string, versionId: string, token: string,
): Promise<VersionContent> {
  const row = await apiGet<DocVersionRow & { content?: string | null }>(
    `${versionsPath(projectId, docId)}/${versionId}`, token)
  return { version: toSummary(row), content: row.content ?? '' }
}

/** Saves an old version as a new one against `baseContentHash`; a stale hash is a 409. */
export async function restoreDocVersion(
  projectId: string, docId: string, versionId: string, baseContentHash: string, token: string,
): Promise<RestoreResult> {
  const res = await apiPost<{ alreadyCurrent: boolean; version?: DocVersionRow | null }>(
    `${versionsPath(projectId, docId)}/${versionId}/restore`,
    { baseContentHash },
    token,
    { 'X-Conductor-Client': 'web' },
  )
  return { alreadyCurrent: res.alreadyCurrent, version: res.version ? toSummary(res.version) : null }
}

/** Names, renames or clears (empty name) a version. */
export async function nameDocVersion(
  projectId: string, docId: string, versionId: string, name: string, token: string,
): Promise<DocVersionSummary> {
  return toSummary(await apiPut<DocVersionRow>(`${versionsPath(projectId, docId)}/${versionId}/name`, { name }, token))
}

export type DocSearchKind = 'project_doc' | 'work_item_document' | 'wiki_page'

export interface DocSearchResult {
  id: string
  title: string
  folderId: string | null
  snippet: string
  /** Present when the search named a kind. */
  kind?: DocSearchKind
  /** Where it lives: a doc's folder path, "PRJ-12 / prd.md", or a wiki path. */
  location?: string
  /** App path that opens the result. */
  link?: string
}

/** Searches Project Docs, Work Item documents and wiki pages; `kind` narrows to one (default: all three). */
export function searchDocs(
  projectId: string,
  q: string,
  token: string,
  kind: DocSearchKind | 'all' = 'all',
): Promise<DocSearchResult[]> {
  return apiGet<DocSearchResult[]>(
    `/api/v1/projects/${projectId}/docs/search?q=${encodeURIComponent(q)}&kind=${kind}`,
    token,
  )
}
