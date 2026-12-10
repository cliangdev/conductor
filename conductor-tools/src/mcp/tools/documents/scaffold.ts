import type { Config } from '../../config.js'
import { apiGet } from '../../api.js'
import { writeDocument } from './write.js'

export const definition = {
  name: 'scaffold_document',
  description: 'Deprecated: use write_document. Creates an empty document in Conductor (no local file is written) and returns its documentId; an existing document is left untouched (alreadyExists: true). Then call write_document with the content.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Issue ID' },
      filename: { type: 'string', description: 'Document filename (e.g., prd.html, prd.md); the extension sets the content type' },
    },
    required: ['issueId', 'filename'],
  },
}

const NEXT_STEP =
  'There is no local file: do not Write to .conductor/issues. Save content with write_document({issueId, filename, content}); scaffold_document is deprecated.'

function isNotFound(err: unknown): boolean {
  return (err as { status?: number } | null)?.status === 404 ||
    (err instanceof Error && /API error 404\b/.test(err.message))
}

/**
 * Deprecated alias that creates an empty document on the backend. Requests: GET by-filename, then (only on
 * 404) PUT with empty content and no baseContentHash, through write_document's create path. The GET keeps an
 * existing document from being emptied; if one appears between the two requests, the PUT overwrites it until
 * COND-115 makes a base hash mandatory (428), after which that race is refused too.
 */
export async function scaffoldDocument(
  params: { issueId: string; filename: string },
  config: Config
): Promise<Record<string, unknown>> {
  const base = `/api/v2/projects/${config.projectId}/work-items/${params.issueId}/documents`
  try {
    const existing = await apiGet<{ id?: string }>(`${base}/by-filename/${encodeURIComponent(params.filename)}`, config)
    return { documentId: existing?.id, alreadyExists: true, message: `Document already exists and was not changed. Read it with read_document, change it with write_document. ${NEXT_STEP}` }
  } catch (err) {
    if (!isNotFound(err)) throw err
  }

  const created = await writeDocument({ issueId: params.issueId, filename: params.filename, content: '' }, config)
  return { documentId: created['documentId'], message: NEXT_STEP }
}

export const handler = (params: Record<string, unknown>, config: Config) =>
  scaffoldDocument({ issueId: params['issueId'] as string, filename: params['filename'] as string }, config)
