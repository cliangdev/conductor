import { Config } from '../../config.js'
import { apiPatch } from '../../api.js'
import { editConflictAsClearError } from '../doc-conflict.js'

export const definition = {
  name: 'edit_document',
  description: 'Replace text in a Work Item document without sending the whole document. Read first with read_document and pass its contentHash as baseContentHash (required). Up to 50 edits per call, applied in order, all or nothing; an error names the failing edit. Each oldText must match the stored text exactly (case, spacing, line breaks; the line-number prefix of a ranged read is not part of it) exactly once, unless replaceAll: true replaces every match. Returns {contentHash, replacements, changes}: use the new contentHash as baseContentHash for your next edit without re-reading. Nothing is saved on any error.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Work Item (issue) ID' },
      filename: { type: 'string', description: 'Document filename (e.g., prd.md)' },
      baseContentHash: { type: 'string', description: 'contentHash from read_document or from your previous edit_document. If the document changed since, the edit is refused (409) — read again and redo' },
      edits: {
        type: 'array',
        description: '1 to 50 edits, applied in order to the running result (edit 2 sees edit 1), all or nothing',
        items: {
          type: 'object',
          properties: {
            oldText: { type: 'string', description: 'Text to replace; must be non-empty, differ from newText and occur exactly once unless replaceAll' },
            newText: { type: 'string', description: 'Replacement text (empty string deletes oldText)' },
            replaceAll: { type: 'boolean', description: 'Replace every match instead of requiring exactly one (default false)' },
          },
          required: ['oldText', 'newText'],
        },
      },
    },
    required: ['issueId', 'filename', 'baseContentHash', 'edits'],
  },
}

interface Edit {
  oldText: string
  newText: string
  replaceAll?: boolean
}

/**
 * Same wording as the backend's 428 (DocumentBaseHashRequiredException). Duplicated on purpose so a call without
 * a hash is refused before any request; mcp-edit-document.test.ts reads the Java file and fails if they drift.
 */
export const BASE_HASH_REQUIRED_MESSAGE =
  'This document already exists. Read it first, then send its contentHash as baseContentHash.'

/**
 * Applies exact-text edits on the backend, which locks the document, checks the hash and saves. Never queued
 * offline: an edit is only meaningful against the text it was read from, so a network failure is an error.
 */
export async function editDocument(
  params: { issueId: string; filename: string; baseContentHash: string; edits: Edit[] },
  config: Config
): Promise<Record<string, unknown>> {
  if (!params.baseContentHash) {
    throw new Error(BASE_HASH_REQUIRED_MESSAGE)
  }
  if (!Array.isArray(params.edits) || params.edits.length === 0) {
    throw new Error('edit_document needs edits: 1 to 50 {oldText, newText} edits.')
  }

  try {
    const data = await apiPatch<Record<string, unknown>>(
      `/api/v2/projects/${config.projectId}/work-items/${params.issueId}/documents/${encodeURIComponent(params.filename)}`,
      { baseContentHash: params.baseContentHash, edits: params.edits },
      config
    )
    return { contentHash: data['contentHash'], replacements: data['replacements'], changes: data['changes'] }
  } catch (err) {
    const clear = editConflictAsClearError(err, params.filename, params.baseContentHash)
    if (clear !== err) throw clear
    if (typeof (err as { status?: unknown })?.status !== 'number') {
      throw new Error(`Could not reach Conductor, so nothing was saved. Try the edit again. (${err instanceof Error ? err.message : String(err)})`)
    }
    throw err
  }
}

export const handler = (params: Record<string, unknown>, config: Config) =>
  editDocument(
    {
      issueId: params['issueId'] as string,
      filename: params['filename'] as string,
      baseContentHash: params['baseContentHash'] as string,
      edits: params['edits'] as Edit[],
    },
    config
  )
