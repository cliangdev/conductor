import { Config } from '../../config.js'
import * as fs from 'fs'
import { apiPutWithStatus } from '../../api.js'
import { conflictAsClearError } from '../doc-conflict.js'
import { resolveAllowedFile, MAX_UPLOAD_BYTES } from './allowed-path.js'
import { contentTypeFor } from '../../../lib/content-type.js'

export const definition = {
  name: 'write_document',
  description: 'Create or update a Work Item document by filename with full content or an uploaded file path (upsert). Works headlessly (workflow containers) — replaces the deprecated scaffold_document+Write for new documents. Overwriting an existing document requires baseContentHash (from read_document); creating one does not. For a small change prefer edit_document. Returns {documentId, contentHash, created}; keep contentHash as the next baseContentHash.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Work Item (issue) ID' },
      filename: { type: 'string', description: 'Document filename (e.g., prd.html, prd.md)' },
      content: { type: 'string', description: 'Full document content. Give exactly one of content or path' },
      path: { type: 'string', description: 'Upload this file instead of passing content. Must be a regular file inside the linked repo (relative paths resolve from the repo root); with no linked repo, only the installed Conductor assets. Give exactly one of content or path' },
      contentType: { type: 'string', description: 'MIME type (optional, defaults from the filename extension: .html text/html, .md text/markdown, .json application/json, else text/plain)' },
      baseContentHash: { type: 'string', description: 'contentHash from read_document. Required to overwrite an existing document (the server answers 428 without it); not needed to create one. If the document changed since, the write is refused (409) — read again and redo' },
    },
    required: ['issueId', 'filename'],
  },
}

/**
 * Opens `realPath` for reading without following a symlink at the last component (O_NOFOLLOW), checks the open
 * descriptor is a regular file within the size cap, and reads from the descriptor, so a file swapped for a link
 * after the path check is refused instead of followed. Where the platform has no O_NOFOLLOW (Windows) it opens
 * by path as before.
 */
function openChecked(realPath: string): number {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
  let fd: number
  try {
    fd = fs.openSync(realPath, flags)
  } catch {
    throw new Error('path refused: the file could not be opened (it may be a symlink or have changed); pass `content` instead.')
  }
  const stat = fs.fstatSync(fd)
  if (!stat.isFile() || stat.size > MAX_UPLOAD_BYTES) {
    fs.closeSync(fd)
    throw new Error('path refused: it is not a regular file within the size limit; pass `content` instead.')
  }
  return fd
}

/** Reads a file as UTF-8 text, keeping any byte-order mark; refuses bytes that are not valid UTF-8 rather than corrupting them. */
export function readUtf8File(realPath: string): string {
  const fd = openChecked(realPath)
  let bytes: Buffer
  try {
    bytes = fs.readFileSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error('path refused: not a UTF-8 text file; binary uploads are not supported by write_document.')
  }
}

/**
 * Upsert a document's full content on the backend (works headlessly — no local project required).
 * Writes no local file: the backend is the only copy of record.
 */
export async function writeDocument(
  params: { issueId: string; filename: string; content?: string; path?: string; contentType?: string; baseContentHash?: string },
  config: Config
): Promise<Record<string, unknown>> {
  const hasContent = params.content !== undefined
  const hasPath = params.path !== undefined
  if (hasContent === hasPath) {
    throw new Error('write_document needs exactly one of `content` or `path` — not both, not neither.')
  }
  // Path is validated (and refused) before the file is read or any request is sent.
  const content = hasPath ? readUtf8File(resolveAllowedFile(params.path!, config)) : params.content!

  const body: Record<string, unknown> = {
    content,
    contentType: params.contentType ?? contentTypeFor(params.filename),
  }
  if (params.baseContentHash) body['baseContentHash'] = params.baseContentHash

  try {
    const { data, status } = await apiPutWithStatus<Record<string, unknown>>(
      `/api/v2/projects/${config.projectId}/work-items/${params.issueId}/documents/${encodeURIComponent(params.filename)}`,
      body,
      config
    )
    return { documentId: data['id'], contentHash: data['contentHash'] ?? null, created: status === 201 }
  } catch (err) {
    throw conflictAsClearError(err, { sentBaseHash: Boolean(params.baseContentHash), filename: params.filename })
  }
}

export const handler = (params: Record<string, unknown>, config: Config) =>
  writeDocument(
    {
      issueId: params['issueId'] as string,
      filename: params['filename'] as string,
      content: params['content'] as string | undefined,
      path: params['path'] as string | undefined,
      contentType: params['contentType'] as string | undefined,
      baseContentHash: params['baseContentHash'] as string | undefined,
    },
    config
  )
