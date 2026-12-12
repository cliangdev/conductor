import type { Config } from '../config.js'
import { apiGet, apiPut } from '../api.js'
import { MAX_RESULT_CHARS, windowText } from './documents/read.js'
import { CONTENT_NOTICE, MAX_DIFF_CHARS, compareTexts } from './documents/versions.js'
import { docsBase, findVersion, requireDocId, versionMeta, type VersionRow } from './project-docs.js'

/**
 * Read, compare and name for Project Doc versions: the same caps and notice as the Work Item document tools
 * (documents/versions.ts). list_project_doc_versions and restore_project_doc_version live in project-docs.ts.
 */

type Handler = (params: Record<string, unknown>, config: Config) => Promise<Record<string, unknown>>

const docProps = {
  path: { type: 'string', description: 'Document path' },
  docId: { type: 'string', description: 'Document ID — use instead of path' },
}

export const readDefinition = {
  name: 'read_project_doc_version',
  description: 'Read the text of one earlier version of a project document (versionNumber from list_project_doc_versions), with the same size cap, offset/limit line ranges and partial/nextOffset as read_document. Does not change the current document.',
  inputSchema: {
    type: 'object',
    properties: {
      ...docProps,
      versionNumber: { type: 'integer', minimum: 1, description: 'Version number' },
      offset: { type: 'integer', minimum: 1, description: 'First line to return (1-based). Omit to start at line 1' },
      limit: { type: 'integer', minimum: 1, description: 'Number of lines to return. Omit to read to the end (or until the size cap)' },
    },
    required: ['versionNumber'],
  },
  _meta: { 'anthropic/maxResultSizeChars': MAX_RESULT_CHARS },
}

export const compareDefinition = {
  name: 'compare_project_doc_versions',
  description: `Compare two saved versions of a project document: a unified diff from version "from" to version "to" (numbers from list_project_doc_versions), with the total added and removed line counts. The diff text is cut at ${MAX_DIFF_CHARS.toLocaleString('en-US')} characters (truncated=true, with a notice); the counts always cover the whole diff. Versions over 2 MB or too different to diff are reported instead of diffed. Changes nothing.`,
  inputSchema: {
    type: 'object',
    properties: {
      ...docProps,
      from: { type: 'integer', minimum: 1, description: 'Older version number (the diff starts here)' },
      to: { type: 'integer', minimum: 1, description: 'Newer version number (the diff ends here)' },
    },
    required: ['from', 'to'],
  },
  _meta: { 'anthropic/maxResultSizeChars': MAX_RESULT_CHARS },
}

export const nameDefinition = {
  name: 'name_project_doc_version',
  description: 'Give a saved version of a project document a name (1-100 characters, no line breaks), rename it, or clear it with an empty name. Changes only the name: no new version, no content change. List named versions with list_project_doc_versions named=true.',
  inputSchema: {
    type: 'object',
    properties: {
      ...docProps,
      versionNumber: { type: 'integer', minimum: 1, description: 'Version number' },
      name: { type: 'string', description: 'The name; empty string clears it' },
    },
    required: ['versionNumber', 'name'],
  },
}

export const PROJECT_DOC_VERSION_TOOLS = [readDefinition, compareDefinition, nameDefinition]

const positive = (name: string, v: unknown): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Error(`${name} must be an integer of 1 or more`)
  return v
}

type DocRef = { path?: string; docId?: string }

async function versionText(docId: string, versionNumber: number, config: Config): Promise<{ row: VersionRow; content: string | null }> {
  const row = await findVersion(docId, versionNumber, config)
  const full = await apiGet<VersionRow>(`${docsBase(config)}/${docId}/versions/${row.id}`, config)
  return { row: full, content: full.content ?? null }
}

export async function readProjectDocVersion(
  params: DocRef & { versionNumber: number; offset?: number; limit?: number },
  config: Config
): Promise<Record<string, unknown>> {
  const versionNumber = positive('versionNumber', params.versionNumber)
  for (const [name, v] of [['offset', params.offset], ['limit', params.limit]] as const) {
    if (v !== undefined) positive(name, v)
  }
  const docId = await requireDocId(params, config)
  const { row, content } = await versionText(docId, versionNumber, config)
  if (content === null) throw new Error(`Version ${versionNumber} of this doc has no readable text content`)
  // The whole text is fetched and windowed here with read_document's own code, so caps, ranges and the partial
  // notice are identical by construction.
  const out = windowText(content, { docId, version: versionMeta(row) }, { offset: params.offset, limit: params.limit }, 'read_project_doc_version')
  const notice = typeof out['notice'] === 'string' ? `${out['notice']} ` : ''
  return { ...out, notice: notice + CONTENT_NOTICE }
}

export async function compareProjectDocVersions(
  params: DocRef & { from: number; to: number },
  config: Config
): Promise<Record<string, unknown>> {
  const from = positive('from', params.from)
  const to = positive('to', params.to)
  const docId = await requireDocId(params, config)
  const [a, b] = await Promise.all([versionText(docId, from, config), versionText(docId, to, config)])
  const base = { docId, from, to }
  for (const [n, v] of [[from, a], [to, b]] as const) {
    if (v.content === null) {
      return { ...base, compared: false, notice: `Version ${n} of this doc has no readable text content, so it cannot be compared as text.` }
    }
  }
  return compareTexts(base, from, to, a.content as string, b.content as string, 'read_project_doc_version')
}

export async function nameProjectDocVersion(
  params: DocRef & { versionNumber: number; name: string },
  config: Config
): Promise<Record<string, unknown>> {
  const versionNumber = positive('versionNumber', params.versionNumber)
  if (typeof params.name !== 'string') throw new Error('name must be a string (empty clears the name)')
  const docId = await requireDocId(params, config)
  const row = await findVersion(docId, versionNumber, config)
  try {
    const res = await apiPut<VersionRow>(`${docsBase(config)}/${docId}/versions/${row.id}/name`, { name: params.name }, config)
    return { docId, version: versionMeta(res) }
  } catch (err) {
    const status = (err as { status?: number } | null)?.status
    if (status === 422) {
      const detail = err instanceof Error ? err.message : ''
      throw new Error(`The name was not accepted, and the old name is unchanged: ${detail || 'a name is 1 to 100 characters with no line breaks or control characters.'}`)
    }
    if (status === 403) throw new Error('You can read this doc but not change it: naming a version needs the Editor role (or Admin).')
    if (status === 404) throw new Error(`Version ${versionNumber} of this doc was not found, or the doc is not accessible to you.`)
    throw err
  }
}

export const PROJECT_DOC_VERSION_HANDLERS: Record<string, Handler> = {
  [readDefinition.name]: (p, config) =>
    readProjectDocVersion({ path: p['path'] as string | undefined, docId: p['docId'] as string | undefined, versionNumber: p['versionNumber'] as number, offset: p['offset'] as number | undefined, limit: p['limit'] as number | undefined }, config),
  [compareDefinition.name]: (p, config) =>
    compareProjectDocVersions({ path: p['path'] as string | undefined, docId: p['docId'] as string | undefined, from: p['from'] as number, to: p['to'] as number }, config),
  [nameDefinition.name]: (p, config) =>
    nameProjectDocVersion({ path: p['path'] as string | undefined, docId: p['docId'] as string | undefined, versionNumber: p['versionNumber'] as number, name: p['name'] as string }, config),
}

export function findProjectDocVersionHandler(name: string): Handler | undefined {
  return Object.prototype.hasOwnProperty.call(PROJECT_DOC_VERSION_HANDLERS, name) ? PROJECT_DOC_VERSION_HANDLERS[name] : undefined
}
