import type { Config } from '../../config.js'
import { readDocument } from '../comments.js'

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

export const handler = (params: Record<string, unknown>, config: Config) =>
  readDocument({ issueId: params['issueId'] as string, filename: params['filename'] as string }, config)
