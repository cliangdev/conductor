import { Config } from '../../config.js'
import { apiDelete } from '../../api.js'

/** How long a trashed document stays restorable (the backend's TrashService.RETENTION_DAYS). */
const TRASH_RESTORE_DAYS = 30

export const definition = {
  name: 'delete_document',
  description:
    'Move a document of a Work Item to the Workspace trash, with its version history. It disappears from get_work_item, reads and search, its filename is free again, and an editor can restore it from the Trash page for 30 days. Returns {success: true, trashed: true, restorableDays: 30}; verify with get_work_item.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Issue ID' },
      documentId: { type: 'string', description: 'Document ID' },
      filename: { type: 'string', description: 'Ignored; accepted so older callers keep working' },
    },
    required: ['issueId', 'documentId'],
  },
}

export async function deleteDocument(
  params: { issueId: string; documentId: string; filename?: string },
  config: Config
): Promise<Record<string, unknown>> {
  await apiDelete(
    `/api/v2/projects/${config.projectId}/work-items/${params.issueId}/documents/${params.documentId}`,
    config
  )

  return {
    success: true,
    trashed: true,
    restorableDays: TRASH_RESTORE_DAYS,
    message: `Moved to the Workspace trash with its versions. An editor can restore it from the Trash page for ${TRASH_RESTORE_DAYS} days.`,
  }
}

export const handler = (params: Record<string, unknown>, config: Config) =>
  deleteDocument(
    {
      issueId: params['issueId'] as string,
      documentId: params['documentId'] as string,
      filename: params['filename'] as string | undefined,
    },
    config
  )
