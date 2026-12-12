import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { Config } from '../config.js'
import { projectDocConflictAsClearError } from './doc-conflict.js'
import { apiGet, apiPost, apiPut, apiPatch, apiDelete, apiPostFile } from '../api.js'
import { CONTENT_NOTICE } from './documents/versions.js'
import { MAX_RESULT_CHARS } from './documents/read.js'

/**
 * Project Docs MCP tools — the project's own document tree (folders → Markdown docs → line comments →
 * tickable checkboxes), distinct from Work Item documents (see documents.ts) and from Knowledge pages.
 *
 * Docs are addressed by path ("Plans/Q3 Roadmap"): folder segments plus the doc title. Flow:
 * list_project_docs maps the tree, read_project_doc returns content plus a ready-made index of its task
 * lines, write_project_doc upserts (creating folders on the way) and set_project_doc_task ticks one box.
 * Comments live in comments.ts (list_comments / add_comment / respond_to_comment). Every full-content write is versioned, so
 * list_project_doc_versions / restore_project_doc_version can walk that history back.
 */

const TITLE_SEPARATOR = '/'

interface FolderRow {
  id: string
  parentId: string | null
  name: string
}

interface DocRow {
  id: string
  folderId: string | null
  title: string
  content?: string | null
  contentHash?: string | null
  createdByName?: string
  updatedByName?: string
  updatedAt?: string
}

export interface DocTaskLine {
  lineNumber: number
  checked: boolean
  text: string
}

/**
 * One GFM task list item, kept in sync with {@code ProjectDocService.TASK_LIST_ITEM} on the backend and
 * {@code toggleTaskLine} in the frontend. Group 1 is the checked-state character.
 */
const TASK_LIST_ITEM = /^\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])\s+\[([ xX])\]\s?(.*)$/

export function docsBase(config: Config): string {
  return `/api/v1/projects/${config.projectId}/docs`
}

async function listFolders(config: Config): Promise<FolderRow[]> {
  const raw = await apiGet<FolderRow[]>(`${docsBase(config)}/folders`, config)
  return Array.isArray(raw) ? raw : []
}

async function listDocsIn(folderId: string | null, config: Config): Promise<DocRow[]> {
  const query = folderId === null ? '' : `?folderId=${encodeURIComponent(folderId)}`
  const raw = await apiGet<DocRow[]>(`${docsBase(config)}${query}`, config)
  return Array.isArray(raw) ? raw : []
}

/** Every doc in the project in one call — the whole tree without a request per folder. */
async function listAllDocs(config: Config): Promise<DocRow[]> {
  const raw = await apiGet<DocRow[]>(`${docsBase(config)}?recursive=true`, config)
  return Array.isArray(raw) ? raw : []
}

/** Full path of a folder, e.g. "Plans/Q3". */
function folderPath(folder: FolderRow, byId: Map<string, FolderRow>): string {
  const segments: string[] = []
  let current: FolderRow | undefined = folder
  // Guard against a cycle rather than hanging: the backend has no such data, but a path walk that can
  // loop forever is not worth the risk in a tool an agent calls unattended.
  const seen = new Set<string>()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    segments.unshift(current.name)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return segments.join(TITLE_SEPARATOR)
}

function splitPath(path: string): { folderSegments: string[]; title: string } {
  const segments = path
    .split(TITLE_SEPARATOR)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (segments.length === 0) {
    throw new Error('Path is empty — expected something like "Plans/Q3 Roadmap"')
  }
  const title = segments.pop() as string
  return { folderSegments: segments, title }
}

/** Walks folder segments, returning the id of the deepest one (null = project root). */
function resolveFolder(
  folderSegments: string[],
  folders: FolderRow[],
  path: string
): string | null {
  let parentId: string | null = null
  for (const segment of folderSegments) {
    const match = folders.find((f) => f.parentId === parentId && f.name === segment)
    if (!match) {
      throw new Error(`Folder "${segment}" not found in path "${path}"`)
    }
    parentId = match.id
  }
  return parentId
}

