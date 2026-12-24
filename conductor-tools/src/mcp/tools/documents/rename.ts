import { Config } from '../../config.js'
import { apiGet, apiPost } from '../../api.js'

export const definition = {
  name: 'rename_document',
  description:
    'Rename a document of a Work Item. Only the filename changes: the id, versions and comments stay, and no version is added. The new name keeps the extension (.md stays .md, .html or .htm stays HTML) and has no / \\ .. or control characters, up to 255 bytes. Conductor commands look for prd.html, prd.md and test-plan.md by name, so renaming those can break them. Returns {filename}; verify with read_document on the new name.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Issue ID' },
      filename: { type: 'string', description: 'The document\'s current filename' },
      newFilename: { type: 'string', description: 'The new filename' },
    },
    required: ['issueId', 'filename', 'newFilename'],
  },
}

function statusOf(err: unknown): number | undefined {
  return (err as { status?: number } | null)?.status
}

export async function renameDocument(
  params: { issueId: string; filename: string; newFilename: string },
  config: Config
): Promise<Record<string, unknown>> {
  const { issueId, filename, newFilename } = params
  const base = `/api/v2/projects/${config.projectId}/work-items/${issueId}/documents`
  // The message names the Work Item by its display id; the lookup runs only on the not-found path.
  const notFound = async () => {
    let shown = issueId
    try {
      const item = await apiGet<{ displayId?: string }>(`/api/v2/projects/${config.projectId}/work-items/${issueId}`, config)
      if (item.displayId) shown = item.displayId
    } catch {
      // fall back to the id that was passed
    }
    return new Error(`No document named ${filename} on ${shown}`)
  }

  let docId: string | undefined
  try {
    const found = await apiGet<{ id?: string; filename?: string }>(`${base}/by-filename/${encodeURIComponent(filename)}`, config)
    // The lookup follows a name the document had before a rename; renaming must never act on a document the caller did not name.
    if (found.filename && found.filename !== filename) {
      throw new Error(`${filename} is now called ${found.filename}. Nothing was renamed. Use ${found.filename} as the filename to rename it.`)
    }
    docId = found.id
  } catch (err) {
    if (statusOf(err) === 404) throw await notFound()
    throw err
  }
  if (!docId) throw await notFound()

  try {
    const renamed = await apiPost<{ filename?: string }>(`${base}/${docId}/rename`, { filename: newFilename }, config)
    return { filename: renamed.filename ?? newFilename }
  } catch (err) {
    const status = statusOf(err)
    const detail = err instanceof Error ? err.message : ''
    if (status === 409) throw new Error(`${newFilename} is taken by another document, so nothing was renamed. Pick another name.`)
    if (status === 422) throw new Error(`The name was not accepted, and ${filename} is unchanged: ${detail || 'keep the extension and avoid / \\ .. and control characters.'}`)
    if (status === 403) throw new Error('You can read this document but not change it: renaming needs the Editor role (or Admin). Nothing was renamed.')
    if (status === 404) throw await notFound()
    throw err
  }
}

export const handler = (params: Record<string, unknown>, config: Config) =>
  renameDocument(
    {
      issueId: params['issueId'] as string,
      filename: params['filename'] as string,
      newFilename: params['newFilename'] as string,
    },
    config
  )
