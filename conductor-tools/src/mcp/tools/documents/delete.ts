import { Config } from '../../config.js'
import { apiDelete } from '../../api.js'
import { deleteDocumentFile } from '../../files.js'

export const definition = {
  name: 'delete_document',
  description: 'Delete a document from an issue',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Issue ID' },
      documentId: { type: 'string', description: 'Document ID' },
      filename: { type: 'string', description: 'Document filename for local deletion' },
    },
    required: ['issueId', 'documentId', 'filename'],
  },
}

export async function deleteDocument(
  params: { issueId: string; documentId: string; filename: string },
  config: Config
): Promise<Record<string, unknown>> {
  deleteDocumentFile(config, params.issueId, params.filename)

  await apiDelete(
    `/api/v2/projects/${config.projectId}/work-items/${params.issueId}/documents/${params.documentId}`,
    config
  )

  return { success: true }
}

export const handler = (params: Record<string, unknown>, config: Config) =>
  deleteDocument(
    {
      issueId: params['issueId'] as string,
      documentId: params['documentId'] as string,
      filename: params['filename'] as string,
    },
    config
  )