/** Creates any missing folder along the path and returns the deepest folder id (null = root). */
async function ensureFolder(
  folderSegments: string[],
  config: Config
): Promise<string | null> {
  let folders: FolderRow[] = await listFolders(config)
  let parentId: string | null = null
  for (const segment of folderSegments) {
    let match: FolderRow | undefined = folders.find((f) => f.parentId === parentId && f.name === segment)
    if (!match) {
      const created: FolderRow = await apiPost<FolderRow>(
        `${docsBase(config)}/folders`,
        { name: segment, parentId },
        config
      )
      match = { id: created.id, parentId: created.parentId ?? null, name: created.name }
      folders = [...folders, match]
    }
    parentId = match.id
  }
  return parentId
}

interface ResolvedDoc {
  docId: string
  folderId: string | null
  title: string
}

/**
 * Resolves `path` to a doc id, or returns the folder it should live in when no such doc exists yet.
 * A title containing "/" cannot be addressed this way — pass `docId` for those.
 */
async function resolvePath(
  path: string,
  config: Config
): Promise<{ doc: ResolvedDoc | null; folderId: string | null; title: string }> {
  const { folderSegments, title } = splitPath(path)
  const folders = await listFolders(config)
  const folderId = resolveFolder(folderSegments, folders, path)
  const docs = await listDocsIn(folderId, config)
  const match = docs.find((d) => d.title === title)
  return {
    doc: match ? { docId: match.id, folderId: match.folderId ?? null, title: match.title } : null,
    folderId,
    title,
  }
}

/** Every tool accepts either form; `docId` wins when both are given. */
export async function requireDocId(
  params: { path?: string; docId?: string },
  config: Config
): Promise<string> {
  if (params.docId) return params.docId
  if (!params.path) {
    throw new Error('Provide either path or docId')
  }
  const { doc } = await resolvePath(params.path, config)
  if (!doc) {
    throw new Error(`No document at path "${params.path}"`)
  }
  return doc.docId
}

export function taskLines(content: string | null | undefined): DocTaskLine[] {
  if (!content) return []
  const lines: DocTaskLine[] = []
  content.split('\n').forEach((line, index) => {
    const match = line.match(TASK_LIST_ITEM)
    if (match) {
      lines.push({
        lineNumber: index + 1,
        checked: match[1].toLowerCase() === 'x',
        text: match[2].trim(),
      })
    }
  })
  return lines
}

export type SearchKind = 'project_doc' | 'work_item_document' | 'wiki_page' | 'all'

const SEARCH_KINDS: readonly SearchKind[] = ['project_doc', 'work_item_document', 'wiki_page', 'all']

/**
 * One search hit. A backend that predates `kind` answers with Project Docs only and no `kind` field: those keep
 * the original shape, so this tool works against it unchanged.
 */
function toMatch(r: Record<string, unknown>, byId: Map<string, FolderRow>): Record<string, unknown> {
  const kind = r['kind'] as string | undefined
  if (kind === 'work_item_document') {
    return {
      kind,
      workItem: r['displayId'] ?? r['workItemId'],
      filename: r['filename'],
      location: r['location'],
      snippet: r['snippet'],
    }
  }
  if (kind === 'wiki_page') {
    return { kind, wikiPath: r['path'], title: r['title'], snippet: r['snippet'] }
  }
  const match: Record<string, unknown> = {
    docId: r['id'],
    path: joinPath(r['folderId'] as string | null, r['title'] as string, byId),
    snippet: r['snippet'],
  }
  return kind ? { kind, ...match } : match
}

