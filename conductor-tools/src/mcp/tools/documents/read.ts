import type { Config } from '../../config.js'
import { apiGet } from '../../api.js'

interface DocumentRow {
  id?: string
  filename?: string
  contentType?: string | null
  content?: string | null
  contentHash?: string | null
  updatedAt?: string | null
}

export const definition = {
  name: 'read_document',
  description: 'Read a Work Item document\'s full text and its contentHash. Pass that hash as baseContentHash to write_document so the write is refused if someone edited the document meanwhile. For project docs use read_project_doc.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Work Item ID' },
      filename: { type: 'string', description: 'Document filename' },
    },
    required: ['issueId', 'filename'],
  },
}

function isNotFound(err: unknown): boolean {
  return (err as { status?: number } | null)?.status === 404 ||
    (err instanceof Error && /API error 404\b/.test(err.message))
}

/**
 * Reads a Work Item document's content and `contentHash` in ONE request, straight from the database row —
 * pass the hash back as `baseContentHash` to write_document so a write made over someone else's edit is
 * refused instead of silently winning.
 */
export async function readDocument(
  params: { issueId: string; filename: string },
  config: Config
): Promise<Record<string, unknown>> {
  let doc: DocumentRow
  try {
    doc = await apiGet<DocumentRow>(
      `/api/v2/projects/${config.projectId}/work-items/${params.issueId}/documents/by-filename/${encodeURIComponent(params.filename)}`,
      config
    )
  } catch (err) {
    if (isNotFound(err)) {
      throw new Error(`No document "${params.filename}" on Work Item ${params.issueId}`)
    }
    throw err
  }
  if (doc.content === null || doc.content === undefined) {
    throw new Error(
      `"${params.filename}" has no readable text content (content type ${doc.contentType ?? 'unknown'})`
    )
  }
  return {
    documentId: doc.id,
    filename: doc.filename,
    contentType: doc.contentType,
    contentHash: doc.contentHash ?? null,
    updatedAt: doc.updatedAt ?? null,
    content: doc.content,
  }
}

export const handler = (params: Record<string, unknown>, config: Config) =>
  readDocument({ issueId: params['issueId'] as string, filename: params['filename'] as string }, config)
