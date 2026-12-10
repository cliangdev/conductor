import { Config } from '../../config.js'
import { apiPut } from '../../api.js'
import { conflictAsClearError } from '../doc-conflict.js'
import { resolveLocalPath, writeDocumentFile } from '../../files.js'
import { contentTypeFor } from '../../../lib/content-type.js'

export const definition = {
  name: 'write_document',
  description: 'Create or update a Work Item document by filename with full content (upsert). Works headlessly (workflow containers) — supersedes scaffold_document+Write for new documents. Pass baseContentHash (from read_document) when revising an existing document. Verify via the returned document response.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Work Item (issue) ID' },
      filename: { type: 'string', description: 'Document filename (e.g., prd.html, prd.md)' },
      content: { type: 'string', description: 'Full document content' },
      contentType: { type: 'string', description: 'MIME type (optional, defaults from the filename extension: .html text/html, .md text/markdown, .json application/json, else text/plain)' },
      baseContentHash: { type: 'string', description: 'contentHash from read_document. If the document changed since, the write is refused (409) — read again and redo' },
    },
    required: ['issueId', 'filename', 'content'],
  },
}

/**
 * Upsert a document's full content on the backend (works headlessly — no local project required).
 * Mirrors to the local file only best-effort: a workflow container has no `.conductor` checkout, so a
 * missing local path is expected there, not an error — the backend write is authoritative either way.
 */
export async function writeDocument(
  params: { issueId: string; filename: string; content: string; contentType?: string; baseContentHash?: string },
  config: Config
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = {
    content: params.content,
    contentType: params.contentType ?? contentTypeFor(params.filename),
  }
  if (params.baseContentHash) body['baseContentHash'] = params.baseContentHash

  let result: Record<string, unknown>
  try {
    result = await apiPut<Record<string, unknown>>(
      `/api/v2/projects/${config.projectId}/work-items/${params.issueId}/documents/${encodeURIComponent(params.filename)}`,
      body,
      config
    )
  } catch (err) {
    throw conflictAsClearError(err)
  }

  // backend PUT is authoritative; local mirror is display-only — deliberately no queueChange
  try {
    resolveLocalPath(config)
    writeDocumentFile(config, params.issueId, params.filename, params.content)
  } catch {
    // No local project directory (e.g. running in a headless workflow container) — fine, skip the mirror.
  }

  return result
}

export const handler = (params: Record<string, unknown>, config: Config) =>
  writeDocument(
    {
      issueId: params['issueId'] as string,
      filename: params['filename'] as string,
      content: params['content'] as string,
      contentType: params['contentType'] as string | undefined,
      baseContentHash: params['baseContentHash'] as string | undefined,
    },
    config
  )