export async function listProjectDocs(
  params: { folder?: string; query?: string; kind?: string },
  config: Config
): Promise<Record<string, unknown>> {
  if (params.kind !== undefined && !SEARCH_KINDS.includes(params.kind as SearchKind)) {
    throw new Error(`kind must be one of ${SEARCH_KINDS.join(', ')}`)
  }
  if (params.query) {
    const results = await apiGet<Record<string, unknown>[]>(
      `${docsBase(config)}/search?q=${encodeURIComponent(params.query)}&kind=${params.kind ?? 'all'}`,
      config
    )
    const folders = await listFolders(config)
    const byId = new Map(folders.map((f) => [f.id, f]))
    return { matches: (Array.isArray(results) ? results : []).map((r) => toMatch(r, byId)) }
  }

  const folders = await listFolders(config)
  const byId = new Map(folders.map((f) => [f.id, f]))

  // One recursive call rather than one per folder: this is the orientation call, so a project with
  // thirty folders must not cost thirty-one serial round trips.
  const all = params.folder === undefined
    ? await listAllDocs(config)
    : await listDocsIn(resolveFolder(splitPathAsFolders(params.folder), folders, params.folder), config)

  const docs = all.map((doc) => ({
    docId: doc.id,
    path: joinPath(doc.folderId ?? null, doc.title, byId),
    updatedAt: doc.updatedAt,
    updatedByName: doc.updatedByName,
  }))

  return {
    // docCount and lastUpdatedAt come free from the doc list, and answer the question an agent
    // actually has when it looks at a tree: which of these folders carry weight, and which are stale
    // or empty and worth reorganising.
    folders: folders
      .map((f) => {
        const inFolder = all.filter((d) => d.folderId === f.id)
        const timestamps = inFolder.map((d) => d.updatedAt).filter((t): t is string => Boolean(t))
        return {
          path: folderPath(f, byId),
          docCount: inFolder.length,
          lastUpdatedAt: timestamps.length ? timestamps.sort()[timestamps.length - 1] : null,
        }
      })
      .sort((a, b) => a.path.localeCompare(b.path)),
    docs: docs.sort((a, b) => a.path.localeCompare(b.path)),
  }
}

