import * as fs from 'fs'
import * as path from 'path'
import { Config } from '../../config.js'
import { apiPost } from '../../api.js'
import { resolveLocalPath } from '../../files.js'
import { queueChange } from '../../queue.js'
import { contentTypeFor } from '../../../lib/content-type.js'

interface DocumentResponse {
  id: string
  filename: string
  issueId: string
}

export const definition = {
  name: 'scaffold_document',
  description: 'Create an empty document file locally and register it with the backend. Returns absolutePath (use this with the Write tool — Write requires absolute paths) and localPath (relative, for display). Prefer write_document — this tool requires the local daemon and does not work in headless containers.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Issue ID' },
      filename: { type: 'string', description: 'Document filename (e.g., prd.html, prd.md); the extension sets the content type' },
    },
    required: ['issueId', 'filename'],
  },
}

export async function scaffoldDocument(
  params: { issueId: string; filename: string },
  config: Config
): Promise<Record<string, unknown>> {
  let localRoot: string
  try {
    localRoot = resolveLocalPath(config)
  } catch {
    return { error: 'Run conductor init to set up local project directory' }
  }

  const localFilePath = path.join(
    localRoot,
    '.conductor',
    'issues',
    params.issueId,
    params.filename
  )
  const relativePath = `.conductor/issues/${params.issueId}/${params.filename}`

  if (fs.existsSync(localFilePath)) {
    return { localPath: relativePath, absolutePath: localFilePath, alreadyExists: true }
  }

  fs.mkdirSync(path.dirname(localFilePath), { recursive: true })
  fs.writeFileSync(localFilePath, '', 'utf8')

  let documentId: string
  try {
    const result = await apiPost<DocumentResponse>(
      `/api/v2/projects/${config.projectId}/work-items/${params.issueId}/documents`,
      { filename: params.filename, contentType: contentTypeFor(params.filename) },
      config
    )
    documentId = result.id
  } catch (err) {
    queueChange({
      method: 'PUT',
      path: `/api/v2/projects/${config.projectId}/work-items/${params.issueId}/documents/${encodeURIComponent(params.filename)}`,
      body: { content: '', contentType: contentTypeFor(params.filename) },
      timestamp: new Date().toISOString(),
    })
    return {
      localPath: relativePath,
      absolutePath: localFilePath,
      warning: 'Backend sync failed — queued for retry',
    }
  }

  return {
    documentId,
    localPath: relativePath,
    absolutePath: localFilePath,
  }
}

export const handler = (params: Record<string, unknown>, config: Config) =>
  scaffoldDocument({ issueId: params['issueId'] as string, filename: params['filename'] as string }, config)