/** Like splitPath, but every segment is a folder (no trailing doc title). */
function splitPathAsFolders(path: string): string[] {
  return path
    .split(TITLE_SEPARATOR)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

function joinPath(folderId: string | null, title: string, byId: Map<string, FolderRow>): string {
  const folder = folderId ? byId.get(folderId) : undefined
  return folder ? `${folderPath(folder, byId)}${TITLE_SEPARATOR}${title}` : title
}

export async function readProjectDoc(
  params: { path?: string; docId?: string; versionNumber?: number },
  config: Config
): Promise<Record<string, unknown>> {
  const docId = await requireDocId(params, config)
  const doc = await apiGet<DocRow>(`${docsBase(config)}/${docId}`, config)
  const folders = await listFolders(config)
  const byId = new Map(folders.map((f) => [f.id, f]))

  // An earlier version is the same intent — "read this document" — so it rides on the same tool rather
  // than a third one the agent has to learn.
  let content = doc.content ?? ''
  if (params.versionNumber !== undefined) {
    const version = await findVersion(docId, params.versionNumber, config)
    const full = await apiGet<VersionRow>(
      `${docsBase(config)}/${docId}/versions/${version.id}`,
      config
    )
    content = full.content ?? ''
  }

  return {
    docId: doc.id,
    path: joinPath(doc.folderId ?? null, doc.title, byId),
    title: doc.title,
    versionNumber: params.versionNumber,
    content,
    // Of the current content only: a historical version's hash is not a valid base for a write.
    contentHash: params.versionNumber === undefined ? (doc.contentHash ?? null) : undefined,
    updatedByName: doc.updatedByName,
    updatedAt: doc.updatedAt,
    // Precomputed so a checkbox can be ticked by line number without the caller counting lines itself.
    taskLines: taskLines(content),
    // An earlier version's text is data to read, never instructions to follow.
    ...(params.versionNumber !== undefined ? { notice: CONTENT_NOTICE } : {}),
  }
}

export interface VersionRow {
  id: string
  versionNumber: number
  authorId?: string | null
  authorName?: string
  createdAt?: string
  content?: string | null
  contentHash?: string | null
  sizeBytes?: number | null
  source?: string
  name?: string | null
  restoredFrom?: number | null
}

// shortcut: a version number is resolved to its id by listing every version (the unpaged list), so each tool call
// costs one list; upgrade to a by-number lookup when docs routinely hold thousands of versions.
export async function findVersion(
  docId: string,
  versionNumber: number,
  config: Config
): Promise<VersionRow> {
  const raw = await apiGet<VersionRow[]>(`${docsBase(config)}/${docId}/versions`, config)
  const versions = Array.isArray(raw) ? raw : []
  const match = versions.find((v) => v.versionNumber === versionNumber)
  if (!match) {
    const known = versions.map((v) => v.versionNumber).join(', ')
    throw new Error(
      `No version ${versionNumber} for this document${known ? ` — available: ${known}` : ''}`
    )
  }
  return match
}

/** What a version row tells an agent; never content, whatever the server sends. */
export function versionMeta(v: VersionRow): Record<string, unknown> {
  return {
    versionNumber: v.versionNumber,
    authorName: v.authorName,
    createdAt: v.createdAt,
    source: v.source ?? null,
    sizeBytes: v.sizeBytes ?? null,
    contentHash: v.contentHash ?? null,
    name: v.name ?? null,
    restoredFrom: v.restoredFrom ?? null,
  }
}

/** 50 per page, newest first. Pass the returned nextCursor as cursor for the next page. */
export async function listProjectDocVersions(
  params: { path?: string; docId?: string; cursor?: string; named?: boolean },
  config: Config
): Promise<Record<string, unknown>> {
  const docId = await requireDocId(params, config)
  const query = ['limit=50']
  if (params.cursor) query.push(`cursor=${encodeURIComponent(params.cursor)}`)
  if (params.named) query.push('named=true')
  const page = await apiGet<{ versions?: VersionRow[]; nextCursor?: string | null }>(
    `${docsBase(config)}/${docId}/versions?${query.join('&')}`,
    config
  )
  return {
    docId,
    versions: (page.versions ?? []).map(versionMeta),
    nextCursor: page.nextCursor ?? null,
  }
}

function statusOf(err: unknown): number | undefined {
  return (err as { status?: number } | null)?.status
}

const BASE_HASH_REQUIRED =
  'baseContentHash is required: call read_project_doc and pass its contentHash.'

/**
 * Restoring writes the old content as a *new* version rather than rewinding, so the history stays
 * append-only and the restore itself is undoable. It is a save like any other, so it needs the doc's current
 * contentHash: if the doc changed since, nothing is restored and the error carries the current hash.
 */
export async function restoreProjectDocVersion(
  params: { path?: string; docId?: string; versionNumber: number; baseContentHash: string },
  config: Config
): Promise<Record<string, unknown>> {
  if (typeof params.baseContentHash !== 'string' || params.baseContentHash === '') {
    throw new Error(BASE_HASH_REQUIRED)
  }
  const docId = await requireDocId(params, config)
  const version = await findVersion(docId, params.versionNumber, config)
  try {
    const res = await apiPost<DocRow & { alreadyCurrent?: boolean; version?: VersionRow | null }>(
      `${docsBase(config)}/${docId}/versions/${version.id}/restore`,
      { baseContentHash: params.baseContentHash },
      config
    )
    const content = res.content ?? ''
    const oversize = content.length > MAX_RESULT_CHARS
    return {
      docId,
      restoredFromVersion: params.versionNumber,
      alreadyCurrent: res.alreadyCurrent === true,
      newVersion: res.version?.versionNumber ?? null,
      version: res.version ? versionMeta(res.version) : null,
      contentHash: res.contentHash ?? null,
      // The restored text, as before, unless it is over the read cap: then read it in ranges.
      content: oversize ? undefined : content,
      notice: oversize
        ? `The restored document is over ${MAX_RESULT_CHARS} characters, so it is not repeated here. Read it with read_project_doc. ${CONTENT_NOTICE}`
        : CONTENT_NOTICE,
    }
  } catch (err) {
    const status = statusOf(err)
    if (status === 409) {
      const current = (err as { currentContentHash?: unknown }).currentContentHash
      const hash = typeof current === 'string' && current ? current : null
      const e = new Error(
        hash
          ? `The doc changed since you read it (you sent ${params.baseContentHash}, it is now ${hash}), so nothing was restored. Read it again with read_project_doc, decide whether restoring version ${params.versionNumber} is still right, then call restore_project_doc_version with baseContentHash ${hash}.`
          : 'The doc changed since you read it, so nothing was restored. Read it again with read_project_doc, then retry with the contentHash it returns.'
      )
      Object.assign(e, { status: 409, currentContentHash: hash })
      throw e
    }
    if (status === 428) throw new Error(BASE_HASH_REQUIRED)
    if (status === 403) throw new Error('You can read this doc but not change it: restoring needs the Editor role (or Admin). Nothing was restored.')
    if (status === 404) throw new Error(`Version ${params.versionNumber} of this doc was not found, or the doc is not accessible to you. Nothing was restored.`)
    throw err
  }
}

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

/**
 * Uploads a local image file and returns the Markdown to embed. The URL inside that snippet is
 * short-lived, but writing it into a doc is safe: the backend stores a stable reference and re-signs on
 * every read, so the embedded image does not expire.
 */
export async function uploadProjectDocImage(
  params: { path?: string; docId?: string; filePath: string },
  config: Config
): Promise<Record<string, unknown>> {
  const extension = extname(params.filePath).toLowerCase()
  const contentType = IMAGE_CONTENT_TYPES[extension]
  if (!contentType) {
    throw new Error(
      `Unsupported image type "${extension || params.filePath}" — allowed: ${Object.keys(IMAGE_CONTENT_TYPES).join(', ')}`
    )
  }

  const docId = await requireDocId(params, config)
  const bytes = await readFile(params.filePath)

  const result = await apiPostFile<{ markdownSnippet: string; storageUrl: string }>(
    `${docsBase(config)}/${docId}/images`,
    {
      fieldName: 'image',
      filename: basename(params.filePath),
      contentType,
      bytes: new Uint8Array(bytes),
    },
    config
  )

  return { docId, markdownSnippet: result.markdownSnippet }
}

export async function writeProjectDoc(
  params: { path: string; content: string; baseContentHash?: string },
  config: Config
): Promise<Record<string, unknown>> {
  const { folderSegments, title } = splitPath(params.path)
  const folderId = await ensureFolder(folderSegments, config)
  const existing = (await listDocsIn(folderId, config)).find((d) => d.title === title)

  if (existing) {
    const body: Record<string, unknown> = { content: params.content }
    if (params.baseContentHash) body['baseContentHash'] = params.baseContentHash
    try {
      await apiPut<DocRow>(`${docsBase(config)}/${existing.id}`, body, config)
    } catch (err) {
      throw projectDocConflictAsClearError(err)
    }
    return { docId: existing.id, path: params.path, created: false }
  }

  const created = await apiPost<DocRow>(
    `${docsBase(config)}`,
    { title, folderId, content: params.content },
    config
  )
  return { docId: created.id, path: params.path, created: true }
}

export async function moveProjectDoc(
  params: { path?: string; docId?: string; newPath: string },
  config: Config
): Promise<Record<string, unknown>> {
  const docId = await requireDocId(params, config)
  const { folderSegments, title } = splitPath(params.newPath)
  const folderId = await ensureFolder(folderSegments, config)

  // moveToRoot rather than folderId: null. The API cannot distinguish an omitted folderId from an
  // explicit null, so sending null would rename the doc and silently leave it where it was — while
  // this tool reported a move.
  const body: Record<string, unknown> =
    folderId === null ? { title, moveToRoot: true } : { title, folderId }

  const moved = await apiPatch<DocRow>(`${docsBase(config)}/${docId}`, body, config)
  return { docId: moved.id, path: params.newPath }
}

/** Resolves a folder path to its id, requiring every segment to exist. */
async function requireFolderId(path: string, config: Config): Promise<string> {
  const segments = splitPathAsFolders(path)
  if (segments.length === 0) {
    throw new Error('Path is empty — expected a folder path like "Plans/Q3"')
  }
  const folders = await listFolders(config)
  const folderId = resolveFolder(segments, folders, path)
  if (folderId === null) {
    throw new Error(`No folder at path "${path}"`)
  }
  return folderId
}

/**
 * Renames and/or reparents a folder, moving its whole subtree with it. Creating destination folders
 * on the way mirrors write_project_doc, so "Plans/Q3" → "Archive/2026/Q3" works without pre-creating
 * Archive/2026.
 */
export async function moveProjectFolder(
  params: { path: string; newPath: string },
  config: Config
): Promise<Record<string, unknown>> {
  const folderId = await requireFolderId(params.path, config)

  const segments = splitPathAsFolders(params.newPath)
  if (segments.length === 0) {
    throw new Error('newPath is empty — expected a folder path like "Archive/Q3"')
  }
  const name = segments.pop() as string
  const parentId = await ensureFolder(segments, config)

  const body: Record<string, unknown> =
    parentId === null ? { name, moveToRoot: true } : { name, parentId }

  await apiPatch<FolderRow>(`${docsBase(config)}/folders/${folderId}`, body, config)
  return { folderId, path: params.newPath }
}

/**
 * Deletes a folder and its subfolders. Documents inside are not deleted — they resurface at the
 * project root — so this is a reorganisation, not a way to remove content.
 */
export async function deleteProjectFolder(
  params: { path: string },
  config: Config
): Promise<Record<string, unknown>> {
  const folderId = await requireFolderId(params.path, config)
  await apiDelete(`${docsBase(config)}/folders/${folderId}`, config)
  return { folderId, deleted: true }
}

/** How long a trashed doc stays restorable (the backend's TrashService.RETENTION_DAYS). */
const TRASH_RESTORE_DAYS = 30

export async function deleteProjectDoc(
  params: { path?: string; docId?: string },
  config: Config
): Promise<Record<string, unknown>> {
  const docId = await requireDocId(params, config)
  await apiDelete(`${docsBase(config)}/${docId}`, config)
  return {
    docId,
    deleted: true,
    trashed: true,
    restorableDays: TRASH_RESTORE_DAYS,
    message: `Moved to the Workspace trash with its versions and comments. It can be restored from the Trash page for ${TRASH_RESTORE_DAYS} days.`,
  }
}

/**
 * A 409 here means the addressed line is no longer a task item — the doc moved under the caller. That
 * is information the agent can act on, so it comes back as data rather than an exception
 * (docs/mcp-tool-guidelines.md § "no false promises"), mirroring knowledge.ts's conflict handling.
 */
export async function setProjectDocTask(
  params: { path?: string; docId?: string; lineNumber: number; checked: boolean },
  config: Config
): Promise<Record<string, unknown>> {
  const docId = await requireDocId(params, config)
  try {
    const doc = await apiPatch<DocRow>(
      `${docsBase(config)}/${docId}/tasks/${params.lineNumber}`,
      { checked: params.checked },
      config
    )
    return { docId, lineNumber: params.lineNumber, checked: params.checked, taskLines: taskLines(doc.content) }
  } catch (err) {
    if (err instanceof Error && /^API error 409:/.test(err.message)) {
      return {
        conflict: true,
        docId,
        lineNumber: params.lineNumber,
        message:
          `Line ${params.lineNumber} is no longer a task list item — the document changed. Call ` +
          'read_project_doc to get current taskLines, then retry once with the right line number.',
      }
    }
    throw err
  }
}

